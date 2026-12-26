import type { TokenAlgorithm } from './config.ts';
import { importKeys, pickKey, type ImportedKey, type KeySource } from './jwt.ts';
import { defaultUpstreamBytes, readLimited } from './limits.ts';
import type { Clock, Fetch } from './run.ts';

export type KeySetOptions = {
  /** The issuer's JSON Web Key Set. */
  readonly url: string;
  readonly algorithms: readonly TokenAlgorithm[];
  readonly fetch: Fetch;
  readonly clock: Clock;
  /** The most the key set's answer may hold, in bytes: 5 MB unless set. */
  readonly maxBytes?: number;
};

/** How long keys are kept when the answer doesn't say, and the least and most an answer's max-age is taken as. */
export const keyLife = { fallback: 3_600_000, shortest: 300_000, longest: 86_400_000 } as const;

/** How long keys that can't be refreshed are still used past their life: a day. */
export const keyGrace = 86_400_000;

/** The least time between two fetches that weren't asked for by keys running out: for an unknown kid, or after a failure. */
export const keyRetry = 30_000;

/** How long one fetch of the key set may take. */
export const keyTimeout = 5_000;

/**
 * The issuer's keys, fetched when first needed and kept for the life its answer gives, within 5 minutes to a day, or an
 * hour without one: one copy per handler, so on Workers per isolate. A token whose kid isn't among them fetches the set
 * again, at most once every 30 seconds, so tokens with made-up kids can't make each request call the issuer. While a
 * fetch runs, requests wait on that one. When a fetch fails, the old keys are used for up to a day past their life.
 */
export function keySet(options: KeySetOptions): KeySource {
  const { clock } = options;
  let keys: readonly ImportedKey[] | undefined;
  let expires = 0;
  let lastFetch = Number.NEGATIVE_INFINITY;
  let fetching: Promise<void> | undefined;

  const refresh = (): Promise<void> => {
    fetching ??= (async () => {
      lastFetch = clock.now();
      const got = await fetchKeys(options);
      if (got !== undefined) {
        keys = got.keys;
        expires = clock.now() + got.life;
      }
    })().finally(() => (fetching = undefined));
    return fetching;
  };

  return async (kid, alg) => {
    const recently = () => clock.now() - lastFetch < keyRetry;
    if (keys === undefined || clock.now() >= expires) {
      if (fetching !== undefined || !recently()) await refresh();
    }
    if (keys === undefined || clock.now() >= expires + keyGrace) return { ok: false, reason: 'keys_unavailable' };
    let key = pickKey(keys, kid, alg);
    if (key === undefined && (fetching !== undefined || !recently())) {
      await (fetching ?? refresh());
      key = pickKey(keys, kid, alg);
    }
    return key === undefined ? { ok: false, reason: 'unknown_key' } : { ok: true, key };
  };
}

async function fetchKeys(options: KeySetOptions): Promise<{ readonly keys: readonly ImportedKey[]; readonly life: number } | undefined> {
  const controller = new AbortController();
  const timer = new AbortController();
  void options.clock.wait(keyTimeout, timer.signal).then(() => controller.abort());
  try {
    // Never redirected: the keys decide whose tokens are accepted, so they come only from the URL the config names.
    const response = await options.fetch(options.url, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'manual', signal: controller.signal });
    if (response.status < 200 || response.status > 299) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    const read = await readLimited(response, options.maxBytes ?? defaultUpstreamBytes);
    if (!read.ok) return undefined;
    const keys = await importKeys(JSON.parse(read.text), options.algorithms);
    return { keys, life: lifeOf(response.headers.get('cache-control')) };
  } catch {
    return undefined;
  } finally {
    timer.abort();
  }
}

function lifeOf(cacheControl: string | null): number {
  const seconds = /(?:^|[,\s])max-age=(\d+)/i.exec(cacheControl ?? '')?.[1];
  if (seconds === undefined) return keyLife.fallback;
  return Math.min(keyLife.longest, Math.max(keyLife.shortest, Number(seconds) * 1000));
}
