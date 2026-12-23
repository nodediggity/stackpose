import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSteps } from '@stackpose/core';
import { fakeClock, fakeUpstream, routeConfig, settle } from './fake-upstream.ts';
import { routeOf } from './fixtures.ts';

const input = { request: { params: {}, query: {}, headers: {} }, env: {} };

test("each step that ran is reported with its start, duration, attempts and outcome, in the route's order", async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me' },
    feed: { upstream: 'api', path: '/feed', onError: 'omit', retry: { attempts: 1 } },
    recs: { upstream: 'api', path: '/recs/${user.id}' },
    more: { upstream: 'api', path: '/more/${feed.id}', onError: 'omit' },
  });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, random: () => 0.5 });
  await settle();

  await clock.advance(10);
  upstream.call('/feed').answer(503);
  await clock.advance(20);
  upstream.call('/me').answer(200, { id: 'u1' });
  await clock.advance(15);
  upstream.call('/recs/u1').answer(200, ['r1']);
  await clock.advance(25);
  upstream.calls.filter((each) => new URL(each.url).pathname === '/feed')[1]!.answer(503);

  const run = await running;
  assert.deepEqual(run.steps, [
    { step: 'user', startMs: 0, durationMs: 30, attempts: 1, outcome: 'ok' },
    { step: 'feed', startMs: 0, durationMs: 70, attempts: 2, outcome: 'failed', code: 'upstream_status', status: 503 },
    { step: 'recs', startMs: 30, durationMs: 15, attempts: 1, outcome: 'ok' },
  ]);
});

test('a step with a missing value is reported as failed, with no attempts, and starts count from the route', async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me' },
    recs: { upstream: 'api', path: '/recs/${user.id}', onError: 'partial' },
  });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  await clock.advance(100);
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock });
  await clock.advance(5);
  upstream.call('/me').answer(200, {});

  assert.deepEqual((await running).steps, [
    { step: 'user', startMs: 0, durationMs: 5, attempts: 1, outcome: 'ok' },
    { step: 'recs', startMs: 5, durationMs: 0, attempts: 0, outcome: 'failed', code: 'missing_value' },
  ]);
});

test("a route's failure reports the steps that ran", async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me' } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock });
  await clock.advance(8);
  upstream.call('/me').answer(500);

  const run = await running;
  assert.equal(run.ok, false);
  assert.deepEqual(run.steps, [{ step: 'user', startMs: 0, durationMs: 8, attempts: 1, outcome: 'failed', code: 'upstream_status', status: 500 }]);
});

test('a step still running when the route fails is reported as stopped, with its time so far', async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me' },
    feed: { upstream: 'api', path: '/feed' },
    recs: { upstream: 'api', path: '/recs', retry: { attempts: 2 } },
  });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, random: () => 0.5 });
  await clock.advance(5);
  upstream.call('/recs').answer(503);
  await clock.advance(7);
  upstream.call('/me').answer(500);

  const run = await running;
  assert.equal(run.ok, false);
  assert.deepEqual(run.steps, [
    { step: 'user', startMs: 0, durationMs: 12, attempts: 1, outcome: 'failed', code: 'upstream_status', status: 500 },
    { step: 'feed', startMs: 0, durationMs: 12, attempts: 1, outcome: 'stopped' },
    { step: 'recs', startMs: 0, durationMs: 12, attempts: 1, outcome: 'stopped' },
  ]);
});

test("the report is settled when the route ends: it can't change afterwards", async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me' },
    feed: { upstream: 'api', path: '/feed' },
  });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock });
  await clock.advance(3);
  upstream.call('/me').answer(500);
  const run = await running;
  const before = structuredClone(run.steps);

  await clock.advance(50);
  await settle();
  assert.deepEqual(run.steps, before);
  assert.ok(Object.isFrozen(run.steps) && run.steps.every(Object.isFrozen));
});

test('steps running when the budget runs out are reported as stopped', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', timeout: '5s' } });
  const route = { ...routeOf(config), timeout: 1000 };
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, route, input, { fetch: upstream.fetch, clock });
  await clock.advance(1000);

  assert.deepEqual((await running).steps, [{ step: 'user', startMs: 0, durationMs: 1000, attempts: 1, outcome: 'stopped' }]);
});
