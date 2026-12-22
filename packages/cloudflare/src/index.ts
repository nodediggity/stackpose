import { createHandler, formatPath, validateConfig, type Fetch, type Problem } from '@stackpose/core';

/** What a Workers module exports. */
export type Worker = {
  readonly fetch: (request: Request, env?: { readonly [name: string]: unknown }) => Promise<Response>;
};

export type WorkerOptions = {
  /** How upstreams are called: the platform's `fetch` unless set, for tests. */
  readonly fetch?: Fetch;
  /** Where the health check answers, `/__stackpose/health` unless moved; `null` turns it off. */
  readonly healthPath?: string | null;
  /** The most, in bytes, a request's body may hold (1 MB unless set) and an upstream's response body (5 MB). */
  readonly limits?: { readonly requestBytes?: number; readonly upstreamBytes?: number };
};

/**
 * Turns a config into a Workers module: `export default createWorker(config)`. The config is checked once, when the
 * module is evaluated, so a bad config stops the Worker from starting instead of failing every request.
 */
export function createWorker(config: unknown, options: WorkerOptions = {}): Worker {
  const result = validateConfig(config);
  if (!result.ok) throw new Error(['stackpose config is invalid:', ...result.problems.map(describe)].join('\n'));
  checkOptions(options);
  const handle = createHandler(result.config, {
    // Workers throws "Illegal invocation" when fetch is called as a method of another object, so call it plainly.
    fetch: options.fetch ?? ((url, init) => fetch(url, init)),
    ...(options.healthPath === undefined ? {} : { healthPath: options.healthPath }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  return { fetch: (request, env = {}) => handle(request, { env: textBindings(env) }) };
}

/**
 * Workers' `env` holds secrets and variables, which are text, and bindings such as KV, which are objects. Only the text
 * ones reach templates, so `${env.X}` can never render an object: naming one is `missing_value`, like an unset secret.
 */
function textBindings(env: { readonly [name: string]: unknown }): { readonly [name: string]: string } {
  const text: { [name: string]: string } = Object.create(null);
  for (const [name, value] of Object.entries(env)) if (typeof value === 'string') text[name] = value;
  return text;
}

/** Options come from code, not the config, so a mistake in one is a programming error: a `TypeError`, thrown at start. */
function checkOptions({ healthPath, limits }: WorkerOptions): void {
  if (healthPath !== undefined && healthPath !== null && !(typeof healthPath === 'string' && healthPath.startsWith('/'))) {
    throw new TypeError('healthPath must start with "/", or be null to turn the health check off');
  }
  for (const name of ['requestBytes', 'upstreamBytes'] as const) {
    const bytes: unknown = limits?.[name];
    if (bytes !== undefined && !(Number.isSafeInteger(bytes) && (bytes as number) > 0)) {
      throw new TypeError(`limits.${name} must be a positive whole number of bytes`);
    }
  }
}

function describe({ path, message, hint }: Problem): string {
  return `  ${path.length === 0 ? 'the config' : formatPath(path)}: ${message}${hint === undefined ? '' : ` (${hint})`}`;
}
