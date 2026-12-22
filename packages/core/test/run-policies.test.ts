import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runRoute, runSteps } from '@stackpose/core';
import { fakeUpstream, routeConfig, settle } from './fake-upstream.ts';

const input = { request: { params: {}, query: {}, headers: {} }, env: {} };

test("omit leaves the step without a value, respond leaves out what reads it, and the other steps carry on", async () => {
  const config = routeConfig(
    {
      user: { upstream: 'api', path: '/me' },
      recs: { upstream: 'api', path: '/recs', onError: 'omit' },
      feed: { upstream: 'api', path: '/feed' },
    },
    { name: '$user.name', recommendations: '$recs.items', feed: '$feed' },
  );
  const upstream = fakeUpstream();
  const running = runRoute(config, config.routes[0]!, input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/recs').answer(503);
  await settle();
  assert.equal(upstream.call('/feed').aborted, false);
  upstream.call('/me').answer(200, { name: 'Ada' });
  upstream.call('/feed').answer(200, [1]);
  assert.deepEqual(await running, { ok: true, value: { name: 'Ada', feed: [1] }, partial: [] });
});

test('default gives the step its default, even null', async () => {
  const config = routeConfig(
    {
      albums: { upstream: 'api', path: '/albums', onError: 'default', default: { items: [] } },
      tags: { upstream: 'api', path: '/tags', onError: 'default', default: null },
    },
    { albums: '$albums.items', tags: ['$tags'] },
  );
  const upstream = fakeUpstream();
  const running = runRoute(config, config.routes[0]!, input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/albums').fail(new TypeError('fetch failed'));
  upstream.call('/tags').answer(500);
  assert.deepEqual(await running, { ok: true, value: { albums: [], tags: [null] }, partial: [] });
});

test('partial gives the step null, which respond leaves out of a map, and reports the step, its code and its status', async () => {
  const config = routeConfig(
    {
      user: { upstream: 'api', path: '/me' },
      orders: { upstream: 'api', path: '/orders', onError: 'partial' },
      offers: { upstream: 'api', path: '/offers', onError: 'partial' },
      tips: { upstream: 'api', path: '/tips', onError: 'partial' },
    },
    { name: '$user.name', orders: '$orders', offers: '$offers', tips: '$tips', both: ['$orders', '$tips'] },
  );
  const upstream = fakeUpstream();
  const running = runRoute(config, config.routes[0]!, input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/orders').answer(502);
  upstream.call('/offers').fail(new TypeError('fetch failed'));
  upstream.call('/tips').answer(200, ['drink water']);
  upstream.call('/me').answer(200, { name: 'Ada' });
  assert.deepEqual(await running, {
    ok: true,
    value: { name: 'Ada', tips: ['drink water'], both: [null, ['drink water']] },
    partial: [
      { step: 'orders', code: 'upstream_status', status: 502 },
      { step: 'offers', code: 'upstream_unreachable' },
    ],
  });
});

test("a partial step's result is null, where an omitted step's has no value", async () => {
  const config = routeConfig({
    orders: { upstream: 'api', path: '/orders', onError: 'partial' },
    offers: { upstream: 'api', path: '/offers', onError: 'omit' },
  });
  const upstream = fakeUpstream();
  const running = runSteps(config, config.routes[0]!, input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/orders').answer(500);
  upstream.call('/offers').answer(500);
  assert.deepEqual(await running, {
    ok: true,
    results: { orders: null, offers: undefined },
    partial: [{ step: 'orders', code: 'upstream_status', status: 500 }],
  });
});
