import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type RequestMetrics } from '@stackpose/core';
import { fakeClock, fakeUpstream } from './fake-upstream.ts';

function handler() {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [{ path: '/me', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me' }],
  });
  assert.ok(result.ok);
  const lines: string[] = [];
  const reports: RequestMetrics[] = [];
  const clock = fakeClock();
  const handle = createHandler(result.config, {
    fetch: fakeUpstream().fetch,
    clock,
    log: (line) => void lines.push(line),
    onMetrics: (report) => void reports.push(report),
  });
  return { handle, lines, reports, clock };
}

/** A request that throws, with a message holding a secret, when stackpose reads its URL: a stand-in for a bug. */
function throwing(method = 'GET', thrown: unknown = new TypeError('token=secret-123')): Request {
  const request = new Request('https://bff.example.com/me', { method });
  return new Proxy(request, {
    get(target, name) {
      if (name === 'url') throw thrown;
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

test('an unexpected error is answered 500 internal, with no store and no detail', async () => {
  const { handle } = handler();
  const response = await handle(throwing(), { env: {} });
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.deepEqual(await response.json(), { error: { code: 'internal', message: 'stackpose hit an unexpected error' } });
});

test('an unexpected error reaches onMetrics and is logged by its name only', async () => {
  const { handle, lines, reports } = handler();
  await handle(throwing(), { env: {} });
  assert.deepEqual(reports, [{ route: null, method: 'GET', status: 500, durationMs: 0, code: 'internal', steps: [] }]);
  assert.deepEqual(lines, ['{"msg":"internal error","method":"GET","error":"TypeError"}']);
  assert.equal(lines.join('').includes('secret'), false);
});

test('something thrown that is not an Error is logged by its type', async () => {
  const { handle, lines } = handler();
  assert.equal((await handle(throwing('GET', 'token=secret-123'), { env: {} })).status, 500);
  assert.deepEqual(lines, ['{"msg":"internal error","method":"GET","error":"string"}']);
});

test('a HEAD request that hits an unexpected error gets the 500 with no body', async () => {
  const { handle } = handler();
  const response = await handle(throwing('HEAD'), { env: {} });
  assert.equal(response.status, 500);
  assert.equal(await response.text(), '');
});
