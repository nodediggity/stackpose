import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tokenCache, validateConfig, type OAuth2, type Values } from '@stackpose/core';
import { fakeClock, fakeUpstream, settle } from './fake-upstream.ts';

function auth(clientId = 'CLIENT_ID'): OAuth2 {
  const result = validateConfig({
    version: 1,
    upstreams: {
      api: {
        baseUrl: 'https://api.example.com',
        auth: { type: 'oauth2-client-credentials', tokenUrl: 'https://auth.example.com/token', clientId: { secret: clientId }, clientSecret: { secret: 'CLIENT_SECRET' } },
      },
    },
    routes: [{ path: '/x', steps: { a: { upstream: 'api', path: '/a' } }, respond: null }],
  });
  assert.ok(result.ok);
  return result.config.upstreams.api?.auth as OAuth2;
}

const values: Values = { env: { CLIENT_ID: 'one', OTHER_ID: 'two', CLIENT_SECRET: 's' } };

function setup() {
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const cache = tokenCache({ fetch: upstream.fetch, clock });
  const get = (name = 'api', oauth2 = auth(), signal = new AbortController().signal, env = values) =>
    cache.get(name, oauth2, env, { timeout: 5_000, signal });
  const answer = async (index: number, body: unknown, status = 200) => {
    await settle();
    const call = upstream.calls[index];
    assert.ok(call, `expected token request ${index}`);
    call.answer(status, body);
  };
  return { upstream, clock, cache, get, answer };
}

const token = (result: Awaited<ReturnType<ReturnType<typeof setup>['get']>>) => (result.ok ? result.value.token : result.error.message);

test('a token is reused until 60 seconds before it expires, then renewed', async () => {
  const { upstream, clock, get, answer } = setup();
  const first = get();
  await answer(0, { access_token: 'tok-1', expires_in: 3600 });
  assert.equal(token(await first), 'tok-1');
  await clock.advance(3_539_999);
  assert.equal(token(await get()), 'tok-1');
  assert.equal(upstream.calls.length, 1);
  await clock.advance(1);
  const renewed = get();
  await answer(1, { access_token: 'tok-2', expires_in: 3600 });
  assert.equal(token(await renewed), 'tok-2');
});

test('a short-lived token is renewed at half its life', async () => {
  const { upstream, clock, get, answer } = setup();
  const first = get();
  await answer(0, { access_token: 'tok-1', expires_in: 100 });
  await first;
  await clock.advance(49_999);
  assert.equal(token(await get()), 'tok-1');
  await clock.advance(1);
  void get();
  await settle();
  assert.equal(upstream.calls.length, 2);
});

test('a token with no expires_in is kept for 5 minutes', async () => {
  const { upstream, clock, get, answer } = setup();
  const first = get();
  await answer(0, { access_token: 'tok-1' });
  await first;
  await clock.advance(299_999);
  assert.equal(token(await get()), 'tok-1');
  await clock.advance(1);
  void get();
  await settle();
  assert.equal(upstream.calls.length, 2);
});

test('requests that need a token while one is fetched share that fetch', async () => {
  const { upstream, get, answer } = setup();
  const all = [get(), get(), get()];
  await answer(0, { access_token: 'tok-1', expires_in: 3600 });
  assert.deepEqual((await Promise.all(all)).map(token), ['tok-1', 'tok-1', 'tok-1']);
  assert.equal(upstream.calls.length, 1);
});

test('a failed fetch is never kept: the next request asks again', async () => {
  const { upstream, get, answer } = setup();
  const failing = [get(), get()];
  await answer(0, { error: 'temporarily_unavailable' }, 503);
  assert.deepEqual((await Promise.all(failing)).map(token), ['the token endpoint answered 503', 'the token endpoint answered 503']);
  const next = get();
  await answer(1, { access_token: 'tok-2' });
  assert.equal(token(await next), 'tok-2');
  assert.equal(upstream.calls.length, 2);
});

test("a request that stops waiting doesn't stop the fetch for the others", async () => {
  const { upstream, get, answer } = setup();
  const leaving = new AbortController();
  const left = get('api', auth(), leaving.signal);
  const staying = get();
  await settle();
  leaving.abort();
  assert.deepEqual(await left, { ok: false, error: { code: 'upstream_auth_failed', message: 'the token request timed out' } });
  assert.equal(upstream.calls[0]?.aborted, false);
  await answer(0, { access_token: 'tok-1' });
  assert.equal(token(await staying), 'tok-1');
});

test('the fetch has its own time limit, from the first request that asked', async () => {
  const { upstream, clock, get } = setup();
  const waiting = get();
  await clock.advance(5_000);
  assert.equal(upstream.calls[0]?.aborted, true);
  assert.equal(token(await waiting), 'the token request timed out');
});

test('each upstream and each client ID has its own token', async () => {
  const { upstream, get, answer } = setup();
  const api = get();
  await answer(0, { access_token: 'api-token' });
  const other = get('orders');
  await answer(1, { access_token: 'orders-token' });
  const rotated = get('api', auth('OTHER_ID'));
  await answer(2, { access_token: 'rotated-token' });
  assert.deepEqual([token(await api), token(await other), token(await rotated)], ['api-token', 'orders-token', 'rotated-token']);
  assert.equal(token(await get()), 'api-token');
  assert.equal(upstream.calls.length, 3);
});

test('drop forgets a token the upstream refused, but not a newer one', async () => {
  const { upstream, cache, get, answer } = setup();
  const first = get();
  await answer(0, { access_token: 'tok-1' });
  await first;
  cache.drop('api', 'tok-1');
  const renewed = get();
  await answer(1, { access_token: 'tok-2' });
  assert.equal(token(await renewed), 'tok-2');
  cache.drop('api', 'tok-1');
  assert.equal(token(await get()), 'tok-2');
  assert.equal(upstream.calls.length, 2);
});

test('a missing client ID fails without a fetch', async () => {
  const { upstream, get } = setup();
  const result = await get('api', auth(), new AbortController().signal, { env: { CLIENT_SECRET: 's' } });
  assert.deepEqual(result, { ok: false, error: { code: 'missing_value', message: "the secret CLIENT_ID isn't set" } });
  assert.equal(upstream.calls.length, 0);
});

test("drop forgets only that upstream's token", async () => {
  const { upstream, cache, get, answer } = setup();
  const api = get();
  await answer(0, { access_token: 'shared' });
  const orders = get('orders');
  await answer(1, { access_token: 'shared' });
  await Promise.all([api, orders]);
  cache.drop('orders', 'shared');
  assert.equal(token(await get()), 'shared');
  assert.equal(upstream.calls.length, 2);
});
