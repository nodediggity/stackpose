import type { Config, ParseMode, RouteSteps, Step } from './config.ts';

/** What a run needs from a route: its steps and response, and its budget. A route's version has the route's budget. */
export type RunnableRoute = RouteSteps & { readonly timeout?: number };
import { dependencies } from './plan.ts';
import { stepRequest, type Credentials, type StepRequest } from './request.ts';
import { shape } from './shape.ts';
import { tokenCache, type TokenCache } from './token.ts';
import type { Values } from './render.ts';
import { readResponse, type RouteError, type StepError, type StepErrorCode, type StepRead } from './response.ts';
import { byteBudget, defaultTotalUpstreamBytes, type ByteBudget } from './limits.ts';

/** What the core calls upstreams with: the platform's fetch, or a test's. */
export type Fetch = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: { readonly [name: string]: string };
    readonly body?: string;
    readonly redirect: 'manual';
    readonly signal: AbortSignal;
  },
) => Promise<Response>;

/** Time, passed in so tests can move it by hand. */
export type Clock = {
  /** Milliseconds from any fixed point. */
  readonly now: () => number;
  /** Resolves after `ms` milliseconds, or as soon as `signal` aborts. */
  readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
};

/** The platform's clock. */
export const platformClock: Clock = {
  now: () => performance.now(),
  wait: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done);
    }),
};

export type RunOptions = {
  readonly fetch: Fetch;
  readonly clock?: Clock;
  /** A number from 0 up to 1, for spreading out retries. */
  readonly random?: () => number;
  /** The caller's signal: when it aborts, for example because the app hung up, the route is cancelled. */
  readonly signal?: AbortSignal;
  /** The most an upstream's response body may hold, in bytes: 5 MB unless set. */
  readonly upstreamBytes?: number;
  /** The most all of a run's upstream response bodies may hold together, in bytes: 16 MB unless set. */
  readonly totalUpstreamBytes?: number;
  /** Where access tokens are kept. A handler keeps one for its life; without one, each run asks for its own. */
  readonly tokens?: TokenCache;
};

/** Each attempt's limit when neither the step nor its upstream sets one. */
export const defaultStepTimeout = 5_000;

/** A route's budget, for the whole request, when the route sets none. */
export const defaultRouteTimeout = 10_000;

/** The longest wait before a step's first retry; it doubles for each one after. */
export const retryBackoff = 100;

/** What a route's templates read besides its steps. */
export type RouteInput = {
  readonly request: unknown;
  readonly env: { readonly [name: string]: string };
  /** The app's headers that `forward` auth sends on; templates never read them. */
  readonly credentials?: Credentials;
};

export type StepFailure = { readonly step: string; readonly error: StepError };

/** A step that failed with `onError: partial`: its value is null, and the app is told. */
export type PartialStep = { readonly step: string; readonly code: StepErrorCode; readonly status?: number };

/**
 * How a step that ran went: when it started, counted from the start of the route, how long it took over every attempt
 * and retry wait, and how it ended. A step whose request couldn't be built ran with no attempts. A step still running
 * when the route ended is `stopped`, with its time until then.
 */
export type StepReport = {
  readonly step: string;
  readonly startMs: number;
  readonly durationMs: number;
  readonly attempts: number;
  readonly outcome: 'ok' | 'failed' | 'stopped';
  readonly code?: StepErrorCode;
  readonly status?: number;
};

export type StepsRun =
  | {
      readonly ok: true;
      readonly results: { readonly [step: string]: unknown };
      readonly partial: readonly PartialStep[];
      readonly steps: readonly StepReport[];
    }
  | { readonly ok: false; readonly failure: RouteFailure; readonly steps: readonly StepReport[] };

class Failed extends Error {
  readonly failure: RouteFailure;

  constructor(failure: RouteFailure) {
    super(failure.error.message);
    this.failure = failure;
  }
}

/** How a route ends when the app abandons its request. */
export const cancelled: RouteFailure = { error: { code: 'cancelled', message: 'the request was cancelled' } };

/** Runs a validated route's steps, each as soon as every step it reads has finished. */
export async function runSteps(config: Config, route: RunnableRoute, input: RouteInput, given: RunOptions): Promise<StepsRun> {
  // One budget for every upstream answer this run reads, so parallel steps can't together exhaust memory.
  const options = { ...withTokens(given), budget: byteBudget(given.totalUpstreamBytes ?? defaultTotalUpstreamBytes) };
  const reads = dependencies(route);
  const results = new Map<string, unknown>();
  const partial = new Map<string, PartialStep>();
  /** Steps that failed without failing the route, with the failure that caused it, which may be another step's. */
  const failed = new Map<string, StepFailure>();
  const started = new Map<string, Promise<void>>();
  const controller = new AbortController();
  const clock = options.clock ?? platformClock;
  const budget = route.timeout ?? defaultRouteTimeout;
  const began = clock.now();
  const deadline = began + budget;
  const reports = new Map<string, StepReport>();
  /** Steps that began their call: when each started, and how many attempts it has begun. A finished step's report wins. */
  const calling = new Map<string, { readonly startedAt: number; readonly progress: { attempts: number } }>();
  /** The report as the route ends, with the steps still running as stopped. Frozen, so nothing finishing later changes it. */
  const report = (): readonly StepReport[] => {
    const now = clock.now();
    return Object.freeze(
      Object.keys(route.steps).flatMap((name) => {
        const done = reports.get(name);
        if (done !== undefined) return [Object.freeze(done)];
        const still = calling.get(name);
        if (still === undefined) return [];
        const { startedAt, progress } = still;
        const stopped: StepReport = { step: name, startMs: startedAt - began, durationMs: now - startedAt, attempts: progress.attempts, outcome: 'stopped' };
        return [Object.freeze(stopped)];
      }),
    );
  };

  const run = (name: string): Promise<void> => {
    let running = started.get(name);
    if (running === undefined) {
      running = execute(name);
      started.set(name, running);
    }
    return running;
  };

  const execute = async (name: string): Promise<void> => {
    await Promise.all((reads[name] ?? []).map(run));
    const step = route.steps[name];
    if (step === undefined || controller.signal.aborted) return;
    let failure = (reads[name] ?? []).map((other) => failed.get(other)).find((each) => each !== undefined);
    if (failure === undefined) {
      const values = { ...Object.fromEntries(results), request: input.request, env: input.env };
      const startedAt = clock.now();
      const progress = { attempts: 0 };
      calling.set(name, { startedAt, progress });
      const read = await call(config, step, values, input.credentials ?? {}, options, controller.signal, deadline, progress);
      const timing = { step: name, startMs: startedAt - began, durationMs: clock.now() - startedAt, attempts: progress.attempts };
      if (read.ok) {
        reports.set(name, { ...timing, outcome: 'ok' });
        return void results.set(name, read.value);
      }
      const { code, status } = read.error;
      reports.set(name, status === undefined ? { ...timing, outcome: 'failed', code } : { ...timing, outcome: 'failed', code, status });
      failure = { step: name, error: read.error };
    }
    switch (step.onError) {
      case 'fail':
        throw new Failed(failure);
      case 'omit':
        return void failed.set(name, failure);
      case 'default':
        return void results.set(name, step.default);
      case 'partial': {
        const { code, status } = failure.error;
        results.set(name, null);
        partial.set(name, status === undefined ? { step: name, code } : { step: name, code, status });
        failed.set(name, failure);
      }
    }
  };

  if (options.signal?.aborted) return { ok: false, failure: cancelled, steps: [] };
  const timer = new AbortController();
  const overBudget = clock.wait(budget, timer.signal).then(() => {
    throw new Failed({ error: { code: 'budget_exceeded', message: `no response within ${budget}ms` } });
  });
  let cancel = () => {};
  const callerGone = new Promise<never>((_, reject) => {
    cancel = () => reject(new Failed(cancelled));
    options.signal?.addEventListener('abort', cancel);
  });
  try {
    await Promise.race([Promise.all(Object.keys(route.steps).map(run)), overBudget, callerGone]);
  } catch (error) {
    controller.abort();
    if (error instanceof Failed) return { ok: false, failure: error.failure, steps: report() };
    throw error;
  } finally {
    timer.abort();
    overBudget.catch(() => {});
    options.signal?.removeEventListener('abort', cancel);
  }
  const names = Object.keys(route.steps);
  return {
    ok: true,
    results: Object.fromEntries(names.map((name) => [name, results.get(name)])),
    partial: names.flatMap((name) => partial.get(name) ?? []),
    steps: report(),
  };
}

/**
 * Makes a step's call, retrying 5xx answers, unreachable upstreams and timeouts up to `retry.attempts` more times,
 * after a random wait that doubles each time, while the attempt can still end within the route's budget.
 */
async function call(
  config: Config,
  step: Step,
  values: Values,
  credentials: Credentials,
  options: Running,
  signal: AbortSignal,
  deadline: number,
  progress: { attempts: number },
): Promise<StepRead> {
  const clock = options.clock ?? platformClock;
  const upstream = config.upstreams[step.upstream];
  const auth = upstream?.auth;
  let token: string | undefined;
  if (auth?.type === 'oauth2-client-credentials') {
    const got = await options.tokens.get(step.upstream, auth, values, { timeout: upstream?.timeout ?? defaultStepTimeout, signal });
    if (!got.ok) return { ok: false, error: got.error.code === 'missing_value' ? { ...got.error, message: `auth: ${got.error.message}` } : got.error };
    token = got.value.token;
  }
  const built = stepRequest(config, step, values, credentials, token);
  if (!built.ok) return { ok: false, error: built.error };
  const timeout = step.timeout ?? upstream?.timeout ?? defaultStepTimeout;
  for (let retry = 0; ; retry += 1) {
    progress.attempts = retry + 1;
    const read = await attempt(built.value, step.parse, timeout, options, clock, signal);
    // The upstream refused the token: forget it, so the next request asks for a new one. This one isn't sent again.
    if (token !== undefined && !read.ok && read.error.status === 401) options.tokens.drop(step.upstream, token);
    if (read.ok || retry >= step.retry.attempts || !retryable(read.error)) return read;
    const pause = (options.random ?? Math.random)() * retryBackoff * 2 ** retry;
    if (clock.now() + pause + timeout > deadline) return read;
    await clock.wait(pause, signal);
    if (signal.aborted) return read;
  }
}

/** What a run's steps share: the caller's options, a token cache and the run's byte budget. */
type Running = RunOptions & { readonly tokens: TokenCache; readonly budget: ByteBudget };

/** The options with a token cache: the caller's, or one for this run alone. */
function withTokens(options: RunOptions): RunOptions & { readonly tokens: TokenCache } {
  if (options.tokens !== undefined) return { ...options, tokens: options.tokens };
  const maxBytes = options.upstreamBytes === undefined ? {} : { maxBytes: options.upstreamBytes };
  return { ...options, tokens: tokenCache({ fetch: options.fetch, clock: options.clock ?? platformClock, ...maxBytes }) };
}

function retryable(error: StepError): boolean {
  if (error.code === 'upstream_status') return (error.status ?? 0) >= 500;
  return error.code === 'upstream_unreachable' || error.code === 'upstream_timeout';
}

/** Makes one attempt at a step's call and reads its answer, within `timeout`. */
async function attempt(request: StepRequest, parse: ParseMode, timeout: number, options: Running, clock: Clock, signal: AbortSignal): Promise<StepRead> {
  const { url, ...init } = request;
  const attempt = new AbortController();
  const stop = () => attempt.abort();
  signal.addEventListener('abort', stop);
  const timer = new AbortController();
  const timedOut = clock.wait(timeout, timer.signal).then((): StepRead => {
    attempt.abort();
    return { ok: false, error: { code: 'upstream_timeout', message: `no answer within ${timeout}ms` } };
  });
  try {
    return await Promise.race([send(url, init, parse, options, attempt.signal), timedOut]);
  } finally {
    timer.abort();
    signal.removeEventListener('abort', stop);
  }
}

async function send(url: string, init: Omit<StepRequest, 'url'>, parse: ParseMode, options: Running, signal: AbortSignal): Promise<StepRead> {
  let response: Response;
  try {
    // A redirect could take the call, with its headers, to a host the config never named, so none is followed.
    response = await options.fetch(url, { ...init, redirect: 'manual', signal });
  } catch {
    return { ok: false, error: { code: 'upstream_unreachable', message: "the upstream couldn't be reached" } };
  }
  return readResponse(response, { parse, budget: options.budget, ...(options.upstreamBytes === undefined ? {} : { maxBytes: options.upstreamBytes }) });
}

/** Why a route failed: a step, or the route itself, such as a `respond` that shaped to nothing. */
export type RouteFailure = { readonly step?: string; readonly error: RouteError };

export type RouteRun =
  | { readonly ok: true; readonly value: unknown; readonly partial: readonly PartialStep[]; readonly steps: readonly StepReport[] }
  | { readonly ok: false; readonly failure: RouteFailure; readonly steps: readonly StepReport[] };

/** Runs a validated route's steps, then shapes its `respond` from their results and the request. */
export async function runRoute(config: Config, route: RunnableRoute, input: RouteInput, options: RunOptions): Promise<RouteRun> {
  const run = await runSteps(config, route, input, options);
  if (!run.ok) return run;
  const shaped = shape(route.respond, { ...run.results, request: input.request });
  if (!shaped.ok) return { ok: false, failure: { error: { code: 'empty_response', message: shaped.error } }, steps: run.steps };
  return { ok: true, value: shaped.value, partial: run.partial, steps: run.steps };
}
