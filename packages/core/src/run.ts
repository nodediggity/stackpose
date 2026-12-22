import type { Config, Route, Step } from './config.ts';
import { dependencies } from './plan.ts';
import { stepRequest, type StepRequest } from './request.ts';
import { shape } from './shape.ts';
import type { Values } from './render.ts';
import { readResponse, type RouteError, type StepError, type StepErrorCode, type StepRead } from './response.ts';

/** What the core calls upstreams with: the platform's fetch, or a test's. */
export type Fetch = (
  url: string,
  init: { readonly method: string; readonly headers: { readonly [name: string]: string }; readonly body?: string; readonly signal: AbortSignal },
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

export type RunOptions = { readonly fetch: Fetch; readonly clock?: Clock };

/** Each attempt's limit when neither the step nor its upstream sets one. */
export const defaultStepTimeout = 5_000;

/** A route's budget, for the whole request, when the route sets none. */
export const defaultRouteTimeout = 10_000;

/** What a route's templates read besides its steps. */
export type RouteInput = { readonly request: unknown; readonly env: { readonly [name: string]: string } };

export type StepFailure = { readonly step: string; readonly error: StepError };

/** A step that failed with `onError: partial`: its value is null, and the app is told. */
export type PartialStep = { readonly step: string; readonly code: StepErrorCode; readonly status?: number };

export type StepsRun =
  | { readonly ok: true; readonly results: { readonly [step: string]: unknown }; readonly partial: readonly PartialStep[] }
  | { readonly ok: false; readonly failure: RouteFailure };

class Failed extends Error {
  readonly failure: RouteFailure;

  constructor(failure: RouteFailure) {
    super(failure.error.message);
    this.failure = failure;
  }
}

/** Runs a validated route's steps, each as soon as every step it reads has finished. */
export async function runSteps(config: Config, route: Route, input: RouteInput, options: RunOptions): Promise<StepsRun> {
  const reads = dependencies(route);
  const results = new Map<string, unknown>();
  const partial = new Map<string, PartialStep>();
  /** Steps that failed without failing the route, with the failure that caused it, which may be another step's. */
  const failed = new Map<string, StepFailure>();
  const started = new Map<string, Promise<void>>();
  const controller = new AbortController();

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
      const read = await call(config, step, values, options, controller.signal);
      if (read.ok) return void results.set(name, read.value);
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

  const budget = route.timeout ?? defaultRouteTimeout;
  const timer = new AbortController();
  const overBudget = (options.clock ?? platformClock).wait(budget, timer.signal).then(() => {
    throw new Failed({ error: { code: 'budget_exceeded', message: `no response within ${budget}ms` } });
  });
  try {
    await Promise.race([Promise.all(Object.keys(route.steps).map(run)), overBudget]);
  } catch (error) {
    controller.abort();
    if (error instanceof Failed) return { ok: false, failure: error.failure };
    throw error;
  } finally {
    timer.abort();
    overBudget.catch(() => {});
  }
  const names = Object.keys(route.steps);
  return {
    ok: true,
    results: Object.fromEntries(names.map((name) => [name, results.get(name)])),
    partial: names.flatMap((name) => partial.get(name) ?? []),
  };
}

/** Makes one attempt at a step's call and reads its answer, within the step's timeout. */
async function call(config: Config, step: Step, values: Values, options: RunOptions, signal: AbortSignal): Promise<StepRead> {
  const built = stepRequest(config, step, values);
  if (!built.ok) return { ok: false, error: { code: 'missing_value', message: built.error } };
  const { url, ...init } = built.value;
  const timeout = step.timeout ?? config.upstreams[step.upstream]?.timeout ?? defaultStepTimeout;
  const attempt = new AbortController();
  const stop = () => attempt.abort();
  signal.addEventListener('abort', stop);
  const timer = new AbortController();
  const timedOut = (options.clock ?? platformClock).wait(timeout, timer.signal).then((): StepRead => {
    attempt.abort();
    return { ok: false, error: { code: 'upstream_timeout', message: `no answer within ${timeout}ms` } };
  });
  try {
    return await Promise.race([send(url, init, options.fetch, attempt.signal), timedOut]);
  } finally {
    timer.abort();
    signal.removeEventListener('abort', stop);
  }
}

async function send(url: string, init: Omit<StepRequest, 'url'>, fetch: Fetch, signal: AbortSignal): Promise<StepRead> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal });
  } catch {
    return { ok: false, error: { code: 'upstream_unreachable', message: "the upstream couldn't be reached" } };
  }
  return readResponse(response);
}

/** Why a route failed: a step, or the route itself, such as a `respond` that shaped to nothing. */
export type RouteFailure = { readonly step?: string; readonly error: RouteError };

export type RouteRun =
  | { readonly ok: true; readonly value: unknown; readonly partial: readonly PartialStep[] }
  | { readonly ok: false; readonly failure: RouteFailure };

/** Runs a validated route's steps, then shapes its `respond` from their results and the request. */
export async function runRoute(config: Config, route: Route, input: RouteInput, options: RunOptions): Promise<RouteRun> {
  const run = await runSteps(config, route, input, options);
  if (!run.ok) return run;
  const shaped = shape(route.respond, { ...run.results, request: input.request });
  if (!shaped.ok) return { ok: false, failure: { error: { code: 'empty_response', message: shaped.error } } };
  return { ok: true, value: shaped.value, partial: run.partial };
}
