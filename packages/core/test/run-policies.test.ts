import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runRoute, runSteps } from '@stackpose/core';
import { fakeUpstream, outcome, paths, routeConfig, settle } from './fake-upstream.ts';
import { routeOf } from './fixtures.ts';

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
  const running = runRoute(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/recs').answer(503);
  await settle();
  assert.equal(upstream.call('/feed').aborted, false);
  upstream.call('/me').answer(200, { name: 'Ada' });
  upstream.call('/feed').answer(200, [1]);
  assert.deepEqual(outcome(await running), { ok: true, value: { name: 'Ada', feed: [1] }, partial: [] });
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
  const running = runRoute(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/albums').fail(new TypeError('fetch failed'));
  upstream.call('/tags').answer(500);
  assert.deepEqual(outcome(await running), { ok: true, value: { albums: [], tags: [null] }, partial: [] });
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
  const running = runRoute(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/orders').answer(502);
  upstream.call('/offers').fail(new TypeError('fetch failed'));
  upstream.call('/tips').answer(200, ['drink water']);
  upstream.call('/me').answer(200, { name: 'Ada' });
  assert.deepEqual(outcome(await running), {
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
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/orders').answer(500);
  upstream.call('/offers').answer(500);
  assert.deepEqual(outcome(await running), {
    ok: true,
    results: { orders: null, offers: undefined },
    partial: [{ step: 'orders', code: 'upstream_status', status: 500 }],
  });
});

test("a step reading an omitted or partial step doesn't run, and fails with that step's error and name", async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me', onError: 'omit' },
    recs: { upstream: 'api', path: '/recs/${user.id}' },
  });
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/me').answer(503);
  assert.deepEqual(outcome(await running), {
    ok: false,
    failure: { step: 'user', error: { code: 'upstream_status', message: 'the upstream answered 503', status: 503 } },
  });
  assert.deepEqual(paths(upstream.calls), ['/me']);
});

test("each step reading a failed step takes its own policy, all the way down", async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me', onError: 'partial' },
    team: { upstream: 'api', path: '/teams/${user.team}', onError: 'omit' },
    mates: { upstream: 'api', path: '/teams/${team.id}/mates', onError: 'partial' },
    prefs: { upstream: 'api', path: '/prefs', query: { user: '${user.id}' }, onError: 'default', default: { theme: 'light' } },
  });
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/me').fail(new TypeError('fetch failed'));
  assert.deepEqual(outcome(await running), {
    ok: true,
    results: { user: null, team: undefined, mates: null, prefs: { theme: 'light' } },
    partial: [
      { step: 'user', code: 'upstream_unreachable' },
      { step: 'mates', code: 'upstream_unreachable' },
    ],
  });
  assert.deepEqual(paths(upstream.calls), ['/me']);
});

test('a step reading a defaulted step runs, with the default', async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me', onError: 'default', default: { id: 'guest' } },
    recs: { upstream: 'api', path: '/recs/${user.id}' },
  });
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/me').answer(500);
  await settle();
  upstream.call('/recs/guest').answer(200, ['r1']);
  assert.deepEqual(outcome(await running), { ok: true, results: { user: { id: 'guest' }, recs: ['r1'] }, partial: [] });
});
