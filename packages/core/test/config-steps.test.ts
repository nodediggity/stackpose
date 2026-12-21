import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Step } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

const step = { upstream: 'api', path: '/me' };

function withSteps(steps: unknown): Record<string, unknown> {
  return {
    ...minimal(),
    upstreams: { api: { baseUrl: 'https://api.example.com' }, cms: { baseUrl: 'https://cms.example.com' } },
    routes: [{ path: '/home', steps, respond: null }],
  };
}

function withStep(changes: Record<string, unknown>): Record<string, unknown> {
  return withSteps({ user: { ...step, ...changes } });
}

function acceptedStep(changes: Record<string, unknown>): Step {
  const result = validateConfig(withStep(changes));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const read = result.config.routes[0]?.steps.user;
  assert.ok(read);
  return read;
}

const at = (...rest: (string | number)[]) => ['routes', 0, 'steps', 'user', ...rest];

test('a step needs an upstream and a path', () => {
  assert.deepEqual(problemsOf(withSteps({ user: {} })), [
    { path: at('upstream'), message: 'is required' },
    { path: at('path'), message: 'is required' },
  ]);
});

test('a step is named with letters, digits and underscores', () => {
  assert.ok(validateConfig(withSteps({ user_2: step, _draft: step, Recs: step })).ok);
  assert.deepEqual(problemsOf(withSteps({ '2fa': step, 'my-step': step })), [
    { path: ['routes', 0, 'steps', '2fa'], message: 'is not a valid step name', hint: 'use letters, digits and _, starting with a letter or _' },
    { path: ['routes', 0, 'steps', 'my-step'], message: 'is not a valid step name', hint: 'use letters, digits and _, starting with a letter or _' },
  ]);
});

test('request and env are reserved step names', () => {
  assert.deepEqual(problemsOf(withSteps({ request: step, env: step })), [
    { path: ['routes', 0, 'steps', 'request'], message: 'is a reserved name', hint: '${request} and ${env} mean the incoming request and the environment' },
    { path: ['routes', 0, 'steps', 'env'], message: 'is a reserved name', hint: '${request} and ${env} mean the incoming request and the environment' },
  ]);
});

test('a step names a declared upstream', () => {
  assert.equal(acceptedStep({ upstream: 'cms' }).upstream, 'cms');
  assert.deepEqual(problemsOf(withStep({ upstream: 'cmss' })), [
    { path: at('upstream'), message: 'must name an upstream', hint: 'did you mean "cms"?' },
  ]);
  assert.deepEqual(problemsOf(withStep({ upstream: 'payments' })), [
    { path: at('upstream'), message: 'must name an upstream', hint: 'expected one of api, cms' },
  ]);
});

test('a step path starts with a slash', () => {
  assert.equal(acceptedStep({ path: '/users/${request.params.id}' }).path, '/users/${request.params.id}');
  assert.deepEqual(problemsOf(withStep({ path: 'me' })), [{ path: at('path'), message: 'must start with "/"' }]);
});

test('a step method is one of six, and defaults to GET', () => {
  assert.equal(acceptedStep({}).method, 'GET');
  assert.equal(acceptedStep({ method: 'POST', body: {} }).method, 'POST');
  assert.deepEqual(problemsOf(withStep({ method: 'post' })), [
    { path: at('method'), message: 'must be one of GET, POST, PUT, PATCH, DELETE, HEAD', hint: 'did you mean "POST"?' },
  ]);
});

test('query values are strings, numbers or booleans', () => {
  const query = { userId: '${user.id}', limit: 3, fresh: true };
  assert.deepEqual(acceptedStep({ query }).query, query);
  assert.deepEqual(acceptedStep({ query: {} }).query, {});
  assert.deepEqual(problemsOf(withStep({ query: { ids: [1, 2], since: null } })), [
    { path: at('query', 'ids'), message: 'must be a string, a number, true or false' },
    { path: at('query', 'since'), message: 'must be a string, a number, true or false' },
  ]);
});

test('step headers map header names to strings', () => {
  assert.deepEqual(acceptedStep({ headers: { 'accept-language': 'en' } }).headers, { 'accept-language': 'en' });
  assert.deepEqual(problemsOf(withStep({ headers: { 'x-page': 2 } })), [
    { path: at('headers', 'x-page'), message: 'must be a string', hint: 'put it in quotes: "2"' },
  ]);
});

test('a body is any JSON value, but not with GET or HEAD', () => {
  assert.deepEqual(acceptedStep({ method: 'PATCH', body: { liked: true } }).body, { liked: true });
  assert.deepEqual(acceptedStep({ method: 'DELETE', body: null }).body, null);
  assert.deepEqual(problemsOf(withStep({ body: { liked: true } })), [{ path: at('body'), message: "can't be sent with GET" }]);
  assert.deepEqual(problemsOf(withStep({ method: 'HEAD', body: 'x' })), [{ path: at('body'), message: "can't be sent with HEAD" }]);
});

test('an unknown key in a step is a problem', () => {
  assert.deepEqual(problemsOf(withStep({ upstrem: 'api' })), [
    { path: at('upstrem'), message: 'is not a known key', hint: 'expected one of upstream, path, method, query, headers, body' },
  ]);
});
