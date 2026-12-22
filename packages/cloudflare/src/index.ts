import { createHandler, formatPath, validateConfig, type Fetch, type Problem } from '@stackpose/core';

/** What a Workers module exports. */
export type Worker = {
  readonly fetch: (request: Request, env?: { readonly [name: string]: unknown }) => Promise<Response>;
};

export type WorkerOptions = {
  /** How upstreams are called: the platform's `fetch` unless set, for tests. */
  readonly fetch?: Fetch;
};

/**
 * Turns a config into a Workers module: `export default createWorker(config)`. The config is checked once, when the
 * module is evaluated, so a bad config stops the Worker from starting instead of failing every request.
 */
export function createWorker(config: unknown, options: WorkerOptions = {}): Worker {
  const result = validateConfig(config);
  if (!result.ok) throw new Error(['stackpose config is invalid:', ...result.problems.map(describe)].join('\n'));
  // Workers throws "Illegal invocation" when fetch is called as a method of another object, so call it plainly.
  const handle = createHandler(result.config, { fetch: options.fetch ?? ((url, init) => fetch(url, init)) });
  return { fetch: (request) => handle(request, { env: {} }) };
}

function describe({ path, message, hint }: Problem): string {
  return `  ${path.length === 0 ? 'the config' : formatPath(path)}: ${message}${hint === undefined ? '' : ` (${hint})`}`;
}
