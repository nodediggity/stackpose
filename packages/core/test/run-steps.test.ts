import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSteps } from '@stackpose/core';
import { fakeUpstream, outcome, paths, routeConfig, settle } from './fake-upstream.ts';
import { routeOf } from './fixtures.ts';

const input = { request: { params: {}, query: {}, headers: {} }, env: {} };

test('steps that read nothing start together, and each result is kept by name', async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me' },
    feed: { upstream: 'api', path: '/feed' },
    recs: { upstream: 'api', path: '/recs/${user.id}' },
  });
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  assert.deepEqual(paths(upstream.calls), ['/me', '/feed']);

  upstream.call('/me').answer(200, { id: 'u1' });
  await settle();
  assert.deepEqual(paths(upstream.calls), ['/me', '/feed', '/recs/u1']);
  upstream.call('/recs/u1').answer(200, ['r1']);
  upstream.call('/feed').answer(200, { items: [1] });

  assert.deepEqual(outcome(await running), { ok: true, results: { user: { id: 'u1' }, feed: { items: [1] }, recs: ['r1'] }, partial: [] });
});

test('a step starts only when every step it reads has finished, and no later', async () => {
  const config = routeConfig({
    a: { upstream: 'api', path: '/a' },
    b: { upstream: 'api', path: '/b' },
    slow: { upstream: 'api', path: '/slow' },
    both: { upstream: 'api', path: '/both', query: { a: '${a.id}', b: '${b.id}' } },
  });
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/a').answer(200, { id: 1 });
  await settle();
  assert.deepEqual(paths(upstream.calls), ['/a', '/b', '/slow']);

  upstream.call('/b').answer(200, { id: 2 });
  await settle();
  assert.equal(upstream.call('/both').url, 'https://api.example.com/both?a=1&b=2');

  upstream.call('/both').answer(204);
  upstream.call('/slow').answer(200, 'done');
  assert.deepEqual(outcome(await running), { ok: true, results: { a: { id: 1 }, b: { id: 2 }, slow: 'done', both: undefined }, partial: [] });
});

test('a step is sent with its method, headers and body, and the request and env are read', async () => {
  const config = routeConfig(
    { like: { upstream: 'api', method: 'POST', path: '/likes/${request.params.id}', headers: { 'x-key': '${env.KEY}' }, body: { by: '${request.body.by}' } } },
    null,
    '/posts/:id/like',
  );
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), { request: { params: { id: '7' }, query: {}, headers: {}, body: { by: 'ada' } }, env: { KEY: 'k1' } }, { fetch: upstream.fetch });
  await settle();
  const call = upstream.call('/likes/7');
  assert.equal(call.init.method, 'POST');
  assert.deepEqual(call.init.headers, { accept: 'application/json', 'x-key': 'k1', 'content-type': 'application/json' });
  assert.equal(call.init.body, '{"by":"ada"}');
  assert.ok(call.init.signal instanceof AbortSignal);
  call.answer(201, { liked: true });
  assert.deepEqual(outcome(await running), { ok: true, results: { like: { liked: true } }, partial: [] });
});

const threeSteps = () =>
  routeConfig({
    user: { upstream: 'api', path: '/me' },
    feed: { upstream: 'api', path: '/feed' },
    recs: { upstream: 'api', path: '/recs/${user.id}' },
  });

test('a failure aborts the steps in flight and never starts the rest, naming the step', async () => {
  const config = threeSteps();
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/me').answer(500, { error: 'boom' });

  assert.deepEqual(outcome(await running), { ok: false, failure: { step: 'user', error: { code: 'upstream_status', message: 'the upstream answered 500', status: 500 } } });
  assert.equal(upstream.call('/feed').aborted, true);
  await settle();
  assert.deepEqual(paths(upstream.calls), ['/me', '/feed']);
});

test("an upstream that can't be reached fails its step", async () => {
  const config = threeSteps();
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/feed').fail(new TypeError('fetch failed'));
  assert.deepEqual(outcome(await running), { ok: false, failure: { step: 'feed', error: { code: 'upstream_unreachable', message: "the upstream couldn't be reached" } } });
  assert.equal(upstream.call('/me').aborted, true);
});

test('a step whose reads finish after a failure never starts', async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me' },
    feed: { upstream: 'api', path: '/feed' },
    more: { upstream: 'api', path: '/more/${feed.next}' },
  });
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/feed').answer(200, { next: 2 });
  upstream.call('/me').fail(new TypeError('fetch failed'));
  assert.equal((await running).ok, false);
  await settle();
  assert.deepEqual(paths(upstream.calls), ['/me', '/feed']);
});

test('a failure in a step that others read names that step, and a step that reads a missing value names itself', async () => {
  const config = threeSteps();
  const failing = fakeUpstream();
  const first = runSteps(config, routeOf(config), input, { fetch: failing.fetch });
  await settle();
  failing.call('/me').answer(404);
  const failed = await first;
  assert.equal(failed.ok ? '' : failed.failure.step, 'user');

  const missing = fakeUpstream();
  const second = runSteps(config, routeOf(config), input, { fetch: missing.fetch });
  await settle();
  missing.call('/me').answer(200, { name: 'no id' });
  assert.deepEqual(outcome(await second), { ok: false, failure: { step: 'recs', error: { code: 'missing_value', message: 'path: no value for ${user.id}' } } });
  assert.equal(missing.call('/feed').aborted, true);
});
