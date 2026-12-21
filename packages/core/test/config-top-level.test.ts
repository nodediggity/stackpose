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
