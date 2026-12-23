import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Config } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

const oauth2 = {
  type: 'oauth2-client-credentials',
  tokenUrl: 'https://auth.example.com/oauth/token',
  clientId: { secret: 'ORDERS_CLIENT_ID' },
  clientSecret: { secret: 'ORDERS_CLIENT_SECRET' },
};

function withAuth(auth: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...minimal(), upstreams: { api: { baseUrl: 'https://api.example.com', auth, ...extra } } };
}

function accepted(input: unknown): Config {
  const result = validateConfig(input);
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

const at = (...rest: (string | number)[]) => ['upstreams', 'api', 'auth', ...rest];

test('oauth2-client-credentials is read as written, with clientAuth basic unless set', () => {
  assert.deepEqual(accepted(withAuth(oauth2)).upstreams.api?.auth, { ...oauth2, clientAuth: 'basic' });
  const full = { ...oauth2, scopes: ['orders.read', 'orders.write'], audience: 'https://orders.api', clientAuth: 'body' };
  assert.deepEqual(accepted(withAuth(full)).upstreams.api?.auth, full);
});

test('oauth2-client-credentials needs tokenUrl, clientId and clientSecret, and takes only its own keys', () => {
  const { tokenUrl, clientId, clientSecret, ...none } = oauth2;
  assert.deepEqual(problemsOf(withAuth(none)), [
    { path: at('tokenUrl'), message: 'is required' },
    { path: at('clientId'), message: 'is required' },
    { path: at('clientSecret'), message: 'is required' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, scope: 'a' })), [
    { path: at('scope'), message: 'is not a known key', hint: 'did you mean "scopes"?' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, clientAuth: 'post' })), [{ path: at('clientAuth'), message: 'must be one of basic, body' }]);
});

test('the client ID and secret are { secret } values only', () => {
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, clientSecret: 's3cret' })), [
    { path: at('clientSecret'), message: 'must be { secret: NAME }', hint: 'secrets come from the platform, never from the config' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, clientId: 'abc' })), [
    { path: at('clientId'), message: 'must be { secret: NAME }', hint: 'secrets come from the platform, never from the config' },
  ]);
});

test('tokenUrl uses https, or http only on this machine, with no query, fragment or credentials', () => {
  for (const tokenUrl of ['http://localhost:8787/token', 'http://127.0.0.1/token', 'http://[::1]:9000/token', 'HTTPS://auth.example.com/t']) {
    assert.equal(validateConfig(withAuth({ ...oauth2, tokenUrl })).ok, true, tokenUrl);
  }
  const problem = (tokenUrl: string) => problemsOf(withAuth({ ...oauth2, tokenUrl }));
  const https = { message: 'must use https', hint: 'it carries the client secret; plain http is only for localhost' };
  assert.deepEqual(problem('http://auth.example.com/token'), [{ path: at('tokenUrl'), ...https }]);
  assert.deepEqual(problem('http://localhost.example.com/token'), [{ path: at('tokenUrl'), ...https }]);
  assert.deepEqual(problem('ftp://auth.example.com/token'), [{ path: at('tokenUrl'), ...https }]);
  assert.deepEqual(problem('auth.example.com/token'), [{ path: at('tokenUrl'), message: 'must be a URL', hint: 'such as https://auth.example.com/oauth/token' }]);
  assert.deepEqual(problem('https://auth.example.com/token?x=1'), [{ path: at('tokenUrl'), message: "can't have a query" }]);
  assert.deepEqual(problem('https://auth.example.com/token#x'), [{ path: at('tokenUrl'), message: "can't have a fragment" }]);
  assert.deepEqual(problem('https://u:p@auth.example.com/token'), [
    { path: at('tokenUrl'), message: "can't have a username or password", hint: 'use clientId and clientSecret' },
  ]);
});

test('scopes are a list of names without spaces, and audience is text', () => {
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, scopes: 'orders.read' })), [{ path: at('scopes'), message: 'must be a list' }]);
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, scopes: [] })), [{ path: at('scopes'), message: 'needs at least one scope' }]);
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, scopes: ['orders.read write'] })), [
    { path: at('scopes', 0), message: "can't hold spaces or quotes", hint: 'list each scope on its own' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, scopes: [''] })), [
    { path: at('scopes', 0), message: "can't hold spaces or quotes", hint: 'list each scope on its own' },
  ]);
  assert.deepEqual(problemsOf(withAuth({ ...oauth2, audience: '' })), [{ path: at('audience'), message: "can't be empty" }]);
});

test("oauth2-client-credentials sends authorization, so headers can't", () => {
  assert.deepEqual(problemsOf(withAuth(oauth2, { headers: { Authorization: 'x' } })), [
    { path: ['upstreams', 'api', 'headers', 'Authorization'], message: 'is sent by this upstream\'s auth', hint: 'remove it here, or remove auth' },
  ]);
});
