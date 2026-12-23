import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Config } from '@stackpose/core';
import { minimal, problemsOf, routeOf } from './fixtures.ts';

function withAuth(auth: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...minimal(), upstreams: { api: { baseUrl: 'https://api.example.com', auth, ...extra } } };
}

function accepted(input: unknown): Config {
  const result = validateConfig(input);
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

const at = (...rest: (string | number)[]) => ['upstreams', 'api', 'auth', ...rest];

test('each auth type is read as written', () => {
  const cases = [
    { type: 'none' },
    { type: 'forward', header: 'authorization' },
    { type: 'api-key', in: 'header', name: 'x-api-key', value: { secret: 'CATALOG_KEY' } },
    { type: 'api-key', in: 'query', name: 'key', value: { secret: 'CATALOG_KEY' } },
    { type: 'bearer', token: { secret: 'ORDERS_TOKEN' } },
  ];
  for (const auth of cases) assert.deepEqual(accepted(withAuth(auth)).upstreams.api?.auth, auth);
});

test('forward reads its header in lower case', () => {
  assert.deepEqual(accepted(withAuth({ type: 'forward', header: 'Authorization' })).upstreams.api?.auth, { type: 'forward', header: 'authorization' });
});

test('auth needs a known type', () => {
  assert.deepEqual(problemsOf(withAuth({ header: 'authorization' })), [{ path: at('type'), message: 'is required' }]);
  assert.deepEqual(problemsOf(withAuth({ type: 'barer', token: { secret: 'T' } })), [
    { path: at('type'), message: 'must be one of none, forward, api-key, bearer, oauth2-client-credentials', hint: 'did you mean "bearer"?' },
  ]);
  assert.deepEqual(problemsOf(withAuth('bearer')), [{ path: at(), message: 'must be a map' }]);
});

test("each type takes only its own keys, and needs them", () => {
  assert.deepEqual(problemsOf(withAuth({ type: 'forward' })), [{ path: at('header'), message: 'is required' }]);
  assert.deepEqual(problemsOf(withAuth({ type: 'bearer', token: { secret: 'T' }, header: 'x' })), [
    { path: at('header'), message: 'is not a known key', hint: 'expected one of type, token' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ type: 'api-key', in: 'cookie', name: 'k', value: { secret: 'K' } })), [
    { path: at('in'), message: 'must be one of header, query' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ type: 'none', header: 'x' })), [{ path: at('header'), message: 'is not a known key', hint: 'expected one of type' }]);
});

test("forward and api-key in a header can't name a header stackpose never sends", () => {
  assert.deepEqual(problemsOf(withAuth({ type: 'forward', header: 'connection' })), [
    { path: at('header'), message: "can't be forwarded", hint: 'it belongs to one connection, so it is never forwarded' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ type: 'api-key', in: 'header', name: 'host', value: { secret: 'K' } })), [
    { path: at('name'), message: "can't be set", hint: "each upstream's host comes from its baseUrl" },
  ]);
  assert.deepEqual(problemsOf(withAuth({ type: 'api-key', in: 'query', name: '', value: { secret: 'K' } })), [
    { path: at('name'), message: "can't be empty" },
  ]);
});

test('a secret is { secret: NAME }, with a name in capitals', () => {
  assert.deepEqual(problemsOf(withAuth({ type: 'bearer', token: 'abc123' })), [
    { path: at('token'), message: 'must be { secret: NAME }', hint: 'secrets come from the platform, never from the config' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ type: 'bearer', token: { secret: 'orders-token' } })), [
    { path: at('token', 'secret'), message: 'is not a valid secret name', hint: 'write it in capitals, digits and _, as in ORDERS_TOKEN' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ type: 'bearer', token: { secret: 'T', from: 'kv' } })), [
    { path: at('token', 'from'), message: 'is not a known key', hint: 'expected one of secret' },
  ]);
});

test("a secret may be a header's whole value, in an upstream or a step", () => {
  const config = minimal() as Record<string, any>;
  config.upstreams.api.headers = { 'x-api-key': { secret: 'API_KEY' } };
  config.routes[0].steps.user.headers = { 'x-tenant-key': { secret: 'TENANT_KEY' } };
  const read = accepted(config);
  assert.deepEqual(read.upstreams.api?.headers, { 'x-api-key': { secret: 'API_KEY' } });
  assert.deepEqual(routeOf(read).steps.user?.headers, { 'x-tenant-key': { secret: 'TENANT_KEY' } });
});

test('a secret is nowhere else: not in a query, a body, a default or respond', () => {
  const secret = { secret: 'API_KEY' };
  const config = minimal() as Record<string, any>;
  config.routes[0].steps.user.query = { key: secret };
  assert.deepEqual(problemsOf(config), [{ path: ['routes', 0, 'steps', 'user', 'query', 'key'], message: 'must be a string, a number, true or false' }]);

  const hint = 'secrets go only in auth and headers, so they never reach a URL, a body or the app';
  const write = minimal() as Record<string, any>;
  write.routes[0].steps.user = { upstream: 'api', path: '/me', method: 'POST', body: { key: secret } };
  assert.deepEqual(problemsOf(write), [{ path: ['routes', 0, 'steps', 'user', 'body', 'key'], message: "can't hold a { secret }", hint }]);

  const fallback = minimal() as Record<string, any>;
  fallback.routes[0].steps.user = { upstream: 'api', path: '/me', onError: 'default', default: [secret] };
  assert.deepEqual(problemsOf(fallback), [{ path: ['routes', 0, 'steps', 'user', 'default', 0], message: "can't hold a { secret }", hint }]);

  const shaped = minimal() as Record<string, any>;
  shaped.routes[0].respond = { name: '$user.name', key: secret };
  assert.deepEqual(problemsOf(shaped), [{ path: ['routes', 0, 'respond', 'key'], message: "can't hold a { secret }", hint }]);
});

test('a map that only looks like a secret, with more keys or a non-text value, is ordinary JSON', () => {
  const config = minimal() as Record<string, any>;
  config.routes[0].respond = { a: { secret: 'X', more: 1 }, b: { secret: true } };
  accepted(config);
});

test('a header auth sends is written in one place only', () => {
  assert.deepEqual(problemsOf(withAuth({ type: 'bearer', token: { secret: 'T' } }, { headers: { Authorization: 'Bearer x' } })), [
    { path: ['upstreams', 'api', 'headers', 'Authorization'], message: "is sent by this upstream's auth", hint: 'remove it here, or remove auth' },
  ]);
  const config = withAuth({ type: 'api-key', in: 'header', name: 'X-Api-Key', value: { secret: 'K' } }) as Record<string, any>;
  config.routes = [{ path: '/home', steps: { user: { upstream: 'api', path: '/me', headers: { 'x-api-key': 'other' } } }, respond: '$user' }];
  assert.deepEqual(problemsOf(config), [
    { path: ['routes', 0, 'steps', 'user', 'headers', 'x-api-key'], message: "is sent by the upstream's auth", hint: 'remove it here, or remove auth from upstreams.api' },
  ]);
  const forward = withAuth({ type: 'forward', header: 'authorization' }, { headers: { authorization: 'x' } });
  assert.equal(problemsOf(forward)[0]?.message, "is sent by this upstream's auth");
});

test('an api-key in the query sets no header, so headers may use the name', () => {
  accepted(withAuth({ type: 'api-key', in: 'query', name: 'key', value: { secret: 'K' } }, { headers: { key: 'x' } }));
});
