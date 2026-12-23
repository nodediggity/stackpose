import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Config } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

const v42 = { range: '>=4.2.0', steps: { user: { upstream: 'api', path: '/v3/me' } }, respond: { name: '$user.displayName' } };
const older = { range: '<4.2.0', steps: { user: { upstream: 'api', path: '/v2/me' } }, respond: { name: '$user.name' } };

function versioned(versions: unknown, top: Record<string, unknown> = {}, route: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...minimal(), ...top, routes: [{ path: '/home', versions, ...route }] };
}

function accepted(input: unknown): Config {
  const result = validateConfig(input);
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

const at = (...rest: (string | number)[]) => ['routes', 0, ...rest];

test('a route with versions is read as written, each version with its method defaults filled in', () => {
  const route = accepted(versioned([v42, older], {}, { timeout: '2s' })).routes[0];
  assert.deepEqual(route, {
    path: '/home',
    method: 'GET',
    timeout: 2000,
    versions: [
      { range: '>=4.2.0', steps: { user: { upstream: 'api', path: '/v3/me', method: 'GET', parse: 'json', onError: 'fail', retry: { attempts: 0 } } }, respond: { name: '$user.displayName' } },
      { range: '<4.2.0', steps: { user: { upstream: 'api', path: '/v2/me', method: 'GET', parse: 'json', onError: 'fail', retry: { attempts: 0 } } }, respond: { name: '$user.name' } },
    ],
  });
});

test('a route has steps and respond, or versions, never both', () => {
  assert.deepEqual(problemsOf(versioned([v42], {}, { steps: v42.steps, respond: null })), [
    { path: at('steps'), message: "can't be used with versions", hint: 'put steps and respond in each version' },
    { path: at('respond'), message: "can't be used with versions", hint: 'put steps and respond in each version' },
  ]);
  assert.deepEqual(problemsOf({ ...minimal(), routes: [{ path: '/home' }] }), [
    { path: at('steps'), message: 'is required' },
    { path: at('respond'), message: 'is required' },
  ]);
  assert.deepEqual(problemsOf(versioned([])), [{ path: at('versions'), message: 'needs at least one version' }]);
});

test('each version needs a range, steps and respond, and takes nothing else', () => {
  assert.deepEqual(problemsOf(versioned([{ range: '*' }])), [
    { path: at('versions', 0, 'steps'), message: 'is required' },
    { path: at('versions', 0, 'respond'), message: 'is required' },
  ]);
  assert.deepEqual(problemsOf(versioned([{ ...v42, timeout: '1s' }])), [
    { path: at('versions', 0, 'timeout'), message: 'is not a known key', hint: 'expected one of range, steps, respond, example' },
  ]);
  assert.deepEqual(problemsOf(versioned([{ ...v42, range: '1.2.3 - 2.0.0' }])), [
    { path: at('versions', 0, 'range'), message: "can't be a hyphen range", hint: 'write ">=1.2.3 <=2.0.0" instead' },
  ]);
  assert.deepEqual(problemsOf(versioned([{ ...v42, range: 4 }])), [
    { path: at('versions', 0, 'range'), message: 'must be a string', hint: 'put it in quotes: "4"' },
  ]);
});

test("each version's steps and respond are checked as a route's are, against the route's path and method", () => {
  const bad = { range: '*', steps: { user: { upstream: 'api', path: '/users/${request.params.id}' } }, respond: { name: '$usr.name' } };
  assert.deepEqual(problemsOf({ ...minimal(), routes: [{ path: '/users/:userId', versions: [bad] }] }), [
    { path: at('versions', 0, 'steps', 'user', 'path'), message: "${request.params.id} needs :id in the route's path", hint: "the route's parameters are userId" },
    { path: at('versions', 0, 'respond', 'name'), message: '$usr.name refers to unknown step "usr"', hint: 'did you mean "user"?' },
  ]);
  const writes = { range: '*', steps: { a: { upstream: 'api', path: '/a', method: 'POST' }, b: { upstream: 'api', path: '/b', method: 'PUT' } }, respond: null };
  assert.deepEqual(problemsOf(versioned([writes], {}, { method: 'POST' })), [
    { path: at('versions', 0, 'steps'), message: 'can have only one step that writes', hint: 'a and b use POST, PUT, PATCH or DELETE' },
  ]);
});

test('a range that matches no version, or that earlier ranges already cover, is refused', () => {
  assert.deepEqual(problemsOf(versioned([{ ...v42, range: '>5 <4' }])), [
    { path: at('versions', 0, 'range'), message: 'matches no version', hint: 'check that its lower end is below its upper end' },
  ]);
  assert.deepEqual(problemsOf(versioned([{ ...v42, range: '*' }, older])), [
    { path: at('versions', 1, 'range'), message: 'is never used: earlier ranges match every version it does', hint: 'move it above the ranges that cover it, or remove it' },
  ]);
  assert.deepEqual(problemsOf(versioned([{ ...v42, range: '>=4.5' }, { ...older, range: '<4.5' }, { ...v42, range: '4.x' }])), [
    { path: at('versions', 2, 'range'), message: 'is never used: earlier ranges match every version it does', hint: 'move it above the ranges that cover it, or remove it' },
  ]);
});

test('versionHeader, missingVersion and defaultVersion are read as written, and left out when not set', () => {
  const config = accepted(versioned([v42, older], { versionHeader: 'X-Client-Version', missingVersion: 'default', defaultVersion: '4.0' }));
  assert.deepEqual([config.versionHeader, config.missingVersion, config.defaultVersion], ['x-client-version', 'default', '4.0']);
  const plain = accepted(versioned([v42]));
  assert.equal('versionHeader' in plain || 'missingVersion' in plain || 'defaultVersion' in plain, false);
});

test('missingVersion: default needs a defaultVersion that every versioned route has a range for', () => {
  assert.deepEqual(problemsOf(versioned([v42, older], { missingVersion: 'default' })), [{ path: ['defaultVersion'], message: 'is required with missingVersion: default' }]);
  assert.deepEqual(problemsOf(versioned([v42, older], { defaultVersion: '4.0.0' })), [{ path: ['defaultVersion'], message: 'only applies with missingVersion: default' }]);
  assert.deepEqual(problemsOf(versioned([v42], { missingVersion: 'default', defaultVersion: '4.0.0' })), [
    { path: at('versions'), message: 'has no range for defaultVersion 4.0.0', hint: 'add a range that matches it, or change defaultVersion' },
  ]);
  assert.deepEqual(problemsOf(versioned([v42], { missingVersion: 'default', defaultVersion: 'latest' })), [
    { path: ['defaultVersion'], message: 'is not a version', hint: 'write 1 to 3 numbers, such as 4.2.0' },
  ]);
  assert.deepEqual(problemsOf(versioned([v42], { missingVersion: 'sometimes' })), [{ path: ['missingVersion'], message: 'must be one of reject, default' }]);
  assert.deepEqual(problemsOf(versioned([v42], { versionHeader: 'connection' })), [
    { path: ['versionHeader'], message: "can't be forwarded", hint: 'it belongs to one connection, so it is never forwarded' },
  ]);
});

test("each version's step headers can't repeat what the upstream's auth sends", () => {
  const input = versioned([{ range: '*', steps: { user: { upstream: 'api', path: '/me', headers: { Authorization: 'x' } } }, respond: null }]);
  (input.upstreams as Record<string, Record<string, unknown>>).api = { baseUrl: 'https://api.example.com', auth: { type: 'bearer', token: { secret: 'T' } } };
  assert.deepEqual(problemsOf(input), [
    { path: at('versions', 0, 'steps', 'user', 'headers', 'Authorization'), message: "is sent by the upstream's auth", hint: 'remove it here, or remove auth from upstreams.api' },
  ]);
});
