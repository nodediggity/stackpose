import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeTable, validateConfig, type Route } from '@stackpose/core';
import { minimal } from './fixtures.ts';

function table(...routes: [string, string?][]) {
  const step = { user: { upstream: 'api', path: '/me' } };
  const result = validateConfig({ ...minimal(), routes: routes.map(([path, method]) => ({ path, ...(method ? { method } : {}), steps: step, respond: 1 })) });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return routeTable(result.config.routes);
}

function matched(found: ReturnType<ReturnType<typeof table>['match']>): { path: string; method: string; params: Record<string, string> } {
  assert.equal(found.kind, 'route', JSON.stringify(found));
  const { route, params } = found as { route: Route; params: Record<string, string> };
  return { path: route.path, method: route.method, params: { ...params } };
}

test('a request matches the route with its method and path, reading the parameters', () => {
  const routes = table(['/'], ['/users/:id'], ['/users/:id/posts/:post'], ['/users/:id', 'POST']);
  assert.deepEqual(matched(routes.match('GET', '/')), { path: '/', method: 'GET', params: {} });
  assert.deepEqual(matched(routes.match('GET', '/users/7')), { path: '/users/:id', method: 'GET', params: { id: '7' } });
  assert.deepEqual(matched(routes.match('POST', '/users/7')), { path: '/users/:id', method: 'POST', params: { id: '7' } });
  assert.deepEqual(matched(routes.match('GET', '/users/7/posts/9')), { path: '/users/:id/posts/:post', method: 'GET', params: { id: '7', post: '9' } });
});

test('a trailing slash on the request is ignored', () => {
  const routes = table(['/'], ['/users/:id']);
  assert.deepEqual(matched(routes.match('GET', '/users/7/')).params, { id: '7' });
  assert.equal(matched(routes.match('GET', '/')).path, '/');
  assert.equal(routes.match('GET', '/users/7//').kind, 'not_found');
});

test('a literal segment beats a parameter, whatever the order routes are written in', () => {
  for (const routes of [table(['/users/:id'], ['/users/me']), table(['/users/me'], ['/users/:id'])]) {
    assert.equal(matched(routes.match('GET', '/users/me')).path, '/users/me');
    assert.equal(matched(routes.match('GET', '/users/you')).path, '/users/:id');
  }
  for (const routes of [table(['/:a/b'], ['/a/:b']), table(['/a/:b'], ['/:a/b'])]) {
    assert.equal(matched(routes.match('GET', '/a/b')).path, '/a/:b');
    assert.equal(matched(routes.match('GET', '/x/b')).path, '/:a/b');
  }
});

test('parameters are percent-decoded, and one that cannot be is an invalid request', () => {
  const routes = table(['/search/:term']);
  assert.deepEqual(matched(routes.match('GET', '/search/tea%20%26%20cake')).params, { term: 'tea & cake' });
  assert.deepEqual(matched(routes.match('GET', '/search/a%2Fb')).params, { term: 'a/b' });
  assert.deepEqual(routes.match('GET', '/search/%E0%A4%A'), { kind: 'invalid_path' });
});

test('a parameter matches one whole, non-empty segment', () => {
  const routes = table(['/users/:id']);
  assert.equal(routes.match('GET', '/users').kind, 'not_found');
  assert.equal(routes.match('GET', '/users//').kind, 'not_found');
  assert.equal(routes.match('GET', '/users/7/x').kind, 'not_found');
  assert.equal(routes.match('GET', '/Users/7').kind, 'not_found');
});

test('a known path with another method is not allowed, listing the methods it has', () => {
  const routes = table(['/users/:id'], ['/users/:id', 'DELETE'], ['/users/me', 'PUT'], ['/feed', 'POST']);
  assert.deepEqual(routes.match('PATCH', '/users/7'), { kind: 'method_not_allowed', allow: ['GET', 'DELETE', 'HEAD'] });
  assert.deepEqual(routes.match('POST', '/users/me'), { kind: 'method_not_allowed', allow: ['GET', 'PUT', 'DELETE', 'HEAD'] });
  assert.deepEqual(routes.match('GET', '/feed'), { kind: 'method_not_allowed', allow: ['POST'] });
  assert.deepEqual(routes.match('GET', '/nowhere'), { kind: 'not_found' });
});

test('HEAD runs the GET route unless the path has its own HEAD route', () => {
  assert.equal(matched(table(['/a']).match('HEAD', '/a')).method, 'GET');
  assert.equal(matched(table(['/a'], ['/a', 'HEAD']).match('HEAD', '/a')).method, 'HEAD');
  assert.deepEqual(table(['/a', 'POST']).match('HEAD', '/a'), { kind: 'method_not_allowed', allow: ['POST'] });
});
