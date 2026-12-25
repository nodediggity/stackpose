import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type Config } from '@stackpose/core';
import { fakeUpstream, settle } from './fake-upstream.ts';

function config(routes: unknown[], extra: Record<string, unknown> = {}): Config {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes, ...extra });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

const env = { API_KEY: 'k1' };

test('a matched route answers 200 with its shaped response as JSON, never cached', async () => {
  const upstream = fakeUpstream();
  const handle = createHandler(
    config([{ path: '/users/:id', steps: { user: { upstream: 'api', path: '/users/${request.params.id}', query: { lang: '${request.query.lang}' } } }, respond: { name: '$user.name', id: '$request.params.id' } }]),
    { fetch: upstream.fetch },
  );
  const responding = handle(new Request('https://bff.example.com/users/7?lang=en'), { env });
  await settle();
  assert.equal(upstream.calls[0]?.url, 'https://api.example.com/users/7?lang=en');
  upstream.call('/users/7').answer(200, { name: 'Ada', email: 'ada@example.com' });
  const response = await responding;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { name: 'Ada', id: '7' });
});

test('a POST route forwards a templated JSON body from the request', async () => {
  const upstream = fakeUpstream();
  const handle = createHandler(
    config(
      [{ path: '/like', method: 'POST', steps: { like: { upstream: 'api', path: '/likes', method: 'POST', headers: { authorization: '${request.headers.authorization}', 'x-key': '${env.API_KEY}' }, body: { postId: '${request.body.postId}' } } }, respond: { liked: '$like.ok' } }],
      { forwardHeaders: ['authorization'] },
    ),
    { fetch: upstream.fetch },
  );
  const request = new Request('https://bff.example.com/like', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer abc' }, body: JSON.stringify({ postId: 42 }) });
  const responding = handle(request, { env });
  await settle();
  const like = upstream.call('/likes');
  assert.equal(like.init.method, 'POST');
  assert.equal(new Headers(like.init.headers).get('authorization'), 'Bearer abc');
  assert.equal(new Headers(like.init.headers).get('x-key'), 'k1');
  assert.deepEqual(JSON.parse(String(like.init.body)), { postId: 42 });
  like.answer(201, { ok: true });
  assert.deepEqual(await (await responding).json(), { liked: true });
});

test('HEAD runs the GET route and sends its headers with no body', async () => {
  const upstream = fakeUpstream();
  const handle = createHandler(config([{ path: '/a', steps: { a: { upstream: 'api', path: '/a' } }, respond: '$a' }]), { fetch: upstream.fetch });
  const responding = handle(new Request('https://bff.example.com/a', { method: 'HEAD' }), { env });
  await settle();
  upstream.call('/a').answer(200, { x: 1 });
  const response = await responding;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(await response.text(), '');
});

test('a route parameter cannot rewrite the upstream path', async () => {
  const upstream = fakeUpstream();
  const handle = createHandler(config([{ path: '/users/:id', steps: { user: { upstream: 'api', path: '/users/${request.params.id}' } }, respond: '$user' }]), { fetch: upstream.fetch });
  const responding = handle(new Request('https://bff.example.com/users/..%2Fadmin%3Fx=1'), { env });
  await settle();
  assert.equal(upstream.calls.length, 1);
  assert.equal(upstream.calls[0]?.url, 'https://api.example.com/users/..%2Fadmin%3Fx%3D1');
  upstream.calls[0]?.answer(200, {});
  assert.equal((await responding).status, 200);
});

test("a route that reads $user.tags.0 answers with the user's first tag", async () => {
  const upstream = fakeUpstream();
  const handle = createHandler(config([{ path: '/me', steps: { user: { upstream: 'api', path: '/me' } }, respond: { tag: '$user.tags.0' } }]), { fetch: upstream.fetch });
  const responding = handle(new Request('https://bff.example.com/me'), { env });
  await settle();
  upstream.call('/me').answer(200, { tags: ['admin', 'beta'] });
  assert.deepEqual(await (await responding).json(), { tag: 'admin' });
});

test('an encoded slash in a route parameter fails the step, and calls nothing, when its upstream has pathSlashes: refuse', async () => {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com', pathSlashes: 'refuse' } },
    routes: [{ path: '/users/:id', steps: { user: { upstream: 'api', path: '/users/${request.params.id}' } }, respond: '$user' }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  const handle = createHandler(result.config, { fetch: upstream.fetch, log: null });
  const response = await handle(new Request('https://bff.example.com/users/..%2F..%2Fadmin'), { env });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: { code: 'invalid_value', message: 'path: ${request.params.id} holds a / or \\, which this upstream refuses in a path', step: 'user' },
  });
  await settle();
  assert.equal(upstream.calls.length, 0);
});
