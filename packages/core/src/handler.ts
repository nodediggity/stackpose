import { cacheKey, configHash, expiresHeader, staleUntilHeader, type ResponseCache } from './cache.ts';
import { stepSets, type CacheStore, type Config, type Route, type RouteCache } from './config.ts';
import { readRequest, type IncomingRequest } from './incoming.ts';
import { requestClaimsRead, requestQueryRead } from './references.ts';
import { checkToken, tokenAlgorithms, type Claims, type TokenRefusal } from './jwt.ts';
import { keySet } from './jwks.ts';
import { routeTable } from './routes.ts';
import { tokenCache } from './token.ts';
import { failureStatus } from './response.ts';
import { cancelled, platformClock, runRoute, type Clock, type Fetch, type RouteFailure, type RunnableRoute, type StepReport } from './run.ts';
import { inRange, parseAppVersion, parseRange, type Range } from './semver.ts';

export type HandlerOptions<Context extends HandleContext = HandleContext> = {
  readonly fetch: Fetch;
  readonly clock?: Clock;
  readonly random?: () => number;
  /** Whether responses to a route say how long each step took, in `Server-Timing`. On unless `false`. */
  readonly serverTiming?: boolean;
  /** Where the health check answers, `/__stackpose/health` unless moved; `null` turns it off. */
  readonly healthPath?: string | null;
  /**
   * Called once for every request but the health check, after its response is built, with the context the request was
   * handled with. A promise it returns is handed to the context's `waitUntil`, so work it starts can finish after the
   * response is sent. An error it throws, or a promise it returns that rejects, is caught: metrics never change a response.
   */
  readonly onMetrics?: (report: RequestMetrics, context: Context) => unknown;
  /**
   * Where each failed step, and each route that failed by itself, is written as one line of JSON: `console.warn` unless
   * set, and nowhere when `null`. Lines hold only names, codes and times: never bodies, headers, URLs or `env`.
   */
  readonly log?: ((line: string) => void) | null;
  /**
   * The most, in bytes, a request's body may hold (1 MB unless set), an upstream's response body (5 MB), and all of one
   * request's upstream response bodies together (16 MB).
   */
  readonly limits?: { readonly requestBytes?: number; readonly upstreamBytes?: number; readonly totalUpstreamBytes?: number };
  /** Where routes with `cache` keep their answers, such as Workers' `caches.default`. Without one, nothing is kept. */
  readonly cache?: ResponseCache;
  /** The time in milliseconds since 1970, for when kept answers expire: `Date.now` unless set. */
  readonly wallClock?: () => number;
};

/**
 * What one request did: the route it matched, by its path pattern, or `null`; the status it was answered with, and the
 * error code when that isn't 200; its whole time; and each step that ran. Frozen.
 */
export type RequestMetrics = {
  readonly route: string | null;
  readonly method: string;
  readonly status: number;
  readonly durationMs: number;
  readonly code?: string;
  /** For a route with versions: the range that answered, or `null` when none did. */
  readonly version?: string | null;
  /**
   * For a route with `cache`, when a cache was given: whether the answer was kept from before (`hit`), kept but past its
   * ttl and within `stale` (`stale`), or not kept (`miss`). `refresh` reports the run that refreshes a stale answer,
   * after its response: its status is the one the route would have answered.
   */
  readonly cache?: 'hit' | 'miss' | 'stale' | 'refresh';
  readonly steps: readonly StepReport[];
};

export type HandleContext = {
  /** What `${env.NAME}` reads. */
  readonly env: { readonly [name: string]: string };
  /** Keeps the platform running until a promise settles, after the response is sent, as Workers' `ctx.waitUntil`. */
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  /**
   * Stores for this request, for a platform whose stores arrive with each request, as Workers' KV bindings do. `kv` is
   * where routes with `cache.store: kv` keep their answers; `null` or unset, such a route answers 500.
   */
  readonly stores?: { readonly kv?: ResponseCache | null };
};

export type Handle<Context extends HandleContext = HandleContext> = (request: Request, context: Context) => Promise<Response>;

const jsonType = 'application/json; charset=utf-8';

/** An error body: the code, the core's own message, and the step and upstream status when known. */
function errorResponse(
  status: number,
  failure: RouteFailure | { readonly error: { readonly code: string; readonly message: string } },
  headers: { readonly [name: string]: string } = {},
): Response {
  const { error } = failure;
  const body = {
    code: error.code,
    message: error.message,
    ...('step' in failure && failure.step !== undefined ? { step: failure.step } : {}),
    ...('status' in error && error.status !== undefined ? { status: error.status } : {}),
  };
  return new Response(JSON.stringify({ error: body }), { status, headers: { 'content-type': jsonType, 'cache-control': 'no-store', ...headers } });
}

/** What a request without a valid token is answered, whatever the reason, so the answer says nothing about the token. */
const invalidToken = { error: { code: 'invalid_token', message: "the request's token isn't valid" } } as const;

/** Clock difference allowed for a token's times unless `tokens.leeway` says: a minute. */
const defaultLeeway = 60_000;

function withClaims(request: IncomingRequest, claims: Claims | undefined): IncomingRequest {
  return claims === undefined ? request : { ...request, claims };
}

/** The claims a cached route reads, with the values this request's token gives them, for its cache key. */
function claimsKey(names: readonly string[] | undefined, claims: Claims | undefined): { readonly claims?: { readonly [name: string]: unknown } } {
  if (names === undefined || names.length === 0) return {};
  return { claims: Object.fromEntries(names.map((name) => [name, claims !== undefined && Object.hasOwn(claims, name) ? claims[name] : null])) };
}

/** What a bug in stackpose, or a platform set up wrongly, answers: nothing about either. */
const internalError = { error: { code: 'internal', message: 'stackpose hit an unexpected error' } } as const;

function notAllowed(allow: readonly string[]): Response {
  const listed = allow.join(', ');
  return errorResponse(405, { error: { code: 'method_not_allowed', message: `this path takes ${listed}` } }, { allow: listed });
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && typeof (value as { then?: unknown }).then === 'function';
}

function ignore(): undefined {
  return undefined;
}

/** A HEAD request gets the headers it would have had, and no body. */
function withoutBody(response: Response): Response {
  return new Response(null, { status: response.status, headers: response.headers });
}

/** Waits for `work`, unless `signal` aborts first, when it gives `undefined`. A body the app stops sending may never end. */
async function whileWanted<T>(signal: AbortSignal, work: Promise<T>): Promise<T | undefined> {
  if (signal.aborted) return undefined;
  let stop = () => {};
  const abandoned = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
    signal.addEventListener('abort', stop);
  });
  try {
    return await Promise.race([work, abandoned]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/**
 * A route's answer as it is kept: fresh until its ttl, then, with `stale`, servable while it refreshes until `stale` more
 * has passed. The platform may drop it once both have.
 */
function toKeep(body: string, caching: RouteCache, now: number): Response {
  const stale = caching.stale ?? 0;
  const headers: Record<string, string> = { 'content-type': jsonType, 'cache-control': `max-age=${Math.ceil((caching.ttl + stale) / 1000)}`, [expiresHeader]: String(now + caching.ttl) };
  if (caching.stale !== undefined) headers[staleUntilHeader] = String(now + caching.ttl + caching.stale);
  return new Response(body, { headers });
}

/** Each step that ran, in the route's order, then the route's whole time, in whole milliseconds. */
function serverTiming(steps: readonly StepReport[], totalMs: number): string {
  return [...steps.map((each) => `${each.step};dur=${Math.round(each.durationMs)}`), `total;dur=${Math.round(totalMs)}`].join(', ');
}

/** Answers HTTP requests for a validated config. Routes are compiled once, here. */
export function createHandler<Context extends HandleContext = HandleContext>(config: Config, options: HandlerOptions<Context>): Handle<Context> {
  const routes = routeTable(config.routes);
  const forwarded = config.forwardHeaders ?? [];
  // The headers `forward` auth sends on, read for that alone.
  const authForwarded = [...new Set(Object.values(config.upstreams).flatMap((upstream) => (upstream.auth?.type === 'forward' ? [upstream.auth.header] : [])))];
  const healthPath = options.healthPath === undefined ? '/__stackpose/health' : options.healthPath;
  const clock = options.clock ?? platformClock;
  // Access tokens for upstreams that sign in with OAuth2, kept for the handler's life: on Workers, the isolate's.
  const tokens = tokenCache({ fetch: options.fetch, clock, ...(options.limits?.upstreamBytes === undefined ? {} : { maxBytes: options.limits.upstreamBytes }) });
  const log = options.log === undefined ? (line: string) => console.warn(line) : options.log;
  const versionHeader = config.versionHeader ?? 'x-app-version';
  const fallbackVersion = config.missingVersion === 'default' && config.defaultVersion !== undefined ? parseAppVersion(config.defaultVersion) : undefined;
  // Each versioned route's ranges, read once, with what each version runs, built once so its step plan is worked
  // out once too. Validation has checked every range.
  const ranges = new Map<Route, readonly { readonly range: string; readonly matches: Range; readonly runs: RunnableRoute }[]>(
    config.routes.flatMap((route) =>
      route.versions === undefined
        ? []
        : [[route, route.versions.map((version) => ({ range: version.range, matches: rangeOf(version.range), runs: { steps: version.steps, respond: version.respond, ...(route.timeout === undefined ? {} : { timeout: route.timeout }) } }))] as const],
    ),
  );
  // The query parameters each cached route reads, in any of its versions: the only ones that split what it keeps.
  const queriesRead = new Map<Route, readonly string[]>(
    config.routes.flatMap((route) => (route.cache === undefined ? [] : [[route, [...new Set(stepSets(route).flatMap((set) => requestQueryRead(set.steps)))]] as const])),
  );
  /** What answering a request found out, for its metrics. */
  type Seen = { route: string | null; steps: readonly StepReport[]; code?: string; version?: string | null; cache?: 'hit' | 'miss' | 'stale' | 'refresh'; health?: true; routeFailed?: true; thrown?: string; unavailable?: CacheStore; refused?: TokenRefusal; keysUnavailable?: true };
  const wallClock = options.wallClock ?? Date.now;
  /** Reports a refresh, after the response, with the request's context. */
  type Told = (seen: Seen, status: number, began: number) => void;
  let hashed: Promise<string> | undefined;
  const tokenRules = config.tokens;
  // The issuer's keys, fetched when a token first needs them and kept for the handler's life: on Workers, the isolate's.
  const keys = tokenRules === undefined ? undefined : keySet({ url: tokenRules.jwks, algorithms: tokenRules.algorithms ?? tokenAlgorithms, fetch: options.fetch, clock, ...(options.limits?.upstreamBytes === undefined ? {} : { maxBytes: options.limits.upstreamBytes }) });
  // The claims each cached route reads, in any of its versions: each user's answer is kept apart by their values.
  const claimsRead = new Map<Route, readonly string[]>(
    config.routes.flatMap((route) => (route.cache === undefined ? [] : [[route, [...new Set(stepSets(route).flatMap((set) => requestClaimsRead(set.steps)))]] as const])),
  );
  /**
   * Checks the app's token for a route that asks for one: its claims; `undefined` when an optional token wasn't sent;
   * or why the request can't go on.
   */
  const tokenOf = async (request: Request, route: Route): Promise<{ readonly ok: true; readonly claims?: Claims } | { readonly ok: false; readonly reason: TokenRefusal | 'keys_unavailable' }> => {
    if (tokenRules === undefined || keys === undefined) return { ok: true };
    const wanted = route.token ?? 'required';
    if (wanted === 'none') return { ok: true };
    const sent = request.headers.get(tokenRules.header ?? 'authorization');
    if (sent === null) return wanted === 'optional' ? { ok: true } : { ok: false, reason: 'missing' };
    const token = /^bearer +([^\s]+) *$/i.exec(sent)?.[1];
    if (token === undefined) return { ok: false, reason: 'malformed' };
    const checked = await checkToken(token, keys, { issuer: tokenRules.issuer, audience: tokenRules.audience, algorithms: tokenRules.algorithms ?? tokenAlgorithms, leeway: tokenRules.leeway ?? defaultLeeway, now: wallClock() });
    return checked.ok ? { ok: true, claims: checked.claims } : { ok: false, reason: checked.reason };
  };
  /** The headers `forward` auth sends on, as the app sent them. */
  const credentialsOf = (request: Request): Record<string, string> => {
    const credentials: Record<string, string> = {};
    for (const name of authForwarded) {
      const value = request.headers.get(name);
      if (value !== null) credentials[name] = value;
    }
    return credentials;
  };
  const { upstreamBytes, totalUpstreamBytes } = options.limits ?? {};
  const runOptions = {
    ...options,
    tokens,
    ...(upstreamBytes === undefined ? {} : { upstreamBytes }),
    ...(totalUpstreamBytes === undefined ? {} : { totalUpstreamBytes }),
  };
  // The keys of stale answers being refreshed in this isolate, so each is refreshed by one request at a time.
  const refreshing = new Set<string>();
  /**
   * Runs a route again for a stale answer, after its response, and keeps what it gives if it's whole. It never reads the
   * app's signal: the app has its answer and may have hung up. The route's own timeout still bounds it.
   */
  const refresh = async (
    request: Request,
    claims: Claims | undefined,
    params: { readonly [name: string]: string },
    route: RunnableRoute,
    env: HandleContext['env'],
    stored: { readonly cache: ResponseCache; readonly key: string; readonly caching: RouteCache },
    told: Told,
    seen: Seen,
  ): Promise<void> => {
    const began = clock.now();
    const read = await readRequest(request, params, forwarded, options.limits?.requestBytes);
    if (!read.ok) return;
    const run = await runRoute(config, route, { request: withClaims(read.value, claims), env, credentials: credentialsOf(request) }, runOptions);
    seen.steps = run.steps;
    if (run.ok && run.partial.length === 0) await stored.cache.put(stored.key, toKeep(JSON.stringify(run.value), stored.caching, wallClock())).catch(ignore);
    if (!run.ok) {
      seen.code = run.failure.error.code;
      if (run.failure.step === undefined) seen.routeFailed = true;
    }
    told(seen, run.ok ? 200 : failureStatus[run.failure.error.code], began);
  };
  const answer = async (request: Request, { env, stores }: HandleContext, seen: Seen, began: number, keep: (promise: Promise<unknown>) => void, told: Told): Promise<Response> => {
    const fail = (status: number, failure: Parameters<typeof errorResponse>[1], headers?: { readonly [name: string]: string }) => {
      seen.code = failure.error.code;
      return errorResponse(status, failure, headers);
    };
    const pathname = new URL(request.url).pathname;
    if (pathname === healthPath) {
      seen.health = true;
      if (request.method !== 'GET' && request.method !== 'HEAD') return notAllowed(['GET', 'HEAD']);
      return new Response('ok', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    const found = routes.match(request.method, pathname);
    if (found.kind === 'not_found') return fail(404, { error: { code: 'not_found', message: 'no route has this path' } });
    if (found.kind === 'method_not_allowed') {
      seen.code = 'method_not_allowed';
      return notAllowed(found.allow);
    }
    if (found.kind === 'invalid_path') return fail(400, { error: { code: 'invalid_request', message: "the path isn't valid percent-encoding" } });
    seen.route = found.route.path;
    // Before the version, the cache and any step: nothing runs, or comes from the cache, for a request without a valid token.
    const checks = tokenRules !== undefined && (found.route.token ?? 'required') !== 'none';
    const token = checks ? await whileWanted(request.signal, tokenOf(request, found.route)) : { ok: true as const };
    if (token === undefined) return fail(failureStatus.cancelled, cancelled);
    if (!token.ok) {
      if (token.reason === 'keys_unavailable') {
        seen.keysUnavailable = true;
        return fail(503, { error: { code: 'token_keys_unavailable', message: "the request's token can't be checked right now" } });
      }
      seen.refused = token.reason;
      return fail(401, invalidToken, { 'www-authenticate': 'Bearer' });
    }
    const { claims } = token;
    let route: RunnableRoute;
    const versions = ranges.get(found.route);
    if (versions === undefined) {
      if (found.route.versions !== undefined) throw new Error('a versioned route has no ranges');
      route = found.route;
    } else {
      seen.version = null;
      const sent = request.headers.get(versionHeader);
      const version = (sent === null ? undefined : parseAppVersion(sent)) ?? fallbackVersion;
      if (version === undefined) {
        const message = sent === null ? `the ${versionHeader} header is missing` : `the ${versionHeader} header isn't a version`;
        return fail(400, { error: { code: 'invalid_app_version', message } });
      }
      const chosen = versions.find((each) => inRange(each.matches, version));
      if (chosen === undefined) {
        return fail(400, { error: { code: 'unsupported_app_version', message: `no version of this route serves app version ${version.join('.')}` } });
      }
      seen.version = chosen.range;
      route = chosen.runs;
    }
    const timing = (steps: readonly StepReport[]): Record<string, string> =>
      options.serverTiming === false ? {} : { 'server-timing': serverTiming(steps, clock.now() - began) };
    const caching = found.route.cache;
    const kept = caching?.store === 'kv' ? stores?.kv : options.cache;
    if (caching?.store === 'kv' && (kept === undefined || kept === null)) {
      // The platform was set up without the store the config names: a deploy's mistake, never the app's.
      seen.code = 'cache_unavailable';
      seen.unavailable = 'kv';
      return errorResponse(500, internalError);
    }
    const cache = kept ?? undefined;
    let key: string | undefined;
    if (cache !== undefined && caching !== undefined) {
      hashed ??= configHash(config);
      key = await cacheKey({
        config: await hashed,
        route: `${found.route.method} ${found.route.path}`,
        url: new URL(request.url),
        params: found.params,
        query: queriesRead.get(found.route) ?? [],
        headers: request.headers,
        vary: caching.vary ?? [],
        ...(seen.version === undefined || seen.version === null ? {} : { range: seen.version }),
        ...claimsKey(claimsRead.get(found.route), claims),
      });
      seen.cache = 'miss';
      const kept = await cache.match(key).catch(ignore);
      const now = wallClock();
      const state = kept === undefined ? 'miss' : Number(kept.headers.get(expiresHeader)) > now ? 'hit' : Number(kept.headers.get(staleUntilHeader)) > now ? 'stale' : 'miss';
      if (kept !== undefined && state !== 'miss') {
        seen.cache = state;
        if (state === 'stale' && !refreshing.has(key)) {
          const refreshed = key;
          refreshing.add(refreshed);
          const again: Seen = { route: seen.route, steps: [], cache: 'refresh', ...(seen.version === undefined ? {} : { version: seen.version }) };
          keep(refresh(request, claims, found.params, route, env, { cache, key: refreshed, caching }, told, again).catch(ignore).finally(() => refreshing.delete(refreshed)));
        }
        const shown = options.serverTiming === false ? {} : { 'server-timing': `cache;desc=${state}, total;dur=${Math.round(clock.now() - began)}` };
        return new Response(await kept.text(), { status: 200, headers: { 'content-type': jsonType, 'cache-control': 'no-store', 'x-stackpose-cache': state, ...shown } });
      }
      // Not awaited: cancelling a body can wait on others reading the same stream.
      void kept?.body?.cancel().catch(ignore);
    }
    const missed: Record<string, string> = seen.cache === 'miss' ? { 'x-stackpose-cache': 'miss' } : {};
    const read = await whileWanted(request.signal, readRequest(request, found.params, forwarded, options.limits?.requestBytes));
    if (read === undefined) return fail(failureStatus.cancelled, cancelled, timing([]));
    if (!read.ok) return fail(read.error.code === 'request_too_large' ? 413 : 400, read, timing([]));
    const run = await runRoute(config, route, { request: withClaims(read.value, claims), env, credentials: credentialsOf(request) }, { ...runOptions, signal: request.signal });
    seen.steps = run.steps;
    if (!run.ok && run.failure.step === undefined) seen.routeFailed = true;
    if (!run.ok) return fail(failureStatus[run.failure.error.code], run.failure, { ...timing(run.steps), ...missed });
    const headers: Record<string, string> = { 'content-type': jsonType, 'cache-control': 'no-store', ...timing(run.steps), ...missed };
    if (run.partial.length === 0) {
      const body = JSON.stringify(run.value);
      if (cache !== undefined && caching !== undefined && key !== undefined) {
        keep(cache.put(key, toKeep(body, caching, wallClock())).catch(ignore));
      }
      return new Response(body, { status: 200, headers });
    }
    headers['x-stackpose-partial'] = 'true';
    const isMap = typeof run.value === 'object' && run.value !== null && !Array.isArray(run.value);
    const body = isMap ? { ...run.value, _errors: run.partial } : run.value;
    return new Response(JSON.stringify(body), { status: 200, headers });
  };
  /** Reports what a request, or a refresh after one, did: to onMetrics, and each failure to the log. */
  const tell = (method: string, seen: Seen, answered: number, began: number, context: Context): void => {
    if (options.onMetrics !== undefined && seen.health === undefined) {
      const { route, steps, code } = seen;
      const report: RequestMetrics = Object.freeze({
        route,
        method,
        status: answered,
        durationMs: clock.now() - began,
        ...(code === undefined ? {} : { code }),
        ...(seen.version === undefined ? {} : { version: seen.version }),
        ...(seen.cache === undefined ? {} : { cache: seen.cache }),
        steps,
      });
      try {
        const sent: unknown = options.onMetrics(report, context);
        if (isThenable(sent)) {
          // Caught whether or not there is a waitUntil to hand it to: `?.` would skip building it.
          const settled = Promise.resolve(sent).then(ignore, ignore);
          context.waitUntil?.(settled);
        }
      } catch {
        // Metrics never change a response.
      }
    }
    if (log !== null && seen.code !== 'cancelled') {
      const { route } = seen;
      // JSON leaves out a status that is undefined.
      const marked = seen.cache === 'refresh' ? { refresh: true } : {};
      const lines: Record<string, unknown>[] = seen.steps.flatMap(({ step, code, status, attempts, durationMs, outcome }) =>
        outcome === 'failed' ? [{ msg: 'step failed', route, method, step, code, status, attempts, durationMs, ...marked }] : [],
      );
      if (seen.thrown !== undefined) lines.push({ msg: 'internal error', method, error: seen.thrown });
      if (seen.unavailable !== undefined) lines.push({ msg: 'cache unavailable', route, method, store: seen.unavailable });
      // The reason only: never the token, its claims or the keys.
      if (seen.refused !== undefined) lines.push({ msg: 'token refused', route, method, reason: seen.refused });
      if (seen.keysUnavailable) lines.push({ msg: 'token keys unavailable', route, method });
      if (seen.routeFailed) lines.push({ msg: 'route failed', route, method, code: seen.code, durationMs: clock.now() - began, ...marked });
      for (const line of lines) {
        try {
          log(JSON.stringify(line));
        } catch {
          // Logging never changes a response.
        }
      }
    }
  };
  return async (request, context) => {
    const began = clock.now();
    const seen: Seen = { route: null, steps: [] };
    let response: Response;
    try {
      // Work that finishes after the response, such as keeping it in the cache. Without waitUntil, it still runs.
      response = await answer(request, context, seen, began, (promise) => context.waitUntil?.(promise), (again, status, from) => tell(request.method, again, status, from, context));
    } catch (error) {
      // A bug in stackpose. Its message could hold values from the request, so only its name is kept.
      seen.code = 'internal';
      seen.thrown = error instanceof Error ? error.name : typeof error;
      response = errorResponse(500, internalError);
    }
    tell(request.method, seen, response.status, began, context);
    // A cache in front must keep each app version's answer apart.
    if (seen.version !== undefined) response.headers.set('vary', versionHeader);
    return request.method === 'HEAD' ? withoutBody(response) : response;
  };
}

function rangeOf(text: string): Range {
  const read = parseRange(text);
  if (!read.ok) throw new Error('an invalid range passed validation');
  return read.range;
}
