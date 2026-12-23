import assert from 'node:assert/strict';
import { test } from 'node:test';
import { responseSchema, validateConfig } from '@stackpose/core';
import { problemsOf, routeOf } from './fixtures.ts';

function config(route: Record<string, unknown>): Record<string, unknown> {
  return { version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/home', ...route }] };
}

const steps = { user: { upstream: 'api', path: '/me' } };
const respond = { status: 'ok', name: '$user.name', total: { $count: '$user.items' }, items: { $map: '$user.items', to: { id: '$.id' } } };

test('a route keeps its example', () => {
  const example = { status: 'ok', name: 'Ada', total: 1, items: [{ id: 7 }] };
  const result = validateConfig(config({ steps, respond, example }));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  assert.deepEqual(routeOf(result.config).example, example);
});

test('the example fills in the types respond leaves open', () => {
  const example = { status: 'ok', name: 'Ada', total: 1, items: [{ id: 7 }] };
  const result = validateConfig(config({ steps, respond, example }));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  assert.deepEqual(responseSchema(routeOf(result.config)), {
    type: 'object',
    properties: {
      status: { type: 'string', const: 'ok' },
      name: { type: 'string' },
      total: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' } } } },
    },
    required: ['status'],
  });
});

test("an example's own objects and lists give their shape, with no key required", () => {
  const result = validateConfig(
    config({ steps, respond: { me: '$user', tags: '$user.tags', none: '$user.none' }, example: { me: { id: 1, ok: true, at: null, ratio: 0.5 }, tags: ['a'], none: [] } }),
  );
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  assert.deepEqual(responseSchema(routeOf(result.config)), {
    type: 'object',
    properties: {
      me: { type: 'object', properties: { id: { type: 'integer' }, ok: { type: 'boolean' }, at: { type: 'null' }, ratio: { type: 'number' } } },
      tags: { type: 'array', items: { type: 'string' } },
      none: { type: 'array', items: {} },
    },
  });
});

test('an example may leave out a key respond may not send, but not one it always sends', () => {
  assert.equal(validateConfig(config({ steps, respond, example: { status: 'ok' } })).ok, true);
  assert.deepEqual(problemsOf(config({ steps, respond, example: { name: 'Ada' } })), [
    { path: ['routes', 0, 'example'], message: 'leaves out "status", which respond always sends' },
  ]);
});

test('an example has only the keys respond sends', () => {
  assert.deepEqual(problemsOf(config({ steps, respond, example: { status: 'ok', nmae: 'Ada' } })), [
    { path: ['routes', 0, 'example', 'nmae'], message: "isn't sent by respond", hint: 'respond sends status, name, total, items' },
  ]);
  assert.deepEqual(problemsOf(config({ steps, respond, example: { status: 'ok', items: [{ id: 1, kind: 'x' }] } })), [
    { path: ['routes', 0, 'example', 'items', 0, 'kind'], message: "isn't sent by respond", hint: 'respond sends id' },
  ]);
});

test('an example matches the types respond is sure of', () => {
  assert.deepEqual(problemsOf(config({ steps, respond, example: 'ok' })), [{ path: ['routes', 0, 'example'], message: 'must be an object, as respond sends one' }]);
  assert.deepEqual(problemsOf(config({ steps, respond, example: { status: 'fine' } })), [
    { path: ['routes', 0, 'example', 'status'], message: 'must be "ok", as respond always sends it' },
  ]);
  assert.deepEqual(problemsOf(config({ steps, respond, example: { status: 'ok', total: 1.5 } })), [
    { path: ['routes', 0, 'example', 'total'], message: 'must be a whole number, as respond sends one' },
  ]);
  assert.deepEqual(problemsOf(config({ steps, respond, example: { status: 'ok', total: -1 } })), [
    { path: ['routes', 0, 'example', 'total'], message: "can't be below 0, as respond never sends less" },
  ]);
  assert.deepEqual(problemsOf(config({ steps, respond, example: { status: 'ok', items: {} } })), [
    { path: ['routes', 0, 'example', 'items'], message: 'must be a list, as respond sends one' },
  ]);
  assert.deepEqual(problemsOf(config({ steps, respond: { at: { $date: '$user.joined' }, n: { $number: '$user.n' } }, example: { at: 5, n: 'x' } })), [
    { path: ['routes', 0, 'example', 'at'], message: 'must be text, as respond sends text' },
    { path: ['routes', 0, 'example', 'n'], message: 'must be a number, as respond sends one' },
  ]);
  assert.deepEqual(problemsOf(config({ steps, respond: { pair: ['a', '$user.name'] }, example: { pair: ['a'] } })), [
    { path: ['routes', 0, 'example', 'pair'], message: 'must have 2 items, as respond sends 2' },
  ]);
});

test('null is allowed where respond can send null, and nowhere else', () => {
  const lists = { counts: { $map: '$user.lists', to: { $count: '$' } } };
  assert.equal(validateConfig(config({ steps, respond: lists, example: { counts: [1, null] } })).ok, true);
  assert.deepEqual(problemsOf(config({ steps, respond, example: { status: 'ok', total: null } })), [
    { path: ['routes', 0, 'example', 'total'], message: 'must be a whole number, as respond sends one' },
  ]);
});

test('a versioned route takes an example on each version, not on the route', () => {
  const version = { range: '*', steps, respond: { status: 'ok' } };
  assert.equal(validateConfig(config({ versions: [{ ...version, example: { status: 'ok' } }] })).ok, true);
  assert.deepEqual(problemsOf(config({ versions: [version], example: { status: 'ok' } })), [
    { path: ['routes', 0, 'example'], message: "can't be used with versions", hint: 'put example in each version' },
  ]);
  assert.deepEqual(problemsOf(config({ versions: [{ ...version, example: { status: 'no' } }] })), [
    { path: ['routes', 0, 'versions', 0, 'example', 'status'], message: 'must be "ok", as respond always sends it' },
  ]);
});

test('the example fills in list items that may be null', () => {
  const result = validateConfig(
    config({ steps, respond: { groups: { $map: '$user.groups', to: { $filter: '$.members', where: { active: true } } } }, example: { groups: [null, [{ name: 'Ada' }]] } }),
  );
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  assert.deepEqual(responseSchema(routeOf(result.config)), {
    type: 'object',
    properties: {
      groups: {
        type: 'array',
        items: { anyOf: [{ type: 'array', items: { type: 'object', properties: { name: { type: 'string' } } } }, { type: 'null' }] },
      },
    },
  });
});
