import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type HandlerOptions } from '@stackpose/core';
import { fakeUpstream } from './fake-upstream.ts';

const env = {};

function handler(options: Partial<HandlerOptions> = {}) {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [
      { path: '/users/:id', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user' },
      { path: '/users/:id', method: 'DELETE', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user' },
      { path: '/health', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user' },
    ],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  return { upstream, handle: createHandler(result.config, { fetch: upstream.fetch, ...options }) };
}

const at = (path: string, method = 'GET') => new Request(`https://bff.example.com${path}`, { method });

async function expectError(response: Response, status: number, error: Record<string, unknown>) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { error });
}

test('a path no route has gives 404', async () => {
  const { upstream, handle } = handler();
  await expectError(await handle(at('/nowhere'), { env }), 404, { code: 'not_found', message: 'no route has this path' });
  assert.equal(upstream.calls.length, 0);
});

test('a known path with another method gives 405, with the methods it takes in allow', async () => {
  const { upstream, handle } = handler();
  const response = await handle(at('/users/7', 'PATCH'), { env });
  assert.equal(response.headers.get('allow'), 'GET, DELETE, HEAD');
  await expectError(response, 405, { code: 'method_not_allowed', message: 'this path takes GET, DELETE, HEAD' });
  assert.equal(upstream.calls.length, 0);
});

test("a parameter that isn't valid percent-encoding gives 400", async () => {
  const { handle } = handler();
  await expectError(await handle(at('/users/%E0%A4%A'), { env }), 400, { code: 'invalid_request', message: "the path isn't valid percent-encoding" });
});

test('an error answer to HEAD has its headers and no body', async () => {
  const { handle } = handler();
  const response = await handle(at('/nowhere', 'HEAD'), { env });
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(await response.text(), '');
});

test('the health path answers ok without calling upstreams', async () => {
  const { upstream, handle } = handler();
  for (const method of ['GET', 'HEAD']) {
    const response = await handle(at('/__stackpose/health', method), { env });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(await response.text(), method === 'GET' ? 'ok' : '');
  }
  const posted = await handle(at('/__stackpose/health', 'POST'), { env });
  assert.equal(posted.headers.get('allow'), 'GET, HEAD');
  await expectError(posted, 405, { code: 'method_not_allowed', message: 'this path takes GET, HEAD' });
  assert.equal(upstream.calls.length, 0);
});

test('the health path can be moved, or turned off', async () => {
  const moved = handler({ healthPath: '/health' });
  assert.equal(await (await moved.handle(at('/health'), { env })).text(), 'ok');
  assert.equal((await moved.handle(at('/__stackpose/health'), { env })).status, 404);
  assert.equal(moved.upstream.calls.length, 0);

  const off = handler({ healthPath: null });
  assert.equal((await off.handle(at('/__stackpose/health'), { env })).status, 404);
});
