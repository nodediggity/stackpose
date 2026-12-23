import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSteps } from '@stackpose/core';
import { fakeClock, fakeUpstream, outcome, routeConfig, settle } from './fake-upstream.ts';
import { routeOf } from './fixtures.ts';

const input = { request: { params: {}, query: {}, headers: {} }, env: {} };
const noWait = () => 0;

test('5xx, unreachable and timed-out attempts are retried, up to attempts more times', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', timeout: '1s', retry: { attempts: 3 } } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, random: noWait });
  await settle();
  upstream.calls[0]!.answer(503);
  await clock.advance(0);
  upstream.calls[1]!.fail(new TypeError('fetch failed'));
  await clock.advance(0);
  await clock.advance(1000);
  assert.equal(upstream.calls[2]!.aborted, true);
  upstream.calls[3]!.answer(200, { id: 1 });
  assert.deepEqual(outcome(await running), { ok: true, results: { user: { id: 1 } }, partial: [] });
  assert.equal(upstream.calls.length, 4);
});

test('the last error stands when every attempt fails', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', retry: { attempts: 1 } } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, random: noWait });
  await settle();
  upstream.calls[0]!.fail(new TypeError('fetch failed'));
  await clock.advance(0);
  upstream.calls[1]!.answer(500);
  assert.deepEqual(outcome(await running), {
    ok: false,
    failure: { step: 'user', error: { code: 'upstream_status', message: 'the upstream answered 500', status: 500 } },
  });
  assert.equal(upstream.calls.length, 2);
});

test('4xx, invalid responses and missing values are not retried', async () => {
  for (const status of [400, 404, 429]) {
    const config = routeConfig({ user: { upstream: 'api', path: '/me', retry: { attempts: 3 } } });
    const upstream = fakeUpstream();
    const clock = fakeClock();
    const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, random: noWait });
    await settle();
    upstream.calls[0]!.answer(status);
    const run = await running;
    assert.equal(run.ok ? '' : run.failure.error.code, 'upstream_status');
    assert.equal(upstream.calls.length, 1);
  }

  const invalid = routeConfig({ user: { upstream: 'api', path: '/me', retry: { attempts: 3 } } });
  let calls = 0;
  const brokenFetch = async () => {
    calls += 1;
    return new Response('{"id":', { headers: { 'content-type': 'application/json' } });
  };
  const run = await runSteps(invalid, routeOf(invalid), input, { fetch: brokenFetch, clock: fakeClock(), random: noWait });
  assert.equal(run.ok ? '' : run.failure.error.code, 'upstream_invalid_response');
  assert.equal(calls, 1);

  const missing = routeConfig({ user: { upstream: 'api', path: '/me/${request.query.id}', retry: { attempts: 3 } } });
  const none = fakeUpstream();
  const gone = await runSteps(missing, routeOf(missing), input, { fetch: none.fetch, clock: fakeClock(), random: noWait });
  assert.equal(gone.ok ? '' : gone.failure.error.code, 'missing_value');
  assert.equal(none.calls.length, 0);
});

test('retry n waits a random time up to 100 ms × 2ⁿ⁻¹', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', retry: { attempts: 2 } } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, random: () => 0.5 });
  await settle();
  upstream.calls[0]!.answer(502);
  await clock.advance(49);
  assert.equal(upstream.calls.length, 1);
  await clock.advance(1);
  assert.equal(upstream.calls.length, 2);
  upstream.calls[1]!.answer(502);
  await clock.advance(99);
  assert.equal(upstream.calls.length, 2);
  await clock.advance(1);
  assert.equal(upstream.calls.length, 3);
  upstream.calls[2]!.answer(200, {});
  assert.equal((await running).ok, true);
});

test('no retry starts that would end after the budget, and the last error stands', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', timeout: '400ms', retry: { attempts: 5 }, onError: 'omit' } });
  const budgeted = { ...config, routes: [{ ...routeOf(config), timeout: 1000 }] };
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(budgeted, routeOf(budgeted), input, { fetch: upstream.fetch, clock, random: noWait });
  await clock.advance(400);
  await clock.advance(400);
  assert.equal(upstream.calls.length, 2);
  assert.deepEqual(outcome(await running), { ok: true, results: { user: undefined }, partial: [] });
  assert.equal(upstream.calls.length, 2);
  assert.equal(clock.now(), 800);
});

test('a step waiting to retry stops when the route fails', async () => {
  const config = routeConfig({
    user: { upstream: 'api', path: '/me', retry: { attempts: 2 } },
    feed: { upstream: 'api', path: '/feed' },
  });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock, random: () => 1 });
  await settle();
  upstream.call('/me').answer(503);
  await clock.advance(50);
  upstream.call('/feed').answer(500);
  assert.equal((await running).ok, false);
  await clock.advance(1000);
  assert.deepEqual(
    upstream.calls.map((each) => new URL(each.url).pathname),
    ['/me', '/feed'],
  );
});

test("a response over 5 MB isn't retried, and onError still decides", async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', retry: { attempts: 3 }, onError: 'omit' } });
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch, clock: fakeClock(), random: noWait });
  await settle();
  upstream.calls[0]!.reply(new Response('[]', { headers: { 'content-type': 'application/json', 'content-length': '5000001' } }));
  assert.deepEqual(outcome(await running), { ok: true, results: { user: undefined }, partial: [] });
  assert.equal(upstream.calls.length, 1);
});
