import { createHandler, expiresHeader, formatPath, staleUntilHeader, validateConfig, type Fetch, type HandleContext, type Problem, type RequestMetrics, type ResponseCache } from '@stackpose/core';

export type { RequestMetrics } from '@stackpose/core';

/** A Worker's bindings: secrets and variables (text), and bindings such as KV or Analytics Engine (objects). */
export type WorkerEnv = { readonly [name: string]: unknown };

/** The part of Workers' execution context stackpose uses, so it needs no dependency on `@cloudflare/workers-types`. */
export type ExecutionContext = { waitUntil(promise: Promise<unknown>): void; passThroughOnException(): void };

/** What a Workers module exports. */
export type Worker = {
  readonly fetch: (request: Request, env?: WorkerEnv, ctx?: ExecutionContext) => Promise<Response>;
};

export type WorkerOptions = {
  /** How upstreams are called: the platform's `fetch` unless set, for tests. */
  readonly fetch?: Fetch;
  /** Whether responses to a route say how long each step took, in `Server-Timing`. On unless `false`. */
  readonly serverTiming?: boolean;
  /**
   * Where each failed step, and each route that failed by itself, is written as one line of JSON: `console.warn`
   * unless set, which Workers Logs collects, and nowhere when `null`. Lines never hold bodies, headers, URLs or `env`.
   */
  readonly log?: ((line: string) => void) | null;
  /** Where the health check answers, `/__stackpose/health` unless moved; `null` turns it off. */
  readonly healthPath?: string | null;
  /**
   * The most, in bytes, a request's body may hold (1 MB unless set), an upstream's response body (5 MB), and all of one
   * request's upstream response bodies together (16 MB), which keeps a route's parallel steps within the isolate's memory.
   */
  readonly limits?: { readonly requestBytes?: number; readonly upstreamBytes?: number; readonly totalUpstreamBytes?: number };
  /**
   * Called once for every request but the health check, after its response is built, with the Worker's whole `env`
   * and `ctx`, so it can write to an Analytics Engine binding. A promise it returns is handed to `ctx.waitUntil`. It
   * runs before the response is returned, so its synchronous part should be quick. An error it throws is caught.
   */
  readonly onMetrics?: (report: RequestMetrics, env: WorkerEnv, ctx: ExecutionContext | undefined) => unknown;
  /**
   * Where routes with `cache` keep their answers: `caches.default` unless set, and nowhere when `null`. The Cache API
   * keeps answers per data centre, and works on a custom domain; it may do nothing on `*.workers.dev`.
   */
  readonly cache?: ResponseCache | null;
  /**
   * The KV binding where routes with `cache.store: kv` keep their answers: `STACKPOSE_CACHE` unless set. Without a KV
   * binding by that name, such a route answers 500, and the log says `cache unavailable`.
   */
  readonly kv?: string;
};

/** The part of a Workers KV namespace stackpose uses. */
type KvNamespace = {
  getWithMetadata(key: string, options: { readonly type: 'text' }): Promise<{ readonly value: string | null; readonly metadata: unknown }>;
  put(key: string, value: string, options: { readonly expirationTtl: number; readonly metadata: unknown }): Promise<void>;
};

/** The shortest `expirationTtl` KV accepts, in seconds. stackpose's own expiry, in the metadata, decides when an answer is used. */
const kvShortestTtl = 60;

/** What the core is handed for each request: the text bindings, and the Worker's own `env` and `ctx` for onMetrics. */
type WorkerContext = HandleContext & { readonly workerEnv: WorkerEnv; readonly ctx: ExecutionContext | undefined };

/**
 * Turns a config into a Workers module: `export default createWorker(config)`. The config is checked once, when the
 * module is evaluated, so a bad config stops the Worker from starting instead of failing every request.
 */
export function createWorker(config: unknown, options: WorkerOptions = {}): Worker {
  const result = validateConfig(config);
  if (!result.ok) throw new Error(['stackpose config is invalid:', ...result.problems.map(describe)].join('\n'));
  checkOptions(options);
  const { onMetrics } = options;
  const cache = options.cache === undefined ? platformCache() : options.cache;
  const kvBinding = options.kv ?? 'STACKPOSE_CACHE';
  const usesKv = result.config.routes.some((route) => route.cache?.store === 'kv');
  const handle = createHandler<WorkerContext>(result.config, {
    // Workers throws "Illegal invocation" when fetch is called as a method of another object, so call it plainly.
    fetch: options.fetch ?? ((url, init) => fetch(url, init)),
    ...(options.serverTiming === undefined ? {} : { serverTiming: options.serverTiming }),
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.healthPath === undefined ? {} : { healthPath: options.healthPath }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(cache === null ? {} : { cache }),
    ...(onMetrics === undefined ? {} : { onMetrics: (report, { workerEnv, ctx }) => onMetrics(report, workerEnv, ctx) }),
  });
  return {
    fetch: (request, env = {}, ctx) =>
      handle(request, {
        env: textBindings(env),
        workerEnv: env,
        ctx,
        // Called on ctx: Workers throws "Illegal invocation" for a waitUntil taken off it.
        ...(ctx === undefined ? {} : { waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise) }),
        ...(usesKv ? { stores: { kv: kvStore(env[kvBinding]) } } : {}),
      }),
  };
}

/** Workers' `caches.default`, or `null` where there is none, such as in Node. Its methods are called on it, never taken off it. */
function platformCache(): ResponseCache | null {
  const found = (globalThis as { caches?: { default?: ResponseCache } }).caches?.default;
  if (found === undefined) return null;
  return { match: (key) => found.match(key), put: (key, response) => found.put(key, response) };
}

/**
 * A KV binding as a cache, or `null` when what's bound isn't one. An answer's body is the value, and its expiry times go
 * in the metadata, so one read gets both. Methods are called on the binding, never taken off it.
 */
function kvStore(bound: unknown): ResponseCache | null {
  if (!isKvNamespace(bound)) return null;
  return {
    async match(key) {
      const { value, metadata } = await bound.getWithMetadata(key, { type: 'text' });
      if (value === null) return undefined;
      const times = (typeof metadata === 'object' && metadata !== null ? metadata : {}) as { expires?: unknown; staleUntil?: unknown };
      const headers = new Headers({ 'content-type': 'application/json; charset=utf-8' });
      if (typeof times.expires === 'number') headers.set(expiresHeader, String(times.expires));
      if (typeof times.staleUntil === 'number') headers.set(staleUntilHeader, String(times.staleUntil));
      return new Response(value, { headers });
    },
    async put(key, response) {
      const metadata: { expires?: number; staleUntil?: number } = {};
      const expires = Number(response.headers.get(expiresHeader));
      const staleUntil = response.headers.get(staleUntilHeader);
      if (Number.isFinite(expires)) metadata.expires = expires;
      if (staleUntil !== null && Number.isFinite(Number(staleUntil))) metadata.staleUntil = Number(staleUntil);
      const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1] ?? 0);
      await bound.put(key, await response.text(), { expirationTtl: Math.max(kvShortestTtl, maxAge), metadata });
    },
  };
}

function isKvNamespace(value: unknown): value is KvNamespace {
  const kv = value as { getWithMetadata?: unknown; put?: unknown } | null;
  return typeof value === 'object' && kv !== null && typeof kv.getWithMetadata === 'function' && typeof kv.put === 'function';
}

/**
 * Workers' `env` holds secrets and variables, which are text, and bindings such as KV, which are objects. Only the text
 * ones reach templates, so `${env.X}` can never render an object: to a template one is missing, like an unset secret.
 */
function textBindings(env: WorkerEnv): { readonly [name: string]: string } {
  const text: { [name: string]: string } = Object.create(null);
  for (const [name, value] of Object.entries(env)) if (typeof value === 'string') text[name] = value;
  return text;
}

/** Options come from code, not the config, so a mistake in one is a programming error: a `TypeError`, thrown at start. */
function checkOptions({ healthPath, limits, kv }: WorkerOptions): void {
  if (kv !== undefined && !(typeof kv === 'string' && kv.length > 0)) throw new TypeError('kv must name a KV binding, such as "STACKPOSE_CACHE"');
  if (healthPath !== undefined && healthPath !== null && !(typeof healthPath === 'string' && healthPath.startsWith('/'))) {
    throw new TypeError('healthPath must start with "/", or be null to turn the health check off');
  }
  for (const name of ['requestBytes', 'upstreamBytes', 'totalUpstreamBytes'] as const) {
    const bytes: unknown = limits?.[name];
    if (bytes !== undefined && !(Number.isSafeInteger(bytes) && (bytes as number) > 0)) {
      throw new TypeError(`limits.${name} must be a positive whole number of bytes`);
    }
  }
}

function describe({ path, message, hint }: Problem): string {
  return `  ${path.length === 0 ? 'the config' : formatPath(path)}: ${message}${hint === undefined ? '' : ` (${hint})`}`;
}
