import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type RequestMetrics, type ResponseCache } from '@stackpose/core';

/** A cache that keeps responses in memory, as their body and headers, handing out a new response for each match. */
function memoryCache(): ResponseCache & { readonly kept: Map<string, { readonly body: string; readonly headers: Headers }> } {
  const kept = new Map<string, { readonly body: string; readonly headers: Headers }>();
  return {
    kept,
    async match(key) {
      const entry = kept.get(key);
      return entry === undefined ? undefined : new Response(entry.body, { headers: entry.headers });
    },
    async put(key, response) {
      kept.set(key, { body: await response.text(), headers: response.headers });
    },
  };
}

type Answer = (path: string) => Response;

function setup(route: Record<string, unknown> = {}, answer: Answer = () => Response.json({ name: 'Ada' }), top: Record<string, unknown> = {}) {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    // A change set to undefined removes the key.
    routes: [Object.fromEntries(Object.entries({ path: '/users/:id', steps: { user: { upstream: 'api', path: '/users/${request.params.id}' } }, respond: { name: '$user.name' }, cache: { ttl: '60s' }, ...route }).filter(([, value]) => value !== undefined))],
    ...top,
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const cache = memoryCache();
  const calls: string[] = [];
  const reports: RequestMetrics[] = [];
  const pending: Promise<unknown>[] = [];
  let now = Date.UTC(2026, 11, 23);
  const handle = createHandler(result.config, {
    log: null,
    cache,
    wallClock: () => now,
    onMetrics: (report) => void reports.push(report),
    fetch: async (url) => {
      const { pathname } = new URL(url);
      calls.push(pathname);
      return answer(pathname);
    },
  });
  const request = async (path = '/users/1', headers: Record<string, string> = {}, method = 'GET') => {
    const response = await handle(new Request(`https://bff.example.com${path}`, { headers, method }), { env: {}, waitUntil: (promise) => void pending.push(promise) });
    await Promise.all(pending.splice(0));
    return response;
  };
  return { request, cache, calls, reports, later: (ms: number) => (now += ms) };
}

test('a miss runs the steps and keeps the answer through waitUntil; a hit runs none', async () => {
  const { request, cache, calls } = setup();
  const first = await request();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-stackpose-cache'), 'miss');
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await first.json(), { name: 'Ada' });
  assert.equal(cache.kept.size, 1);

  const second = await request();
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('x-stackpose-cache'), 'hit');
  assert.equal(second.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(second.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await second.json(), { name: 'Ada' });
  assert.deepEqual(calls, ['/users/1']);

  assert.equal((await request('/users/2')).headers.get('x-stackpose-cache'), 'miss');
  assert.deepEqual(calls, ['/users/1', '/users/2']);
});

test('a kept answer carries its ttl for the platform, and is missed once it expires', async () => {
  const { request, cache, calls, later } = setup();
  await request();
  const [kept] = [...cache.kept.values()];
  assert.equal(kept?.headers.get('cache-control'), 'max-age=60');
  later(59_999);
  assert.equal((await request()).headers.get('x-stackpose-cache'), 'hit');
  later(1);
  assert.equal((await request()).headers.get('x-stackpose-cache'), 'miss');
  assert.equal(calls.length, 2);
});

test('errors and partial answers are never kept', async () => {
  const failing = setup({}, () => new Response('down', { status: 503 }));
  assert.equal((await failing.request()).status, 502);
  assert.equal(failing.cache.kept.size, 0);

  const partial = setup(
    { steps: { user: { upstream: 'api', path: '/users/${request.params.id}' }, posts: { upstream: 'api', path: '/posts', onError: 'partial' } }, respond: { name: '$user.name', posts: '$posts' } },
    (path) => (path === '/posts' ? new Response('down', { status: 503 }) : Response.json({ name: 'Ada' })),
  );
  const answered = await partial.request();
  assert.equal(answered.headers.get('x-stackpose-partial'), 'true');
  assert.equal(answered.headers.get('x-stackpose-cache'), 'miss');
  assert.equal(partial.cache.kept.size, 0);
});

test("the app's cache-control can't skip the cache", async () => {
  const { request, calls } = setup();
  await request();
  const forced = await request('/users/1', { 'cache-control': 'no-cache', pragma: 'no-cache' });
  assert.equal(forced.headers.get('x-stackpose-cache'), 'hit');
  assert.equal(calls.length, 1);
});

test('a HEAD request reads what a GET kept', async () => {
  const { request, calls } = setup();
  await request();
  const head = await request('/users/1', {}, 'HEAD');
  assert.equal(head.headers.get('x-stackpose-cache'), 'hit');
  assert.equal(await head.text(), '');
  assert.equal(calls.length, 1);
});

test('vary headers split what is kept', async () => {
  const { request, calls } = setup({ cache: { ttl: '60s', vary: ['accept-language'] } });
  await request('/users/1', { 'accept-language': 'en' });
  assert.equal((await request('/users/1', { 'accept-language': 'en' })).headers.get('x-stackpose-cache'), 'hit');
  assert.equal((await request('/users/1', { 'accept-language': 'fr' })).headers.get('x-stackpose-cache'), 'miss');
  assert.equal(calls.length, 2);
});

test('a versioned route keeps each range apart, and still varies on its header', async () => {
  const { request, calls } = setup({
    path: '/home',
    steps: undefined,
    respond: undefined,
    versions: [
      { range: '>=2', steps: { me: { upstream: 'api', path: '/v2/me' } }, respond: '$me.name' },
      { range: '<2', steps: { me: { upstream: 'api', path: '/v1/me' } }, respond: '$me.name' },
    ],
  });
  await request('/home', { 'x-app-version': '2.1' });
  const sameRange = await request('/home', { 'x-app-version': '2.5.3' });
  assert.equal(sameRange.headers.get('x-stackpose-cache'), 'hit');
  assert.equal(sameRange.headers.get('vary'), 'x-app-version');
  assert.equal((await request('/home', { 'x-app-version': '1.9' })).headers.get('x-stackpose-cache'), 'miss');
  assert.deepEqual(calls, ['/v2/me', '/v1/me']);
});

test('a hit says so in Server-Timing and metrics; routes without cache say nothing', async () => {
  const { request, reports } = setup();
  await request();
  const hit = await request();
  assert.match(hit.headers.get('server-timing') ?? '', /^cache;desc=hit, total;dur=\d+$/);
  assert.deepEqual(reports.map((report) => [report.cache, report.steps.length]), [['miss', 1], ['hit', 0]]);

  const plain = setup({ cache: undefined });
  const response = await plain.request();
  assert.equal(response.headers.get('x-stackpose-cache'), null);
  assert.equal('cache' in (plain.reports[0] ?? {}), false);
});

test('a cache that fails is treated as a miss, and never changes the answer', async () => {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/me', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me.name', cache: { ttl: '1m' } }] });
  assert.ok(result.ok);
  const broken: ResponseCache = {
    match: async () => {
      throw new Error('cache down');
    },
    put: async () => {
      throw new Error('cache down');
    },
  };
  const handle = createHandler(result.config, { log: null, cache: broken, fetch: async () => Response.json({ name: 'Ada' }) });
  const pending: Promise<unknown>[] = [];
  const response = await handle(new Request('https://bff.example.com/me'), { env: {}, waitUntil: (promise) => void pending.push(promise) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-stackpose-cache'), 'miss');
  await Promise.all(pending);
});

test('without a cache, a route with cache runs every time', async () => {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/me', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me.name', cache: { ttl: '1m' } }] });
  assert.ok(result.ok);
  let calls = 0;
  const handle = createHandler(result.config, { log: null, fetch: async () => (calls++, Response.json({ name: 'Ada' })) });
  await handle(new Request('https://bff.example.com/me'), { env: {} });
  const second = await handle(new Request('https://bff.example.com/me'), { env: {} });
  assert.equal(second.headers.get('x-stackpose-cache'), null);
  assert.equal(calls, 2);
});

test("keeping an answer never delays it, and is handed to waitUntil so it can finish", async () => {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/me', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me.name', cache: { ttl: '1m' } }] });
  assert.ok(result.ok);
  let finish = () => {};
  let stored = false;
  const slow: ResponseCache = {
    match: async () => undefined,
    put: () =>
      new Promise<void>((resolve) => {
        finish = () => {
          stored = true;
          resolve();
        };
      }),
  };
  const handed: Promise<unknown>[] = [];
  const handle = createHandler(result.config, { log: null, cache: slow, fetch: async () => Response.json({ name: 'Ada' }) });
  const response = await handle(new Request('https://bff.example.com/me'), { env: {}, waitUntil: (promise) => void handed.push(promise) });
  assert.equal(response.status, 200);
  assert.equal(stored, false);
  assert.equal(handed.length, 1);
  finish();
  await handed[0];
  assert.equal(stored, true);
});

test("a query parameter the route never reads neither splits the cache nor skips it, so ?_=<nonce> can't force a miss", async () => {
  const { request, cache, calls } = setup();
  assert.equal((await request('/users/1?_=1')).headers.get('x-stackpose-cache'), 'miss');
  for (const nonce of ['2', '3', 'abc']) {
    const again = await request(`/users/1?_=${nonce}&other=x`);
    assert.equal(again.headers.get('x-stackpose-cache'), 'hit', nonce);
    assert.deepEqual(await again.json(), { name: 'Ada' });
  }
  assert.deepEqual(calls, ['/users/1']);
  assert.equal(cache.kept.size, 1);
});

test('a path written another way reads the same answer, as it names the same route parameters', async () => {
  const { request, calls } = setup();
  await request('/users/1');
  for (const path of ['/users/%31', '/users/1/']) assert.equal((await request(path)).headers.get('x-stackpose-cache'), 'hit', path);
  assert.equal((await request('/users/2')).headers.get('x-stackpose-cache'), 'miss');
  assert.deepEqual(calls, ['/users/1', '/users/2']);
});

test('a query parameter a step reads still splits the cache', async () => {
  const { request, calls } = setup({ steps: { user: { upstream: 'api', path: '/users/${request.params.id}', query: { lang: '${request.query.lang}' } } } });
  assert.equal((await request('/users/1?lang=en')).headers.get('x-stackpose-cache'), 'miss');
  assert.equal((await request('/users/1?_=9&lang=en')).headers.get('x-stackpose-cache'), 'hit');
  assert.equal((await request('/users/1?lang=fr')).headers.get('x-stackpose-cache'), 'miss');
  assert.equal((await request('/users/1')).headers.get('x-stackpose-cache'), 'miss');
  assert.equal(calls.length, 3);
});

test('a query parameter respond reads still splits the cache', async () => {
  const { request } = setup({ respond: { name: '$user.name', page: '$request.query.page' } });
  assert.deepEqual(await (await request('/users/1?page=1')).json(), { name: 'Ada', page: '1' });
  const second = await request('/users/1?page=2');
  assert.equal(second.headers.get('x-stackpose-cache'), 'miss');
  assert.deepEqual(await second.json(), { name: 'Ada', page: '2' });
  assert.equal((await request('/users/1?page=1&_=1')).headers.get('x-stackpose-cache'), 'hit');
});

test("a query parameter only one version reads splits the route's cache", async () => {
  const { request, calls } = setup({
    path: '/home',
    steps: undefined,
    respond: undefined,
    versions: [
      { range: '>=2', steps: { me: { upstream: 'api', path: '/v2/me', query: { lang: '${request.query.lang}' } } }, respond: '$me.name' },
      { range: '<2', steps: { me: { upstream: 'api', path: '/v1/me' } }, respond: '$me.name' },
    ],
  });
  await request('/home?lang=en', { 'x-app-version': '2.0' });
  assert.equal((await request('/home?lang=fr', { 'x-app-version': '2.0' })).headers.get('x-stackpose-cache'), 'miss');
  assert.equal((await request('/home?lang=en&_=1', { 'x-app-version': '2.0' })).headers.get('x-stackpose-cache'), 'hit');
  assert.deepEqual(calls, ['/v2/me', '/v2/me']);
});

test('with stale, an answer past its ttl is still served, marked stale, until ttl + stale has passed', async () => {
  const { request, cache, calls, reports, later } = setup({ cache: { ttl: '60s', stale: '1h' } });
  await request();
  const [kept] = [...cache.kept.values()];
  assert.equal(kept?.headers.get('cache-control'), 'max-age=3660');
  later(60_000);
  const stale = await request();
  assert.equal(stale.status, 200);
  assert.equal(stale.headers.get('x-stackpose-cache'), 'stale');
  assert.equal(stale.headers.get('cache-control'), 'no-store');
  assert.equal(stale.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.match(stale.headers.get('server-timing') ?? '', /^cache;desc=stale, total;dur=\d+$/);
  assert.deepEqual(await stale.json(), { name: 'Ada' });
  assert.equal(reports.at(-1)?.cache, 'stale');
  assert.deepEqual(reports.at(-1)?.steps, []);
  assert.equal(calls.length, 1);
});

test('an answer past ttl + stale is missed', async () => {
  const { request, later } = setup({ cache: { ttl: '60s', stale: '1h' } });
  await request();
  later(3_660_000);
  assert.equal((await request()).headers.get('x-stackpose-cache'), 'miss');
});

test('an answer kept without a stale time, as by 1.3, is never served stale', async () => {
  const { request, cache, later } = setup({ cache: { ttl: '60s', stale: '1h' } });
  await request();
  for (const [key, { body, headers }] of cache.kept) {
    const old = new Headers(headers);
    old.delete('x-stackpose-stale-until');
    old.set('cache-control', 'max-age=60');
    cache.kept.set(key, { body, headers: old });
  }
  later(60_000);
  assert.equal((await request()).headers.get('x-stackpose-cache'), 'miss');
});
