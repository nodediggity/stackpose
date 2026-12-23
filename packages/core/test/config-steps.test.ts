import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Step } from '@stackpose/core';
import { minimal, problemsOf, routeOf } from './fixtures.ts';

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
  const read = routeOf(result.config).steps.user;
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

test("total is kept for the route's time in Server-Timing", () => {
  assert.deepEqual(problemsOf(withSteps({ total: step })), [
    { path: ['routes', 0, 'steps', 'total'], message: 'is kept for stackpose', hint: 'Server-Timing gives the route\'s whole time as "total"' },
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
  assert.equal(acceptedStep({ path: '/users/${request.query.id}' }).path, '/users/${request.query.id}');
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
  const query = { userId: '${request.query.user}', limit: 3, fresh: true };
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
    { path: at('upstrem'), message: 'is not a known key', hint: 'expected one of upstream, path, method, query, headers, body, parse, onError, default, timeout, retry' },
  ]);
});

test('parse is json or text, and defaults to json', () => {
  assert.equal(acceptedStep({}).parse, 'json');
  assert.equal(acceptedStep({ parse: 'text' }).parse, 'text');
  assert.deepEqual(problemsOf(withStep({ parse: 'html' })), [{ path: at('parse'), message: 'must be one of json, text' }]);
});

test('onError is fail, omit, default or partial, and defaults to fail', () => {
  assert.equal(acceptedStep({}).onError, 'fail');
  assert.equal(acceptedStep({ onError: 'omit' }).onError, 'omit');
  assert.equal(acceptedStep({ onError: 'partial' }).onError, 'partial');
  assert.deepEqual(problemsOf(withStep({ onError: 'ignore' })), [{ path: at('onError'), message: 'must be one of fail, omit, default, partial' }]);
});

test('default is required with onError: default, and may be any JSON value', () => {
  assert.deepEqual(acceptedStep({ onError: 'default', default: [] }).default, []);
  assert.equal(acceptedStep({ onError: 'default', default: null }).default, null);
  assert.deepEqual(problemsOf(withStep({ onError: 'default' })), [{ path: at('default'), message: 'is required with onError: default' }]);
});

test('default without onError: default is a problem, since it would do nothing', () => {
  assert.deepEqual(problemsOf(withStep({ default: [] })), [{ path: at('default'), message: 'only applies with onError: default' }]);
  assert.deepEqual(problemsOf(withStep({ onError: 'omit', default: [] })), [{ path: at('default'), message: 'only applies with onError: default' }]);
});

test('a step timeout is a duration', () => {
  assert.equal(acceptedStep({ timeout: '800ms' }).timeout, 800);
  assert.equal(acceptedStep({}).timeout, undefined);
  assert.deepEqual(problemsOf(withStep({ timeout: 'soon' })), [
    { path: at('timeout'), message: 'must be a duration of at least 1ms', hint: 'try "800ms" or "2s"' },
  ]);
});

test('retry attempts are a whole number from 0 to 5, and default to 0', () => {
  assert.deepEqual(acceptedStep({}).retry, { attempts: 0 });
  assert.deepEqual(acceptedStep({ retry: { attempts: 5 } }).retry, { attempts: 5 });
  assert.deepEqual(acceptedStep({ retry: {} }).retry, { attempts: 0 });
  for (const attempts of [-1, 6, 1.5, '2']) {
    assert.deepEqual(problemsOf(withStep({ retry: { attempts } })), [{ path: at('retry', 'attempts'), message: 'must be a whole number from 0 to 5' }], String(attempts));
  }
  assert.deepEqual(problemsOf(withStep({ retry: 2 })), [{ path: at('retry'), message: 'must be a map' }]);
});

test("the design's retries and needs get their own hints", () => {
  assert.deepEqual(problemsOf(withStep({ retries: 2, needs: ['user'] })), [
    { path: at('retries'), message: 'is not a known key', hint: 'use "retry: { attempts: 2 }"' },
    { path: at('needs'), message: 'is not a known key', hint: 'steps run after the steps their ${...} references name, so needs is not used' },
  ]);
});

test('a route can have at most 20 steps', () => {
  const steps = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`s${i + 1}`, step]));
  assert.ok(validateConfig(withSteps(steps(20))).ok);
  assert.deepEqual(problemsOf(withSteps(steps(21))), [
    { path: ['routes', 0, 'steps'], message: 'has 21 steps', hint: 'a route can have at most 20' },
  ]);
});

test('a route with too many steps still reports the problems inside them', () => {
  const steps = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`s${i + 1}`, step]));
  assert.deepEqual(problemsOf(withSteps({ ...steps, s1: { upstream: 'api' } })), [
    { path: ['routes', 0, 'steps'], message: 'has 21 steps', hint: 'a route can have at most 20' },
    { path: ['routes', 0, 'steps', 's1', 'path'], message: 'is required' },
  ]);
});
