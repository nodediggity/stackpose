import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type HandlerOptions } from '@stackpose/core';
import { fakeClock, fakeUpstream, settle } from './fake-upstream.ts';

const env = { API_KEY: 'secret-key-123' };

function handler(steps: Record<string, unknown>, extra: Partial<HandlerOptions> = {}, route: Record<string, unknown> = {}, capture = true) {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com', headers: { 'x-key': '${env.API_KEY}' } } },
    forwardHeaders: ['authorization'],
    routes: [{ path: '/users/:id', steps, respond: { user: '$user' }, ...route }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const lines: string[] = [];
  const handle = createHandler(result.config, { fetch: upstream.fetch, clock, ...(capture ? { log: (line: string) => void lines.push(line) } : {}), ...extra });
  return { upstream, clock, lines, handle };
}

const get = (path = '/users/7?token=query-secret', init: RequestInit = {}) =>
  new Request(`https://bff.example.com${path}`, { headers: { authorization: 'Bearer header-secret' }, ...init });

test('each failed step is logged once as JSON, even when absorbed, with no secrets, bodies or URLs', async () => {
  const { upstream, clock, lines, handle } = handler({
    user: { upstream: 'api', path: '/users/${request.params.id}', headers: { authorization: '${request.headers.authorization}' } },
    recs: { upstream: 'api', path: '/recs', query: { t: '${request.query.token}' }, onError: 'omit', retry: { attempts: 1 } },
  }, { random: () => 0 });
  const responding = handle(get(), { env });
  await clock.advance(4);
  upstream.call('/recs').answer(503, { trace: 'body-secret' });
  await clock.advance(6);
  upstream.calls[2]!.answer(503, { trace: 'body-secret' });
  upstream.call('/users/7').answer(200, { name: 'Ada' });
  assert.equal((await responding).status, 200);

  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    { msg: 'step failed', route: '/users/:id', method: 'GET', step: 'recs', code: 'upstream_status', status: 503, attempts: 2, durationMs: 10 },
  ]);
  for (const secret of ['secret-key-123', 'header-secret', 'query-secret', 'body-secret', 'api.example.com', 'bff.example.com']) {
    assert.ok(!lines.join('\n').includes(secret), secret);
  }
});

test('a failing route logs the step it failed on, not the steps it stopped', async () => {
  const { upstream, clock, lines, handle } = handler({ user: { upstream: 'api', path: '/me' }, recs: { upstream: 'api', path: '/recs' } });
  const responding = handle(get(), { env });
  await clock.advance(3);
  upstream.call('/me').answer(500);
  assert.equal((await responding).status, 502);

  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    { msg: 'step failed', route: '/users/:id', method: 'GET', step: 'user', code: 'upstream_status', status: 500, attempts: 1, durationMs: 3 },
  ]);
});

test("a route's own failure is logged once; a cancelled or unmatched request isn't logged", async () => {
  const slow = handler({ user: { upstream: 'api', path: '/me', timeout: '5s' } }, {}, { timeout: '1s' });
  const slowRunning = slow.handle(get(), { env });
  await slow.clock.advance(1000);
  assert.equal((await slowRunning).status, 504);
  assert.deepEqual(slow.lines.map((line) => JSON.parse(line)), [
    { msg: 'route failed', route: '/users/:id', method: 'GET', code: 'budget_exceeded', durationMs: 1000 },
  ]);

  const gone = handler({ user: { upstream: 'api', path: '/me' }, recs: { upstream: 'api', path: '/recs', onError: 'omit' } });
  const app = new AbortController();
  const goneRunning = gone.handle(get('/users/7', { signal: app.signal }), { env });
  await settle();
  gone.upstream.call('/recs').answer(500);
  await settle();
  app.abort();
  assert.equal((await goneRunning).status, 499);
  assert.deepEqual(gone.lines, []);

  const lost = handler({ user: { upstream: 'api', path: '/me' } });
  assert.equal((await lost.handle(get('/nowhere'), { env })).status, 404);
  assert.deepEqual(lost.lines, []);
});

test('lines go to console.warn unless log is set, and log: null writes nothing', async (t) => {
  const warned: unknown[] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => warned.push(args));
  for (const log of [undefined, null]) {
    const { upstream, clock, handle } = handler({ user: { upstream: 'api', path: '/me' } }, log === undefined ? {} : { log }, {}, false);
    const responding = handle(get(), { env });
    await clock.advance(1);
    upstream.call('/me').answer(500);
    await responding;
  }
  assert.equal(warned.length, 1);
});

test('a log that throws never changes the response', async () => {
  const { upstream, clock, handle } = handler({ user: { upstream: 'api', path: '/me' } }, { log: () => { throw new Error('log full'); } });
  const responding = handle(get(), { env });
  await clock.advance(1);
  upstream.call('/me').answer(500);
  assert.equal((await responding).status, 502);
});
