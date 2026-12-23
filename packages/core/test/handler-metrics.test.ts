import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type HandlerOptions, type RequestMetrics } from '@stackpose/core';
import { fakeClock, fakeUpstream, settle } from './fake-upstream.ts';

const env = {};

function handler(onMetrics: NonNullable<HandlerOptions["onMetrics"]>) {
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

test("onMetrics gets the request's context, and a promise it returns is handed to waitUntil", async () => {
  const contexts: unknown[] = [];
  const deferred: Promise<unknown>[] = [];
  let finish = () => {};
  const sending = new Promise<void>((resolve) => (finish = resolve));
  const { handle } = handler((_report, context) => {
    contexts.push(context);
    return sending;
  });
  const context = { env, waitUntil: (promise: Promise<unknown>) => void deferred.push(promise), tenant: 'a' };
  const response = await handle(new Request('https://bff.example.com/nowhere'), context);
  assert.equal(response.status, 404);
  assert.deepEqual(contexts, [context]);
  assert.equal(deferred.length, 1);
  let done = false;
  void deferred[0]!.then(() => (done = true));
  await settle();
  assert.equal(done, false);
  finish();
  await settle();
  assert.equal(done, true);
});

test('a promise handed to waitUntil never rejects, and a hook that returns nothing hands over nothing', async () => {
  const deferred: Promise<unknown>[] = [];
  const waitUntil = (promise: Promise<unknown>) => void deferred.push(promise);
  const rejecting = handler(() => Promise.reject(new Error('metrics backend down')));
  await rejecting.handle(new Request('https://bff.example.com/nowhere'), { env, waitUntil });
  assert.equal(deferred.length, 1);
  assert.equal(await deferred[0], undefined);
  for (const returned of [undefined, 1, { then: 'not a function' }]) {
    const quiet = handler(() => returned);
    await quiet.handle(new Request('https://bff.example.com/nowhere'), { env, waitUntil });
  }
  assert.equal(deferred.length, 1);
});
