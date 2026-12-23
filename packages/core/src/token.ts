import type { Auth } from './config.ts';
import { defaultUpstreamBytes, megabytes, readLimited } from './limits.ts';
import { secretOf } from './request.ts';
import type { Values } from './render.ts';
import type { StepError } from './response.ts';
import type { Clock, Fetch } from './run.ts';

/** An upstream's auth when it signs in with OAuth2 client credentials. */
export type OAuth2 = Extract<Auth, { readonly type: 'oauth2-client-credentials' }>;

/** An access token, and how long it lives in milliseconds when the token endpoint said. */
export type Token = { readonly token: string; readonly expiresIn?: number };

export type TokenResult = { readonly ok: true; readonly value: Token } | { readonly ok: false; readonly error: StepError };

/**
 * Asks the token endpoint for an access token (RFC 6749 section 4.4). The client signs in with HTTP Basic, its ID and
 * secret form-encoded first (section 2.3.1), or in the form with `clientAuth: body`. Errors never hold the answer, the
 * token or a secret.
 */
export async function requestToken(
  auth: OAuth2,
  values: Values,
  options: { readonly fetch: Fetch; readonly signal: AbortSignal; readonly maxBytes?: number },
): Promise<TokenResult> {
  const id = secretOf(auth.clientId.secret, values);
  if (!id.ok) return { ok: false, error: { code: 'missing_value', message: id.error } };
  const secret = secretOf(auth.clientSecret.secret, values);
  if (!secret.ok) return { ok: false, error: { code: 'missing_value', message: secret.error } };

  const form = new URLSearchParams({ grant_type: 'client_credentials' });
  if (auth.scopes !== undefined) form.set('scope', auth.scopes.join(' '));
  if (auth.audience !== undefined) form.set('audience', auth.audience);
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (auth.clientAuth === 'body') {
    form.set('client_id', id.value);
    form.set('client_secret', secret.value);
  } else {
    headers.authorization = `Basic ${btoa(`${formEncode(id.value)}:${formEncode(secret.value)}`)}`;
  }

  let response: Response;
  try {
    response = await options.fetch(auth.tokenUrl, { method: 'POST', headers, body: form.toString(), redirect: 'manual', signal: options.signal });
  } catch {
    return failed(options.signal.aborted ? 'the token request timed out' : "the token endpoint couldn't be reached");
  }
  if (response.status < 200 || response.status > 299) {
    await response.body?.cancel().catch(() => {});
    return failed(`the token endpoint answered ${response.status}`);
  }
  const maxBytes = options.maxBytes ?? defaultUpstreamBytes;
  let body: unknown;
  try {
    const read = await readLimited(response, maxBytes);
    if (!read.ok) return failed(`the token answer is over ${megabytes(maxBytes)}`);
    body = JSON.parse(read.text);
  } catch {
    return failed(options.signal.aborted ? 'the token request timed out' : "the token answer isn't JSON");
  }
  return readToken(body);
}

function readToken(body: unknown): TokenResult {
  const answer = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const token = Object.hasOwn(answer, 'access_token') ? answer.access_token : undefined;
  if (typeof token !== 'string' || token === '') return failed('the token answer has no access_token');
  if (/[\r\n\0]/.test(token)) return failed("the token answer's access_token can't be sent in a header");
  const type = Object.hasOwn(answer, 'token_type') ? answer.token_type : undefined;
  if (type !== undefined && (typeof type !== 'string' || type.toLowerCase() !== 'bearer')) return failed("the token answer's token_type isn't Bearer");
  if (!Object.hasOwn(answer, 'expires_in')) return { ok: true, value: { token } };
  const seconds = secondsOf(answer.expires_in);
  if (seconds === undefined) return failed("the token answer's expires_in isn't a number of seconds");
  return { ok: true, value: { token, expiresIn: seconds * 1000 } };
}

function secondsOf(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value === 'string' && /^[0-9]{1,10}$/.test(value)) return Number(value);
  return undefined;
}

/** application/x-www-form-urlencoded, as RFC 6749 asks for the ID and secret before Basic. */
function formEncode(text: string): string {
  return new URLSearchParams([['', text]]).toString().slice(1);
}

function failed(message: string): TokenResult {
  return { ok: false, error: { code: 'upstream_auth_failed', message } };
}

/** How long a token without `expires_in` is used, as it says nothing of when it expires. */
export const defaultTokenLife = 300_000;

/** A token is renewed this long before it expires, or at half its life when that's sooner. */
export const tokenRenewal = 60_000;

/**
 * Access tokens, kept in memory for the life of the isolate. Keyed by upstream and client ID, so a rotated client ID
 * never reuses an old token. Requests that need a token while one is fetched share that fetch; a failure isn't kept.
 */
export type TokenCache = {
  readonly get: (
    upstream: string,
    auth: OAuth2,
    values: Values,
    options: { readonly timeout: number; readonly signal: AbortSignal },
  ) => Promise<TokenResult>;
  /** Forgets the upstream's token if it's still `token`, as after the upstream refused it. */
  readonly drop: (upstream: string, token: string) => void;
};

type Entry =
  | { readonly upstream: string; readonly token: string; readonly usableUntil: number }
  | { readonly upstream: string; readonly pending: Promise<TokenResult> };

export function tokenCache(options: { readonly fetch: Fetch; readonly clock: Clock; readonly maxBytes?: number }): TokenCache {
  const entries = new Map<string, Entry>();
  const { clock } = options;

  function fetchToken(key: string, upstream: string, auth: OAuth2, values: Values, timeout: number): Promise<TokenResult> {
    const startedAt = clock.now();
    const timer = new AbortController();
    const controller = new AbortController();
    void clock.wait(timeout, timer.signal).then(() => {
      if (!timer.signal.aborted) controller.abort(new DOMException('the token request timed out', 'TimeoutError'));
    });
    const pending = requestToken(auth, values, { fetch: options.fetch, signal: controller.signal, ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }) })
      .then((result) => {
        timer.abort();
        if (entries.get(key) === entry) {
          if (result.ok) {
            const life = result.value.expiresIn;
            const usableFor = life === undefined ? defaultTokenLife : life - Math.min(tokenRenewal, life / 2);
            entries.set(key, { upstream, token: result.value.token, usableUntil: startedAt + usableFor });
          } else {
            entries.delete(key);
          }
        }
        return result;
      });
    const entry: Entry = { upstream, pending };
    entries.set(key, entry);
    return pending;
  }

  return {
    get(upstream, auth, values, { timeout, signal }) {
      const id = secretOf(auth.clientId.secret, values);
      if (!id.ok) return Promise.resolve({ ok: false, error: { code: 'missing_value', message: id.error } });
      const key = JSON.stringify([upstream, id.value]);
      const entry = entries.get(key);
      if (entry !== undefined && 'token' in entry && clock.now() < entry.usableUntil) return Promise.resolve({ ok: true, value: { token: entry.token } });
      const pending = entry !== undefined && 'pending' in entry ? entry.pending : fetchToken(key, upstream, auth, values, timeout);
      return new Promise<TokenResult>((resolve) => {
        const stop = () => resolve(failed('the token request timed out'));
        if (signal.aborted) return stop();
        signal.addEventListener('abort', stop, { once: true });
        void pending.then((result) => {
          signal.removeEventListener('abort', stop);
          resolve(result);
        });
      });
    },
    drop(upstream, token) {
      for (const [key, entry] of entries) {
        if (entry.upstream === upstream && 'token' in entry && entry.token === token) entries.delete(key);
      }
    },
  };
}
