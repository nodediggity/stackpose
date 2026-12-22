import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type RequestMetrics } from '@stackpose/core';
import { fakeClock, fakeUpstream, settle } from './fake-upstream.ts';

const env = {};

function handler(onMetrics: (report: RequestMetrics) => unknown) {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [
      {
        path: '/users/:id',
        steps: { user: { upstream: 'api', path: '/users/${request.params.id}' }, recs: { upstream: 'api', path: '/recs', onError: 'omit' } },
        respond: { name: '$user.name', recs: '$recs' },
      },
    ],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  const clock = fakeClock();
  return { upstream, clock, handle: createHandler(result.config, { fetch: upstream.fetch, clock, onMetrics }) };
}

test('onMetrics reports the route, method, status, duration and each step, once the response is built', async () => {
  const seen: RequestMetrics[] = [];
  const { upstream, clock, handle } = handler((report) => seen.push(report));
  await clock.advance(100);
  const responding = handle(new Request('https://bff.example.com/users/7'), { env });
  await clock.advance(8);
  upstream.call('/recs').answer(500);
  await clock.advance(12);
  upstream.call('/users/7').answer(200, { name: 'Ada' });
  const response = await responding;

  assert.equal(response.status, 200);
  assert.deepEqual(seen, [
    {
      route: '/users/:id',
      method: 'GET',
      status: 200,
      durationMs: 20,
      steps: [
        { step: 'user', startMs: 0, durationMs: 20, attempts: 1, outcome: 'ok' },
        { step: 'recs', startMs: 0, durationMs: 8, attempts: 1, outcome: 'failed', code: 'upstream_status', status: 500 },
      ],
    },
  ]);
  assert.ok(Object.isFrozen(seen[0]));
});

test("a failure's report carries its code, and a cancelled request is reported as 499", async () => {
  const seen: RequestMetrics[] = [];
  const { upstream, clock, handle } = handler((report) => seen.push(report));
  const failing = handle(new Request('https://bff.example.com/users/7'), { env });
  await clock.advance(5);
  upstream.call('/users/7').answer(503);
  await failing;

  const app = new AbortController();
  const leaving = handle(new Request('https://bff.example.com/users/8', { signal: app.signal }), { env });
  await clock.advance(2);
  app.abort();
  await leaving;

  assert.deepEqual(
    seen.map(({ status, code, durationMs, steps }) => ({ status, code, durationMs, outcomes: steps.map((each) => each.outcome) })),
    [
      { status: 502, code: 'upstream_status', durationMs: 5, outcomes: ['failed', 'stopped'] },
      { status: 499, code: 'cancelled', durationMs: 2, outcomes: ['stopped', 'stopped'] },
    ],
  );
});

test('an unmatched request is reported with route null, and the health check is not reported', async () => {
  const seen: RequestMetrics[] = [];
  const { handle } = handler((report) => seen.push(report));
  await handle(new Request('https://bff.example.com/nowhere'), { env });
  await handle(new Request('https://bff.example.com/users/7', { method: 'DELETE' }), { env });
  await handle(new Request('https://bff.example.com/users/%E0', { method: 'HEAD' }), { env });
  await handle(new Request('https://bff.example.com/__stackpose/health'), { env });

  assert.deepEqual(seen, [
    { route: null, method: 'GET', status: 404, durationMs: 0, code: 'not_found', steps: [] },
    { route: null, method: 'DELETE', status: 405, durationMs: 0, code: 'method_not_allowed', steps: [] },
    { route: null, method: 'HEAD', status: 400, durationMs: 0, code: 'invalid_request', steps: [] },
  ]);
});

test("a hook that throws or rejects never changes the response", async () => {
  for (const onMetrics of [
    () => {
      throw new Error('metrics backend down');
    },
    () => Promise.reject(new Error('metrics backend down')),
  ]) {
    const { handle } = handler(onMetrics);
    const response = await handle(new Request('https://bff.example.com/nowhere'), { env });
    assert.equal(response.status, 404);
    await settle();
  }
});
