import type { Config } from './config.ts';
import { readRequest } from './incoming.ts';
import { routeTable } from './routes.ts';
import type { RouteErrorCode, StepErrorCode } from './response.ts';
import { runRoute, type Clock, type Fetch, type RouteFailure } from './run.ts';

export type HandlerOptions = {
  readonly fetch: Fetch;
  readonly clock?: Clock;
  readonly random?: () => number;
};

export type HandleContext = { readonly env: { readonly [name: string]: string } };

export type Handle = (request: Request, context: HandleContext) => Promise<Response>;

const jsonType = 'application/json; charset=utf-8';

/**
 * The status the app gets for each failure. An upstream that failed gives 502, and running out
 * of time gives 504. 499 is for metrics only: the caller has gone, so no app sees it.
 */
export const failureStatus: { readonly [code in StepErrorCode | RouteErrorCode]: number } = {
  upstream_status: 502,
  upstream_unreachable: 502,
  upstream_invalid_response: 502,
  missing_value: 502,
  empty_response: 502,
  upstream_timeout: 504,
  budget_exceeded: 504,
  cancelled: 499,
};

/** An error body: the code, the core's own message, and the step and upstream status when known. */
function errorResponse(status: number, failure: RouteFailure | { readonly error: { readonly code: string; readonly message: string } }): Response {
  const { error } = failure;
  const body = {
    code: error.code,
    message: error.message,
    ...('step' in failure && failure.step !== undefined ? { step: failure.step } : {}),
    ...('status' in error && error.status !== undefined ? { status: error.status } : {}),
  };
  return new Response(JSON.stringify({ error: body }), { status, headers: { 'content-type': jsonType, 'cache-control': 'no-store' } });
}

/** Answers HTTP requests for a validated config. Routes are compiled once, here. */
export function createHandler(config: Config, options: HandlerOptions): Handle {
  const routes = routeTable(config.routes);
  const forwarded = config.forwardHeaders ?? [];
  return async (request, { env }) => {
    const found = routes.match(request.method, new URL(request.url).pathname);
    if (found.kind !== 'route') return new Response(null, { status: 500 });
    const read = await readRequest(request, found.params, forwarded);
    if (!read.ok) return errorResponse(400, read);
    const run = await runRoute(config, found.route, { request: read.value, env }, options);
    if (!run.ok) return errorResponse(failureStatus[run.failure.error.code], run.failure);
    const body = request.method === 'HEAD' ? null : JSON.stringify(run.value);
    return new Response(body, { status: 200, headers: { 'content-type': jsonType, 'cache-control': 'no-store' } });
  };
}
