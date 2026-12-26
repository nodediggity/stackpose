import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Config } from '@stackpose/core';
import { problemsOf } from './fixtures.ts';

const legacy = {
  steps: { user: { upstream: 'api', path: '/v2/me' }, feed: { upstream: 'api', path: '/feed' } },
  respond: { name: '$user.name', feed: '$feed' },
};

function config(versions: unknown, shared: unknown = { legacy }, route: Record<string, unknown> = {}): Record<string, unknown> {
  return { version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, shared, routes: [{ path: '/home', versions, ...route }] };
}

function accepted(input: unknown): Config {
  const result = validateConfig(input);
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

const at = (...rest: (string | number)[]) => ['routes', 0, 'versions', ...rest];

test('a version that extends a shared block gets its steps and respond, as if written out', () => {
  const extended = accepted(config([{ range: '>=1', extends: 'legacy' }]));
  const { shared: _, ...written } = config([{ range: '>=1', ...legacy }]);
  assert.deepEqual(extended, accepted(written));
  assert.equal('shared' in extended, false);
  assert.equal('extends' in (extended.routes[0]?.versions?.[0] ?? {}), false);
});

test("a version's own steps replace the block's by name, whole, and add new ones; its respond and example replace the block's", () => {
  const route = accepted(
    config([
      {
        range: '>=2',
        extends: 'legacy',
        steps: { user: { upstream: 'api', path: '/v3/me', timeout: '1s' }, badges: { upstream: 'api', path: '/badges' } },
        respond: { name: '$user.displayName', badges: '$badges' },
        example: { name: 'Ada', badges: [] },
      },
    ]),
  ).routes[0];
  const version = route?.versions?.[0];
  assert.deepEqual(Object.keys(version?.steps ?? {}), ['user', 'feed', 'badges']);
  assert.deepEqual(version?.steps.user, { upstream: 'api', path: '/v3/me', timeout: 1000, method: 'GET', parse: 'json', onError: 'fail', retry: { attempts: 0 } });
  assert.deepEqual(version?.respond, { name: '$user.displayName', badges: '$badges' });
  assert.deepEqual(version?.example, { name: 'Ada', badges: [] });
});

test('a block may hold only steps or only respond, so long as each version ends up with both', () => {
  const steps = { feed: { upstream: 'api', path: '/feed' } };
  accepted(config([{ range: '>=1', extends: 'calls', respond: '$feed' }], { calls: { steps } }));
  accepted(config([{ range: '>=1', extends: 'shape', steps }], { shape: { respond: '$feed' } }));
  assert.deepEqual(problemsOf(config([{ range: '>=1', extends: 'calls' }], { calls: { steps } })), [
    { path: at(0, 'extends'), message: 'respond is required', hint: 'shared.calls has no respond, so the version needs its own' },
  ]);
  assert.deepEqual(problemsOf(config([{ range: '>=1', respond: 1, extends: 'empty' }], { empty: {} })), [{ path: ['shared', 'empty'], message: 'needs steps or respond' }]);
});

test('extends must name a shared block', () => {
  assert.deepEqual(problemsOf(config([{ range: '>=1', extends: 'legasy' }])), [{ path: at(0, 'extends'), message: 'must name a shared block', hint: 'did you mean "legacy"?' }]);
  assert.deepEqual(problemsOf(config([{ range: '>=1', extends: 'other' }])), [{ path: at(0, 'extends'), message: 'must name a shared block', hint: 'expected one of legacy' }]);
  const { shared: _, ...unshared } = config([{ range: '>=1', extends: 'legacy' }]);
  assert.deepEqual(problemsOf(unshared), [{ path: at(0, 'extends'), message: 'must name a shared block', hint: 'add it under shared' }]);
  assert.deepEqual(problemsOf(config([{ range: '>=1', extends: 3 }])), [{ path: at(0, 'extends'), message: 'must be a string' }]);
});

test("only a version can extend a block, and a block can't extend another", () => {
  const plain = { version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, shared: { legacy }, routes: [{ path: '/home', extends: 'legacy' }] };
  assert.deepEqual(problemsOf(plain), [
    { path: ['routes', 0, 'extends'], message: 'is not a known key', hint: 'only a version can extend a shared block: put the route\'s steps in versions' },
    { path: ['routes', 0, 'steps'], message: 'is required' },
    { path: ['routes', 0, 'respond'], message: 'is required' },
    { path: ['shared', 'legacy'], message: "isn't used by any version", hint: 'remove it, or add extends: legacy to a version' },
  ]);
  assert.deepEqual(problemsOf(config([{ range: '>=1', extends: 'more' }], { legacy, more: { extends: 'legacy', respond: 1 } })), [
    { path: ['shared', 'more', 'extends'], message: 'is not a known key', hint: "a shared block can't extend another: copy what it needs" },
    { path: ['shared', 'legacy'], message: "isn't used by any version", hint: 'remove it, or add extends: legacy to a version' },
  ]);
});

test("a block no version uses is refused", () => {
  assert.deepEqual(problemsOf(config([{ range: '>=1', ...legacy }])), [{ path: ['shared', 'legacy'], message: "isn't used by any version", hint: 'remove it, or add extends: legacy to a version' }]);
});

test("a problem in a block's own steps is reported once, at the block, however many versions use it", () => {
  const broken = { steps: { user: { upstream: 'apx', path: '/me' } }, respond: '$user' };
  assert.deepEqual(problemsOf(config([{ range: '>=2', extends: 'broken' }, { range: '<2', extends: 'broken' }], { broken })), [
    { path: ['shared', 'broken', 'steps', 'user', 'upstream'], message: 'must name an upstream', hint: 'did you mean "api"?' },
  ]);
});

test("a problem that comes only from the route is reported at the version's extends, naming the block's step", () => {
  const byId = { steps: { user: { upstream: 'api', path: '/users/${request.params.id}' } }, respond: '$user' };
  const input = config([{ range: '>=2', extends: 'byId' }, { range: '<2', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user' }], { byId });
  assert.deepEqual(problemsOf(input), [
    { path: at(0, 'extends'), message: "shared.byId.steps.user.path: ${request.params.id} needs :id in the route's path", hint: "the route's path, /home, has no parameters" },
  ]);
  accepted({ ...input, routes: [{ ...(input.routes as Record<string, unknown>[])[0], path: '/users/:id' }] });
});

test("a version's own steps are still reported where they are written", () => {
  assert.deepEqual(problemsOf(config([{ range: '>=1', extends: 'legacy', steps: { user: { upstream: 'apx', path: '/me' } } }])), [
    { path: at(0, 'steps', 'user', 'upstream'), message: 'must name an upstream', hint: 'did you mean "api"?' },
  ]);
});

test('shared must be a map of blocks, and a block a map', () => {
  assert.deepEqual(problemsOf(config([{ range: '>=1', ...legacy }], [])), [{ path: ['shared'], message: 'must be a map' }]);
  assert.deepEqual(problemsOf(config([{ range: '>=1', extends: 'legacy' }], { legacy: 'x' })), [{ path: ['shared', 'legacy'], message: 'must be a map' }]);
});
