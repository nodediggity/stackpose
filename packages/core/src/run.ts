import type { Config, Route, Step } from './config.ts';
import { dependencies } from './plan.ts';
import { stepRequest } from './request.ts';
import { shape } from './shape.ts';
import type { Values } from './render.ts';
import { readResponse, type RouteError, type StepError, type StepRead } from './response.ts';

/** What the core calls upstreams with: the platform's fetch, or a test's. */
export type Fetch = (
  url: string,
  init: { readonly method: string; readonly headers: { readonly [name: string]: string }; readonly body?: string; readonly signal: AbortSignal },
) => Promise<Response>;

/** What a route's templates read besides its steps. */
export type RouteInput = { readonly request: unknown; readonly env: { readonly [name: string]: string } };

export type StepFailure = { readonly step: string; readonly error: StepError };

export type StepsRun =
  | { readonly ok: true; readonly results: { readonly [step: string]: unknown } }
  | { readonly ok: false; readonly failure: StepFailure };

class Failed extends Error {
  readonly failure: StepFailure;

  constructor(failure: StepFailure) {
    super(failure.error.message);
    this.failure = failure;
  }
}

/** Runs a validated route's steps, each as soon as every step it reads has finished. */
export async function runSteps(config: Config, route: Route, input: RouteInput, options: { readonly fetch: Fetch }): Promise<StepsRun> {
  const reads = dependencies(route);
  const results = new Map<string, unknown>();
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
    const values = { ...Object.fromEntries(results), request: input.request, env: input.env };
    const read = await call(config, step, values, options.fetch, controller.signal);
    if (read.ok) results.set(name, read.value);
    else if (step.onError === 'default') results.set(name, step.default);
    else if (step.onError !== 'omit') throw new Failed({ step: name, error: read.error });
  };

  try {
    await Promise.all(Object.keys(route.steps).map(run));
  } catch (error) {
    controller.abort();
    if (error instanceof Failed) return { ok: false, failure: error.failure };
    throw error;
  }
  return { ok: true, results: Object.fromEntries(Object.keys(route.steps).map((name) => [name, results.get(name)])) };
}

/** Makes one step's call and reads its answer. */
async function call(config: Config, step: Step, values: Values, fetch: Fetch, signal: AbortSignal): Promise<StepRead> {
  const built = stepRequest(config, step, values);
  if (!built.ok) return { ok: false, error: { code: 'missing_value', message: built.error } };
  const { url, ...init } = built.value;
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

export type RouteRun = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: RouteFailure };

/** Runs a validated route's steps, then shapes its `respond` from their results and the request. */
export async function runRoute(config: Config, route: Route, input: RouteInput, options: { readonly fetch: Fetch }): Promise<RouteRun> {
  const run = await runSteps(config, route, input, options);
  if (!run.ok) return run;
  const shaped = shape(route.respond, { ...run.results, request: input.request });
  return shaped.ok ? shaped : { ok: false, failure: { error: { code: 'empty_response', message: shaped.error } } };
}
