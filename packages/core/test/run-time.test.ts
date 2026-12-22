import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSteps, validateConfig, type Config } from '@stackpose/core';
import { fakeClock, fakeUpstream, routeConfig, settle } from './fake-upstream.ts';

const input = { request: { params: {}, query: {}, headers: {} }, env: {} };

test('an attempt that runs past its timeout is aborted and fails with upstream_timeout', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me', timeout: '800ms' } });
  const upstream = fakeUpstream();
  const clock = fakeClock();
  let done = false;
  const running = runSteps(config, config.routes[0]!, input, { fetch: upstream.fetch, clock }).finally(() => (done = true));
  await clock.advance(799);
  assert.equal(done, false);
  assert.equal(upstream.call('/me').aborted, false);
  await clock.advance(1);
  assert.equal(upstream.call('/me').aborted, true);
  assert.deepEqual(await running, {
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
  const running = runSteps(config, config.routes[0]!, input, { fetch: upstream.fetch, clock });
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
  const running = runSteps(config, config.routes[0]!, input, { fetch: upstream.fetch, clock });
  await settle();
  assert.equal(clock.waiting(), 1);
  upstream.call('/me').answer(200, { id: 1 });
  assert.deepEqual(await running, { ok: true, results: { user: { id: 1 } }, partial: [] });
  assert.equal(clock.waiting(), 0);
});
