import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSteps, validateConfig, type Config } from '@stackpose/core';
import { fakeClock, fakeUpstream, outcome, routeConfig, settle } from './fake-upstream.ts';
import { routeOf } from './fixtures.ts';

const input = { request: { params: {}, query: {}, headers: {} }, env: {} };

test('an attempt that runs past its timeout is aborted and fails with upstream_timeout', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', timeout: '800ms' } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  let done = false;
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock }).finally(() => (done = true));
  await clock.advance(799);
  assert.equal(done, false);
  assert.equal(upstream.call('/me').aborted, false);
  await clock.advance(1);
  assert.equal(upstream.call('/me').aborted, true);
  assert.deepEqual(outcome(await running), {
    ok: false,
    failure: { step: 'user', error: { code: 'upstream_timeout', message: 'no answer within 800ms' } },
  });
});

test("the timeout is the step's, else the upstream's, else 5 s", async () => {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com', timeout: '300ms' }, plain: { baseUrl: 'https://plain.example.com' } },
    routes: [
      {
        path: '/home',
        steps: {
          own: { upstream: 'api', path: '/own', timeout: '100ms', onError: 'partial' },
          inherited: { upstream: 'api', path: '/inherited', onError: 'partial' },
          fallback: { upstream: 'plain', path: '/fallback', onError: 'partial' },
        },
        respond: null,
      },
    ],
  });
  assert.ok(result.ok);
  const config: Config = result.config;
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock });
  const aborted = () => ['/own', '/inherited', '/fallback'].filter((path) => upstream.call(path).aborted);
  await clock.advance(99);
  assert.deepEqual(aborted(), []);
  await clock.advance(1);
  assert.deepEqual(aborted(), ['/own']);
  await clock.advance(199);
  assert.deepEqual(aborted(), ['/own']);
  await clock.advance(1);
  assert.deepEqual(aborted(), ['/own', '/inherited']);
  await clock.advance(4699);
  assert.deepEqual(aborted(), ['/own', '/inherited']);
  await clock.advance(1);
  assert.deepEqual(aborted(), ['/own', '/inherited', '/fallback']);
  const run = await running;
  assert.deepEqual(run.ok ? run.partial.map((each) => each.code) : [], ['upstream_timeout', 'upstream_timeout', 'upstream_timeout']);
});

test('an answer in time stops its timer', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', timeout: '800ms' } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock });
  await settle();
  assert.equal(clock.waiting(), 2, "the step's timer and the route's budget");
  upstream.call('/me').answer(200, { id: 1 });
  assert.deepEqual(outcome(await running), { ok: true, results: { user: { id: 1 } }, partial: [] });
  assert.equal(clock.waiting(), 0);
});

test("the route's budget aborts every step and fails the route, whatever their policies", async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me', timeout: '5s', onError: 'omit' },
    feed: { upstream: 'api', path: '/feed', timeout: '5s', onError: 'partial' },
  });
  const timed = { ...config, routes: [{ ...routeOf(config), timeout: 1000 }] };
  const upstream = fakeUpstream();
  const clock = fakeClock();
  let done = false;
  const running = runSteps(timed, routeOf(timed), input, { fetch: upstream.fetch, clock }).finally(() => (done = true));
  await clock.advance(999);
  assert.equal(done, false);
  await clock.advance(1);
  assert.deepEqual(outcome(await running), { ok: false, failure: { error: { code: 'budget_exceeded', message: 'no response within 1000ms' } } });
  assert.equal(upstream.call('/me').aborted, true);
  assert.equal(upstream.call('/feed').aborted, true);
  assert.equal(clock.waiting(), 0);
});

test('the budget is 10 s when the route sets none, and counts across steps that run one after another', async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me', timeout: '20s' },
    recs: { upstream: 'api', path: '/recs/${user.id}', timeout: '20s' },
  });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  let done = false;
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock }).finally(() => (done = true));
  await clock.advance(6000);
  upstream.call('/me').answer(200, { id: 'u1' });
  await clock.advance(3999);
  assert.equal(done, false);
  assert.equal(upstream.call('/recs/u1').aborted, false);
  await clock.advance(1);
  assert.equal((await running).ok, false);
  assert.equal(upstream.call('/recs/u1').aborted, true);
});

test('a route that finishes in time leaves no timers waiting', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me' } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock });
  await settle();
  assert.equal(clock.waiting(), 2);
  upstream.call('/me').answer(200, {});
  assert.equal((await running).ok, true);
  assert.equal(clock.waiting(), 0);
});

test("an aborted caller's signal aborts every step and cancels the route", async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me', onError: 'omit' },
    feed: { upstream: 'api', path: '/feed' },
    recs: { upstream: 'api', path: '/recs/${user.id}' },
  });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const caller = new AbortController();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, signal: caller.signal });
  await settle();
  caller.abort();
  assert.deepEqual(outcome(await running), { ok: false, failure: { error: { code: 'cancelled', message: 'the request was cancelled' } } });
  assert.equal(upstream.call('/me').aborted, true);
  assert.equal(upstream.call('/feed').aborted, true);
  await settle();
  assert.equal(upstream.calls.length, 2);
  assert.equal(clock.waiting(), 0);
});

test('a signal already aborted cancels the route before any step starts', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me' } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, signal: AbortSignal.abort() });
  assert.deepEqual(outcome(await running), { ok: false, failure: { error: { code: 'cancelled', message: 'the request was cancelled' } } });
  await settle();
  assert.equal(upstream.calls.length, 0);
  assert.equal(clock.waiting(), 0);
});

test("a finished route stops listening to the caller's signal", async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me' } });
  const upstream = fakeUpstream();
  const caller = new AbortController();
  let listening = 0;
  const add = caller.signal.addEventListener.bind(caller.signal);
  const remove = caller.signal.removeEventListener.bind(caller.signal);
  caller.signal.addEventListener = (...args: Parameters<typeof add>) => {
    listening += 1;
    add(...args);
  };
  caller.signal.removeEventListener = (...args: Parameters<typeof remove>) => {
    listening -= 1;
    remove(...args);
  };
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock: fakeClock(), signal: caller.signal });
  await settle();
  assert.equal(listening, 1);
  upstream.call('/me').answer(200, {});
  assert.equal((await running).ok, true);
  assert.equal(listening, 0);
});
