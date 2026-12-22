import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig } from '@stackpose/core';
import { fakeUpstream, settle } from './fake-upstream.ts';
import { minimal, problemsOf } from './fixtures.ts';

function handler(respond: unknown) {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [{ path: '/home', steps: { user: { upstream: 'api', path: '/me' }, orders: { upstream: 'api', path: '/orders', onError: 'partial' }, recs: { upstream: 'api', path: '/recs', onError: 'partial' } }, respond }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  return { upstream, handle: createHandler(result.config, { fetch: upstream.fetch }) };
}

const home = new Request('https://bff.example.com/home');

test('a partial response says so in a header, and lists the failed steps in _errors', async () => {
  const { upstream, handle } = handler({ name: '$user.name', orders: '$orders', recs: '$recs' });
  const responding = handle(home, { env: {} });
  await settle();
  upstream.call('/me').answer(200, { name: 'Ada' });
  upstream.call('/orders').answer(503);
  upstream.call('/recs').fail(new TypeError('fetch failed'));
  const response = await responding;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-stackpose-partial'), 'true');
  assert.deepEqual(await response.json(), {
    name: 'Ada',
    _errors: [
      { step: 'orders', code: 'upstream_status', status: 503 },
      { step: 'recs', code: 'upstream_unreachable' },
    ],
  });
});

test('a response with no failed steps has neither the header nor _errors', async () => {
  const { upstream, handle } = handler({ name: '$user.name', orders: '$orders' });
  const responding = handle(home, { env: {} });
  await settle();
  upstream.call('/me').answer(200, { name: 'Ada' });
  upstream.call('/orders').answer(200, [1]);
  upstream.call('/recs').answer(200, []);
  const response = await responding;
  assert.equal(response.headers.get('x-stackpose-partial'), null);
  assert.deepEqual(await response.json(), { name: 'Ada', orders: [1] });
});

test("a partial response that isn't a map gets the header only", async () => {
  const { upstream, handle } = handler(['$user.name', '$orders']);
  const responding = handle(home, { env: {} });
  await settle();
  upstream.call('/me').answer(200, { name: 'Ada' });
  upstream.call('/orders').answer(503);
  upstream.call('/recs').answer(200, []);
  const response = await responding;
  assert.equal(response.headers.get('x-stackpose-partial'), 'true');
  assert.deepEqual(await response.json(), ['Ada', null]);
});

test('respond cannot write its own _errors at the top', () => {
  const route = (respond: unknown) => ({ ...minimal(), routes: [{ path: '/home', steps: { user: { upstream: 'api', path: '/me' } }, respond }] });
  assert.deepEqual(problemsOf(route({ name: '$user.name', _errors: [] })), [
    { path: ['routes', 0, 'respond', '_errors'], message: 'is kept for stackpose', hint: 'a partial response lists its failed steps in _errors' },
  ]);
  assert.equal(validateConfig(route({ user: { _errors: '$user.errors' } })).ok, true);
});
