import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig } from '@stackpose/core';
import { fakeClock, fakeUpstream, settle } from './fake-upstream.ts';

const env = {};

function handler(steps: Record<string, unknown>, respond: unknown = { user: '$user' }, route: Record<string, unknown> = {}) {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/home', method: 'POST', steps, respond, ...route }] });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  const clock = fakeClock();
  return { upstream, clock, handle: createHandler(result.config, { fetch: upstream.fetch, clock }) };
}

const post = (init: RequestInit = {}) => new Request('https://bff.example.com/home', { method: 'POST', ...init });

test("Server-Timing gives each step that ran, in the route's order, then the total, in whole milliseconds", async () => {
  const { upstream, clock, handle } = handler(
    { user: { upstream: 'api', path: '/me' }, feed: { upstream: 'api', path: '/feed' }, recs: { upstream: 'api', path: '/recs/${feed.id}' } },
    { user: '$user', feed: '$feed', recs: '$recs' },
  );
  await clock.advance(100);
  const responding = handle(post(), { env });
  await clock.advance(12.4);
  upstream.call('/feed').answer(200, { id: 2 });
  await clock.advance(17.2);
  upstream.call('/me').answer(200, { id: 1 });
  await clock.advance(1.5);
  upstream.call('/recs/2').answer(200, []);
  const response = await responding;

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('server-timing'), 'user;dur=30, feed;dur=12, recs;dur=19, total;dur=31');
});

test('every response to a route carries Server-Timing: success, partial, 502, 504, 499 and invalid JSON', async () => {
  const ok = handler({ user: { upstream: 'api', path: '/me' } });
  const okRunning = ok.handle(post(), { env });
  await ok.clock.advance(5);
  ok.upstream.call('/me').answer(200, {});
  assert.equal((await okRunning).headers.get('server-timing'), 'user;dur=5, total;dur=5');

  const partial = handler({ user: { upstream: 'api', path: '/me', onError: 'partial' } });
  const partialRunning = partial.handle(post(), { env });
  await partial.clock.advance(3);
  partial.upstream.call('/me').answer(503);
  const partialResponse = await partialRunning;
  assert.equal(partialResponse.headers.get('x-stackpose-partial'), 'true');
  assert.equal(partialResponse.headers.get('server-timing'), 'user;dur=3, total;dur=3');

  const failing = handler({ user: { upstream: 'api', path: '/me' }, feed: { upstream: 'api', path: '/feed' } });
  const failingRunning = failing.handle(post(), { env });
  await failing.clock.advance(9);
  failing.upstream.call('/me').answer(500);
  const failed = await failingRunning;
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('server-timing'), 'user;dur=9, feed;dur=9, total;dur=9');

  const slow = handler({ user: { upstream: 'api', path: '/me', timeout: '5s' } }, { user: '$user' }, { timeout: '1s' });
  const slowRunning = slow.handle(post(), { env });
  await slow.clock.advance(1000);
  const timedOut = await slowRunning;
  assert.equal(timedOut.status, 504);
  assert.equal(timedOut.headers.get('server-timing'), 'user;dur=1000, total;dur=1000');

  const gone = handler({ user: { upstream: 'api', path: '/me' } });
  const app = new AbortController();
  const goneRunning = gone.handle(post({ signal: app.signal }), { env });
  await gone.clock.advance(4);
  app.abort();
  const cancelled = await goneRunning;
  assert.equal(cancelled.status, 499);
  assert.equal(cancelled.headers.get('server-timing'), 'user;dur=4, total;dur=4');

  const bad = handler({ user: { upstream: 'api', path: '/me' } });
  const invalid = await bad.handle(post({ body: '{', headers: { 'content-type': 'application/json' } }), { env });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('server-timing'), 'total;dur=0');
});

test('answers that ran no route carry no Server-Timing', async () => {
  const { handle } = handler({ user: { upstream: 'api', path: '/me' } });
  for (const request of [
    new Request('https://bff.example.com/nowhere'),
    new Request('https://bff.example.com/home'),
    new Request('https://bff.example.com/home/%E0'),
    new Request('https://bff.example.com/__stackpose/health'),
  ]) {
    const response = await handle(request, { env });
    assert.equal(response.headers.get('server-timing'), null, `${request.method} ${request.url} answered ${response.status}`);
  }
  await settle();
});

test('serverTiming: false sends no Server-Timing', async () => {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/home', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user' }] });
  assert.ok(result.ok);
  const upstream = fakeUpstream();
  const handle = createHandler(result.config, { fetch: upstream.fetch, serverTiming: false });

  const responding = handle(new Request('https://bff.example.com/home'), { env });
  await settle();
  upstream.call('/me').answer(200, {});
  const success = await responding;
  assert.equal(success.status, 200);
  assert.equal(success.headers.get('server-timing'), null);

  const failing = handle(new Request('https://bff.example.com/home'), { env });
  await settle();
  upstream.calls[1]!.answer(500);
  const failed = await failing;
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('server-timing'), null);
});
