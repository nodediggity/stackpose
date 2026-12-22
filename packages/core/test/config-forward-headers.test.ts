import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

function reading(header: string, forwardHeaders?: unknown): Record<string, unknown> {
  return {
    ...minimal(),
    ...(forwardHeaders === undefined ? {} : { forwardHeaders }),
    routes: [{ path: '/home', steps: { user: { upstream: 'api', path: '/me', headers: { a: `\${request.headers.${header}}` } } }, respond: null }],
  };
}

const at = ['routes', 0, 'steps', 'user', 'headers', 'a'];

test('forwardHeaders lists the request headers templates may read, kept in lower case', () => {
  const result = validateConfig(reading('authorization', ['Authorization', 'accept-language']));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  assert.deepEqual(result.config.forwardHeaders, ['authorization', 'accept-language']);
  assert.ok(Object.isFrozen(result.config.forwardHeaders));
});

test('reading a header not in forwardHeaders is a problem, with a hint to add it', () => {
  assert.deepEqual(problemsOf(reading('x-trace', ['authorization'])), [
    { path: at, message: '${request.headers.x-trace} reads a header not in forwardHeaders', hint: 'add "x-trace" to forwardHeaders' },
  ]);
  assert.deepEqual(problemsOf(reading('authorization')), [
    { path: at, message: '${request.headers.authorization} reads a header not in forwardHeaders', hint: 'add "authorization" to forwardHeaders' },
  ]);
});

test('header names match ignoring case', () => {
  assert.ok(validateConfig(reading('Authorization', ['authorization'])).ok);
  assert.ok(validateConfig(reading('x-api-key', ['X-API-Key'])).ok);
  assert.deepEqual(problemsOf(reading('X-Trace', ['authorization'])), [
    { path: at, message: '${request.headers.X-Trace} reads a header not in forwardHeaders', hint: 'add "x-trace" to forwardHeaders' },
  ]);
});

test("an upstream's headers read forwardHeaders too", () => {
  const config = { ...minimal(), upstreams: { api: { baseUrl: 'https://api.example.com', headers: { a: '${request.headers.cookie}' } } } };
  assert.deepEqual(problemsOf(config), [
    { path: ['upstreams', 'api', 'headers', 'a'], message: '${request.headers.cookie} reads a header not in forwardHeaders', hint: 'add "cookie" to forwardHeaders' },
  ]);
  assert.ok(validateConfig({ ...config, forwardHeaders: ['cookie'] }).ok);
});

test('forwardHeaders refuses hop-by-hop headers, host and names that are not header names', () => {
  const hopByHop = 'it belongs to one connection, so it is never forwarded';
  assert.deepEqual(problemsOf({ ...minimal(), forwardHeaders: ['Connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-authorization', 'proxy-authenticate', 'host', 'x y', 3] }), [
    ...['Connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-authorization', 'proxy-authenticate'].map((name, index) => ({
      path: ['forwardHeaders', index],
      message: "can't be forwarded",
      hint: hopByHop,
    })),
    { path: ['forwardHeaders', 8], message: "can't be forwarded", hint: "each upstream's host comes from its baseUrl" },
    { path: ['forwardHeaders', 9], message: 'is not a valid header name' },
    { path: ['forwardHeaders', 10], message: 'must be a string' },
  ]);
  assert.deepEqual(problemsOf({ ...minimal(), forwardHeaders: [] }), [{ path: ['forwardHeaders'], message: 'needs at least one header' }]);
});
