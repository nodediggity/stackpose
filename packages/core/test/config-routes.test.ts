import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Route } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

const route = { path: '/home', steps: { user: { upstream: 'api', path: '/me' } }, respond: { name: '$user.name' } };

function withRoute(changes: Record<string, unknown>): Record<string, unknown> {
  return { ...minimal(), routes: [{ ...route, ...changes }] };
}

function acceptedRoute(changes: Record<string, unknown>): Route {
  const result = validateConfig(withRoute(changes));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const [first] = result.config.routes;
  assert.ok(first);
  return first;
}

const at = (...rest: (string | number)[]) => ['routes', 0, ...rest];

test('a route needs a path, steps and respond', () => {
  assert.deepEqual(problemsOf({ ...minimal(), routes: [{}] }), [
    { path: at('path'), message: 'is required' },
    { path: at('steps'), message: 'is required' },
    { path: at('respond'), message: 'is required' },
  ]);
});

test('a route path starts with a slash', () => {
  assert.deepEqual(problemsOf(withRoute({ path: 'home' })), [{ path: at('path'), message: 'must start with "/"' }]);
  assert.deepEqual(problemsOf(withRoute({ path: 7 })), [{ path: at('path'), message: 'must be a string' }]);
});

test('a route method is one of six, and defaults to GET', () => {
  assert.equal(acceptedRoute({}).method, 'GET');
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const) assert.equal(acceptedRoute({ method }).method, method);
  assert.deepEqual(problemsOf(withRoute({ method: 'OPTIONS' })), [
    { path: at('method'), message: 'must be one of GET, POST, PUT, PATCH, DELETE, HEAD' },
  ]);
  assert.deepEqual(problemsOf(withRoute({ method: 'get' })), [
    { path: at('method'), message: 'must be one of GET, POST, PUT, PATCH, DELETE, HEAD', hint: 'did you mean "GET"?' },
  ]);
});

test('a route needs at least one step', () => {
  assert.deepEqual(problemsOf(withRoute({ steps: {} })), [{ path: at('steps'), message: 'needs at least one step' }]);
  assert.deepEqual(problemsOf(withRoute({ steps: [] })), [{ path: at('steps'), message: 'must be a map' }]);
});

test('respond may be any JSON value, copied and frozen', () => {
  const respond = { user: { name: '$user.name', tags: ['a', 1, true, null] }, count: 2.5 };
  const read = acceptedRoute({ respond }).respond;
  assert.deepEqual(read, respond);
  assert.ok(Object.isFrozen(read));
  assert.equal(acceptedRoute({ respond: null }).respond, null);
  assert.equal(acceptedRoute({ respond: '$user' }).respond, '$user');
});

test("respond can't hold values JSON can't", () => {
  for (const respond of [{ total: Infinity }, { when: new Date(0) }, [Number.NaN], { list: [1, undefined] }]) {
    assert.deepEqual(
      problemsOf(withRoute({ respond })),
      [{ path: at('respond'), message: 'must be JSON: text, numbers, true, false, null, lists and maps' }],
      JSON.stringify(respond),
    );
  }
});

test('an unknown key in a route is a problem', () => {
  assert.deepEqual(problemsOf(withRoute({ response: {} })), [
    { path: at('response'), message: 'is not a known key', hint: 'expected one of path, method, steps, respond, example, versions, timeout, cache, token' },
  ]);
});

test('respond may be built from maps without a prototype, as some parsers make them', () => {
  const respond = Object.assign(Object.create(null) as object, { name: '$user.name' });
  assert.deepEqual({ ...(acceptedRoute({ respond }).respond as object) }, { name: '$user.name' });
});

test('a respond that refers to itself, as a YAML alias can, is a problem, not a crash', () => {
  const respond: Record<string, unknown> = { name: '$user.name' };
  respond.self = { again: respond };
  assert.deepEqual(problemsOf(withRoute({ respond })), [
    { path: at('respond'), message: 'must be JSON: text, numbers, true, false, null, lists and maps' },
  ]);
});

test('a respond that uses the same value twice, as a YAML alias can, is fine', () => {
  const shared = { id: '$user.id' };
  assert.deepEqual(acceptedRoute({ respond: { owner: shared, author: shared } }).respond, { owner: shared, author: shared });
});

test("a route's timeout, its budget, is a duration and is left out when not written", () => {
  assert.equal(acceptedRoute({ timeout: '2s' }).timeout, 2000);
  assert.equal(acceptedRoute({ timeout: 1500 }).timeout, 1500);
  assert.equal(acceptedRoute({}).timeout, undefined);
  assert.deepEqual(problemsOf(withRoute({ timeout: '0s' })), [
    { path: at('timeout'), message: 'must be a duration of at least 1ms', hint: 'try "800ms" or "2s"' },
  ]);
});

test('a route path is literal segments and :parameters', () => {
  for (const path of ['/', '/home', '/users/:id', '/users/:user_id/posts/:post2', '/feed.json', '/a-b/c_d/~e']) {
    assert.equal(acceptedRoute({ path, respond: 1 }).path, path);
  }
});

test('a route path with an empty, dot or trailing segment is a problem', () => {
  const problem = (path: string) => problemsOf(withRoute({ path }));
  assert.deepEqual(problem('/a//b'), [{ path: at('path'), message: 'has an empty segment' }]);
  assert.deepEqual(problem('/a/'), [{ path: at('path'), message: 'can\'t end with "/"', hint: 'a request with a trailing / still matches /a' }]);
  assert.deepEqual(problem('/a/../b'), [{ path: at('path'), message: 'has a "." or ".." segment' }]);
  assert.deepEqual(problem('/./a'), [{ path: at('path'), message: 'has a "." or ".." segment' }]);
  assert.deepEqual(problem('/a?b=1'), [{ path: at('path'), message: "can't hold ? or #", hint: 'templates read the query through ${request.query.name}' }]);
  assert.deepEqual(problem('/a#b'), [{ path: at('path'), message: "can't hold ? or #", hint: 'templates read the query through ${request.query.name}' }]);
});

test('a route parameter is a whole segment with a valid, unrepeated name', () => {
  const problem = (path: string) => problemsOf(withRoute({ path }));
  const hint = 'use letters, digits and _, starting with a letter or _';
  assert.deepEqual(problem('/users/:'), [{ path: at('path'), message: 'has a parameter with no name', hint }]);
  assert.deepEqual(problem('/users/:1d'), [{ path: at('path'), message: 'has an invalid parameter ":1d"', hint }]);
  assert.deepEqual(problem('/users/:id-x'), [{ path: at('path'), message: 'has an invalid parameter ":id-x"', hint }]);
  assert.deepEqual(problem('/users-:id'), [
    { path: at('path'), message: 'mixes text and a parameter in "users-:id"', hint: 'a parameter takes a whole segment, as in /users/:id' },
  ]);
  assert.deepEqual(problem('/a/:id/b/:id'), [{ path: at('path'), message: 'repeats the parameter ":id"' }]);
});

test('paths under /__stackpose are kept for stackpose', () => {
  for (const path of ['/__stackpose', '/__stackpose/health', '/__stackpose/x/:id']) {
    assert.deepEqual(problemsOf(withRoute({ path })), [
      { path: at('path'), message: 'is kept for stackpose', hint: 'stackpose answers paths under /__stackpose itself' },
    ]);
  }
  assert.equal(acceptedRoute({ path: '/__stackposed', respond: 1 }).path, '/__stackposed');
});

test('two routes with the same method and the same shape of path are a problem', () => {
  const config = (...shapes: [string, string?][]) => ({ ...minimal(), routes: shapes.map(([path, method]) => ({ ...route, path, ...(method ? { method } : {}) })) });
  const routes = (...shapes: [string, string?][]) => problemsOf(config(...shapes));
  const hint = 'give one a different method or path';
  assert.deepEqual(routes(['/a/:id'], ['/b'], ['/a/:x']), [
    { path: ['routes', 2, 'path'], message: 'matches the same requests as routes[0]', hint },
  ]);
  assert.deepEqual(routes(['/a'], ['/a', 'GET']), [{ path: ['routes', 1, 'path'], message: 'matches the same requests as routes[0]', hint }]);
  assert.equal(validateConfig(config(['/a/:id'], ['/a/:id', 'POST'], ['/a/me'], ['/a/:id/b'], ['/a', 'HEAD'], ['/a'])).ok, true);
});
