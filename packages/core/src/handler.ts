import type { Config } from './config.ts';
import { readRequest } from './incoming.ts';
import { routeTable } from './routes.ts';
import { runRoute, type Clock, type Fetch } from './run.ts';

export type HandlerOptions = {
  readonly fetch: Fetch;
  readonly clock?: Clock;
  readonly random?: () => number;
};

export type HandleContext = { readonly env: { readonly [name: string]: string } };

export type Handle = (request: Request, context: HandleContext) => Promise<Response>;

const jsonType = 'application/json; charset=utf-8';

/** Answers HTTP requests for a validated config. Routes are compiled once, here. */
export function createHandler(config: Config, options: HandlerOptions): Handle {
  const routes = routeTable(config.routes);
  const forwarded = config.forwardHeaders ?? [];
  return async (request, { env }) => {
    const found = routes.match(request.method, new URL(request.url).pathname);
    if (found.kind !== 'route') return new Response(null, { status: 500 });
    const read = await readRequest(request, found.params, forwarded);
    if (!read.ok) return new Response(null, { status: 500 });
    const run = await runRoute(config, found.route, { request: read.value, env }, options);
    if (!run.ok) return new Response(null, { status: 500 });
    const body = request.method === 'HEAD' ? null : JSON.stringify(run.value);
    return new Response(body, { status: 200, headers: { 'content-type': jsonType, 'cache-control': 'no-store' } });
  };
}
