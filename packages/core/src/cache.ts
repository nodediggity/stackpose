import type { Config } from './config.ts';

/**
 * Where routes with `cache` keep their answers: the shape of Workers' `caches.default`. Keys are URLs that
 * `cacheKey` builds. A cache that throws is treated as empty, and never changes an answer.
 */
export type ResponseCache = {
  readonly match: (key: string) => Promise<Response | undefined>;
  readonly put: (key: string, response: Response) => Promise<void>;
};

/** When a kept answer stops being used, in milliseconds since 1970, whatever the platform does with its max-age. */
export const expiresHeader = 'x-stackpose-expires';

/**
 * Until when a kept answer past `x-stackpose-expires` may still be served while a fresh one loads, in milliseconds since
 * 1970. Only a route with `cache.stale` writes it, so an answer kept without it is never served stale.
 */
export const staleUntilHeader = 'x-stackpose-stale-until';

/** What a cache key is made from. */
export type CacheKeyInput = {
  /** The config's hash, so a changed config never reads what an older one kept. */
  readonly config: string;
  /** The route that matched, as its method and path pattern, such as `GET /users/:id`. */
  readonly route: string;
  /** The request's URL. Its path and query are hashed, unless `params` and `query` say what to use; its origin is the key's own. */
  readonly url: URL;
  /**
   * The route's parameters, decoded, in place of the URL's path. A route's path and its parameters say the same
   * thing, but a path can be written many ways (`/users/1`, `/users/%31`, `/users/1/`) that would each miss the cache.
   */
  readonly params?: { readonly [name: string]: string };
  /**
   * The query parameters the route reads. When given, only these split the cache: any other parameter changes nothing
   * the route sends or answers, and keying on it would let a client skip the cache by adding one, such as `?_=1`.
   */
  readonly query?: readonly string[];
  /** The request's headers. Only those in `vary` are read. */
  readonly headers: Headers;
  /** The header names, in lower case, whose values split the cache. */
  readonly vary: readonly string[];
  /** For a versioned route, the range that answered. */
  readonly range?: string;
  /** The claims of the app's token that the route reads, by name: each user's answer is kept apart by them. */
  readonly claims?: { readonly [name: string]: unknown };
};

/**
 * The URL a route's answer is kept under: on the request's own host, which the platform's cache serves, as
 * `/__stackpose/cache/<hash>`. Every other piece goes into one SHA-256 hash, so the key never holds the
 * request's path, query or headers, and a token in a `vary` header never sits in the cache. The query is sorted
 * by name, so its order never splits the cache, and a missing header differs from an empty one.
 */
export async function cacheKey(input: CacheKeyInput): Promise<string> {
  const read = input.query;
  // Sorted by name only: the sort is stable, and only the first value of a repeated name is read, so their order counts.
  const query = [...input.url.searchParams]
    .filter(([name]) => read === undefined || read.includes(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const varied = input.vary.map((name) => [name, input.headers.get(name)]);
  const pieces = [input.config, input.route, input.params ?? input.url.pathname, query, input.range ?? null, varied, ...(input.claims === undefined ? [] : [Object.entries(input.claims)])];
  return `${input.url.origin}/__stackpose/cache/${await sha256(JSON.stringify(pieces))}`;
}

/** A hash of the whole config, computed once per handler. */
export function configHash(config: Config): Promise<string> {
  return sha256(JSON.stringify(config));
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
