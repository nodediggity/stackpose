import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

test('the smallest valid config is accepted as a frozen copy', () => {
  const input = minimal();
  const result = validateConfig(input);
  assert.ok(result.ok);
  assert.notEqual(result.config, input);
  assert.equal(result.config.version, 1);
  assert.ok(Object.isFrozen(result.config));
  assert.ok(Object.isFrozen(result.config.upstreams));
  assert.ok(Object.isFrozen(result.config.routes));
  assert.ok(Object.isFrozen(result.config.routes[0]));
});

test("a value that isn't a map gives one problem at the root", () => {
  for (const input of [null, undefined, 'stackpose', 1, [], [minimal()]]) {
    assert.deepEqual(problemsOf(input), [{ path: [], message: 'must be a map' }], String(input));
  }
});

test('version must be the number 1', () => {
  assert.deepEqual(problemsOf({ ...minimal(), version: '1' }), [{ path: ['version'], message: 'must be 1' }]);
  assert.deepEqual(problemsOf({ ...minimal(), version: 2 }), [{ path: ['version'], message: 'must be 1' }]);
  const { version: _, ...unversioned } = minimal();
  assert.deepEqual(problemsOf(unversioned), [{ path: ['version'], message: 'is required' }]);
});

test('upstreams needs at least one upstream', () => {
  assert.deepEqual(problemsOf({ ...minimal(), upstreams: {} }), [{ path: ['upstreams'], message: 'needs at least one upstream' }]);
  assert.deepEqual(problemsOf({ ...minimal(), upstreams: [] }), [{ path: ['upstreams'], message: 'must be a map' }]);
});

test('routes needs at least one route', () => {
  assert.deepEqual(problemsOf({ ...minimal(), routes: [] }), [{ path: ['routes'], message: 'needs at least one route' }]);
  assert.deepEqual(problemsOf({ ...minimal(), routes: {} }), [{ path: ['routes'], message: 'must be a list' }]);
});

test('every problem is reported, not just the first', () => {
  assert.deepEqual(problemsOf({ upstreams: {}, routes: 'none' }), [
    { path: ['version'], message: 'is required' },
    { path: ['upstreams'], message: 'needs at least one upstream' },
    { path: ['routes'], message: 'must be a list' },
  ]);
});

test('an unknown key is a problem that lists the known keys', () => {
  assert.deepEqual(problemsOf({ ...minimal(), cache: true }), [
    { path: ['cache'], message: 'is not a known key', hint: 'expected one of version, upstreams, routes, forwardHeaders, versionHeader, missingVersion, defaultVersion, openapi, tokens' },
  ]);
});

test('a near miss gets a "did you mean"', () => {
  const { version: _, routes, ...rest } = minimal();
  assert.deepEqual(problemsOf({ ...rest, versoin: 1, Routes: routes }), [
    { path: ['version'], message: 'is required' },
    { path: ['routes'], message: 'is required' },
    { path: ['versoin'], message: 'is not a known key', hint: 'did you mean "version"?' },
    { path: ['Routes'], message: 'is not a known key', hint: 'did you mean "routes"?' },
  ]);
});

test('a key that is already there is not suggested', () => {
  assert.deepEqual(problemsOf({ ...minimal(), version2: 2 }), [
    { path: ['version2'], message: 'is not a known key', hint: 'expected one of version, upstreams, routes, forwardHeaders, versionHeader, missingVersion, defaultVersion, openapi, tokens' },
  ]);
});

test('missing keys come first, then problems in the order the keys are written', () => {
  assert.deepEqual(problemsOf({ routes: [], extra: 1, upstreams: {} }), [
    { path: ['version'], message: 'is required' },
    { path: ['routes'], message: 'needs at least one route' },
    { path: ['extra'], message: 'is not a known key', hint: 'expected one of version, upstreams, routes, forwardHeaders, versionHeader, missingVersion, defaultVersion, openapi, tokens' },
    { path: ['upstreams'], message: 'needs at least one upstream' },
  ]);
});

test("keys named like JavaScript's built-ins are unknown keys, not a crash", () => {
  const valid = JSON.stringify(minimal()).slice(0, -1);
  const input = JSON.parse(`${valid},"toString":1,"__proto__":{"version":1}}`) as unknown;
  assert.deepEqual(problemsOf(input), [
    { path: ['toString'], message: 'is not a known key', hint: 'expected one of version, upstreams, routes, forwardHeaders, versionHeader, missingVersion, defaultVersion, openapi, tokens' },
    { path: ['__proto__'], message: 'is not a known key', hint: 'expected one of version, upstreams, routes, forwardHeaders, versionHeader, missingVersion, defaultVersion, openapi, tokens' },
  ]);
  const { version: _, ...unversioned } = minimal();
  assert.deepEqual(problemsOf(Object.assign(Object.create({ version: 1 }) as object, unversioned)), [{ path: ['version'], message: 'is required' }]);
});

test('a name such as __proto__ is kept as a name', () => {
  const input = JSON.parse(JSON.stringify(minimal()).replace('"upstreams":{', '"upstreams":{"__proto__":{"baseUrl":"https://a.example"},')) as unknown;
  const result = validateConfig(input);
  assert.ok(result.ok);
  assert.deepEqual(Object.keys(result.config.upstreams), ['__proto__', 'api']);
  assert.equal(Object.getPrototypeOf(result.config.upstreams), Object.prototype);
});
