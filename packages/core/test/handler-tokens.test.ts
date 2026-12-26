import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createHandler, validateConfig, type HandlerOptions, type RequestMetrics, type ResponseCache } from '@stackpose/core';
import { audience, claims, issuer, now, signer, type Signer } from './tokens.ts';

const jwks = 'https://auth.example.com/.well-known/jwks.json';

let key: Signer;
before(async () => {
  key = await signer('ES256', 'key-1');
});

function setup(routes: readonly Record<string, unknown>[], options: { tokens?: Record<string, unknown> | null; keys?: () => Response; more?: Partial<HandlerOptions> } = {}) {
  const tokens = options.tokens === null ? {} : { tokens: { issuer, audience, jwks, ...options.tokens } };
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes, ...tokens });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const calls: string[] = [];
  const keyCalls: string[] = [];
  const reports: RequestMetrics[] = [];
  const lines: Record<string, unknown>[] = [];
  const pending: Promise<unknown>[] = [];
  let wall = now;
  const handle = createHandler(result.config, {
    wallClock: () => wall,
    log: (line) => void lines.push(JSON.parse(line)),
    onMetrics: (report) => void reports.push(report),
    fetch: async (url) => {
      if (url === jwks) {
        keyCalls.push(url);
        return options.keys?.() ?? Response.json({ keys: [key.jwk] });
      }
      const { pathname } = new URL(url);
      calls.push(pathname);
      return Response.json({ path: pathname, name: 'Ada' });
    },
    ...options.more,
  });
  const request = async (path: string, headers: Record<string, string> = {}) => {
    const response = await handle(new Request(`https://bff.example.com${path}`, { headers }), { env: {}, waitUntil: (promise) => void pending.push(promise) });
    await Promise.all(pending.splice(0));
    return response;
  };
  return { request, calls, keyCalls, reports, lines, later: (ms: number) => (wall += ms) };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const me = { path: '/me', steps: { user: { upstream: 'api', path: '/users/${request.claims.sub}' } }, respond: { path: '$user.path', sub: '$request.claims.sub' } };
const refusal = { error: { code: 'invalid_token', message: "the request's token isn't valid" } };

test("with tokens, a route checks the app's token before any step, and its steps and respond read the claims", async () => {
  const { request, calls, keyCalls } = setup([me]);
  const answered = await request('/me', bearer(await key.sign(claims())));
  assert.equal(answered.status, 200);
  assert.deepEqual(await answered.json(), { path: '/users/user-1', sub: 'user-1' });
  assert.deepEqual(calls, ['/users/user-1']);
  assert.deepEqual(keyCalls, [jwks]);
});

test('a request without a token, or with a bad one, is answered 401, the same whatever the reason, and runs nothing', async () => {
  const { request, calls, reports, lines } = setup([me]);
  const tokens: [Record<string, string>, string][] = [
    [{}, 'missing'],
    [{ authorization: 'Basic dXNlcjpwdw==' }, 'malformed'],
    [{ authorization: 'Bearer' }, 'malformed'],
    [bearer('not.a.token'), 'malformed'],
    [bearer(await key.sign(claims({ exp: now / 1000 - 3600 }))), 'expired'],
    [bearer(await key.sign(claims({ aud: 'other' }))), 'wrong_audience'],
    [bearer(await (await signer('ES256', 'key-1')).sign(claims())), 'bad_signature'],
  ];
  for (const [headers, reason] of tokens) {
    const answered = await request('/me', headers);
    assert.equal(answered.status, 401, reason);
    assert.equal(answered.headers.get('www-authenticate'), 'Bearer');
    assert.equal(answered.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await answered.json(), refusal);
    assert.deepEqual(lines.at(-1), { msg: 'token refused', route: '/me', method: 'GET', reason });
    assert.equal(reports.at(-1)?.code, 'invalid_token');
  }
  assert.deepEqual(calls, []);
});

test('the scheme is read in any case, and the token may come in another header', async () => {
  const { request } = setup([me], { tokens: { header: 'x-token' } });
  const token = await key.sign(claims());
  assert.equal((await request('/me', { 'x-token': `bearer ${token}` })).status, 200);
  assert.equal((await request('/me', bearer(token))).status, 401);
});

test('token: none checks nothing, and token: optional runs without claims when there is no token but refuses a bad one', async () => {
  const open = { path: '/open', token: 'none', steps: { user: { upstream: 'api', path: '/open' } }, respond: '$user.name' };
  const feed = { path: '/feed', token: 'optional', steps: { user: { upstream: 'api', path: '/feed' } }, respond: { name: '$user.name', sub: '$request.claims.sub' } };
  const { request, keyCalls } = setup([open, feed]);
  assert.equal((await request('/open', bearer('junk'))).status, 200);
  assert.deepEqual(keyCalls, []);
  const anonymous = await request('/feed');
  assert.equal(anonymous.status, 200);
  assert.deepEqual(await anonymous.json(), { name: 'Ada' });
  const signedIn = await request('/feed', bearer(await key.sign(claims())));
  assert.deepEqual(await signedIn.json(), { name: 'Ada', sub: 'user-1' });
  assert.equal((await request('/feed', bearer('junk'))).status, 401);
});

test("without tokens, nothing is checked and the issuer's keys are never fetched", async () => {
  const plain = { path: '/me', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user.name' };
  const { request, keyCalls } = setup([plain], { tokens: null });
  assert.equal((await request('/me', bearer('junk'))).status, 200);
  assert.deepEqual(keyCalls, []);
});

test("when the issuer's keys can't be had, a route that checks a token answers 503 and says so in the log", async () => {
  const { request, calls, reports, lines } = setup([me], { keys: () => new Response('down', { status: 503 }) });
  const answered = await request('/me', bearer(await key.sign(claims())));
  assert.equal(answered.status, 503);
  assert.deepEqual(await answered.json(), { error: { code: 'token_keys_unavailable', message: "the request's token can't be checked right now" } });
  assert.deepEqual(calls, []);
  assert.equal(reports.at(-1)?.code, 'token_keys_unavailable');
  assert.deepEqual(lines.at(-1), { msg: 'token keys unavailable', route: '/me', method: 'GET' });
});

/** A cache in memory, keeping each body by key. */
function memoryCache(): ResponseCache & { readonly kept: Map<string, string> } {
  const kept = new Map<string, string>();
  return {
    kept,
    match: async (key) => (kept.has(key) ? new Response(kept.get(key), { headers: { 'x-stackpose-expires': String(Number.MAX_SAFE_INTEGER) } }) : undefined),
    put: async (key, response) => void kept.set(key, await response.text()),
  };
}

test("the token is checked before the cache, and a cached route that reads claims keeps each user's answer apart", async () => {
  const cache = memoryCache();
  const { request, calls } = setup([{ ...me, cache: { ttl: '1m' } }], { more: { cache } });
  const ada = bearer(await key.sign(claims()));
  const grace = bearer(await key.sign(claims({ sub: 'user-2' })));
  assert.equal((await request('/me', ada)).headers.get('x-stackpose-cache'), 'miss');
  assert.equal((await request('/me')).status, 401);
  assert.equal((await request('/me', ada)).headers.get('x-stackpose-cache'), 'hit');
  const other = await request('/me', grace);
  assert.equal(other.headers.get('x-stackpose-cache'), 'miss');
  assert.deepEqual(await other.json(), { path: '/users/user-2', sub: 'user-2' });
  assert.deepEqual(calls, ['/users/user-1', '/users/user-2']);
  assert.equal(cache.kept.size, 2);
});

test("a refresh of a stale answer runs with the request's claims", async () => {
  const cache: ResponseCache & { kept: Map<string, { body: string; headers: Headers }> } = {
    kept: new Map(),
    match: async (key) => {
      const entry = cache.kept.get(key);
      return entry === undefined ? undefined : new Response(entry.body, { headers: entry.headers });
    },
    put: async (key, response) => void cache.kept.set(key, { body: await response.text(), headers: response.headers }),
  };
  const { request, calls, later } = setup([{ ...me, cache: { ttl: '1m', stale: '1h' } }], { more: { cache } });
  const ada = bearer(await key.sign(claims()));
  await request('/me', ada);
  later(60_000);
  assert.equal((await request('/me', ada)).headers.get('x-stackpose-cache'), 'stale');
  assert.deepEqual(calls, ['/users/user-1', '/users/user-1']);
});

test('a token, its claims and the issuer\'s keys never appear in an answer, a log line or a metrics report', async () => {
  const { request, reports, lines } = setup([me]);
  const secretSub = 'sub-7f3a-secret';
  const tokens = [
    await key.sign(claims({ sub: secretSub, exp: now / 1000 - 3600 })),
    await key.sign(claims({ sub: secretSub, iss: 'https://evil.example.com/' })),
    `${(await key.sign(claims({ sub: secretSub }))).slice(0, -4)}AAAA`,
  ];
  const seen: string[] = [];
  for (const token of tokens) {
    const answered = await request('/me', bearer(token));
    seen.push(await answered.text(), JSON.stringify([...answered.headers]));
  }
  const everything = [...seen, JSON.stringify(lines), JSON.stringify(reports)].join('\n');
  for (const token of tokens) assert.equal(everything.includes(token), false);
  for (const part of tokens.flatMap((token) => token.split('.'))) assert.equal(everything.includes(part), false);
  assert.equal(everything.includes(secretSub), false);
  assert.equal(everything.includes(String(key.jwk.x)), false);
});
