import assert from 'node:assert/strict';
import { test } from 'node:test';
import { responseSchema, validateConfig, type Json } from '@stackpose/core';
import { routeOf } from './fixtures.ts';

function schemaOf(respond: Json, steps: Record<string, unknown> = { user: { upstream: 'api', path: '/me' } }, path = '/home/:id'): unknown {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path, steps, respond }] });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return responseSchema(routeOf(result.config));
}

test('literal values are always sent, with their own value', () => {
  assert.deepEqual(schemaOf({ status: 'ok', count: 3, ratio: 0.5, on: true, none: null, price: '$$5' }), {
    type: 'object',
    properties: {
      status: { type: 'string', const: 'ok' },
      count: { type: 'integer', const: 3 },
      ratio: { type: 'number', const: 0.5 },
      on: { type: 'boolean', const: true },
      none: { type: 'null' },
      price: { type: 'string', const: '$5' },
    },
    required: ['count', 'none', 'on', 'price', 'ratio', 'status'],
  });
});

test("a step's fields can hold anything and may be missing, so their keys aren't required", () => {
  assert.deepEqual(schemaOf({ name: '$user.name', me: '$user', nested: { id: '$user.id' } }), {
    type: 'object',
    properties: { name: {}, me: {}, nested: { type: 'object', properties: { id: {} } } },
    required: ['nested'],
  });
});

test('$$ keys lose one $', () => {
  assert.deepEqual(schemaOf({ $$ref: 'x' }), { type: 'object', properties: { $ref: { type: 'string', const: 'x' } }, required: ['$ref'] });
});

test('path parameters are always strings, query parameters strings that may be missing', () => {
  assert.deepEqual(schemaOf({ id: '$request.params.id', sort: '$request.query.sort' }), {
    type: 'object',
    properties: { id: { type: 'string' }, sort: { type: 'string' } },
    required: ['id'],
  });
});

test('a text step is a string, always there unless the step can be left out', () => {
  const steps = {
    page: { upstream: 'api', path: '/page', parse: 'text' },
    terms: { upstream: 'api', path: '/terms', parse: 'text', onError: 'omit' },
  };
  assert.deepEqual(schemaOf({ page: '$page', terms: '$terms' }, steps), {
    type: 'object',
    properties: { page: { type: 'string' }, terms: { type: 'string' } },
    required: ['page'],
  });
});

test('the shaping functions give their own types', () => {
  assert.deepEqual(
    schemaOf({
      total: { $count: '$user.items' },
      cents: { $minor: '$user.price' },
      score: { $number: '$user.score' },
      at: { $date: '$user.joined' },
      unread: { $filter: '$user.items', where: { read: false } },
      first: { $first: '$user.items' },
    }),
    {
      type: 'object',
      properties: {
        total: { type: 'integer', minimum: 0 },
        cents: { type: 'integer' },
        score: { type: 'number' },
        at: { type: 'string', format: 'date-time' },
        unread: { type: 'array', items: {} },
        first: {},
      },
    },
  );
});

test('$map gives a list of its shape, with items that may be null', () => {
  assert.deepEqual(schemaOf({ items: { $map: '$user.items', to: { id: '$.id', kind: 'item' } } }), {
    type: 'object',
    properties: {
      items: { type: 'array', items: { type: 'object', properties: { id: {}, kind: { type: 'string', const: 'item' } }, required: ['kind'] } },
    },
  });
  assert.deepEqual(schemaOf({ ids: { $map: '$user.items', to: '$.id' }, counts: { $map: '$user.lists', to: { $count: '$' } } }), {
    type: 'object',
    properties: {
      ids: { type: 'array', items: {} },
      counts: { type: 'array', items: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'null' }] } },
    },
  });
});

test('$first and $filter keep the item shape of a $map', () => {
  const to = { id: '$.id' };
  const item = { type: 'object', properties: { id: {} } };
  assert.deepEqual(
    schemaOf({
      hero: { $first: { $map: '$user.items', to } },
      kept: { $filter: { $map: '$user.items', to }, where: { id: 1 } },
    }),
    { type: 'object', properties: { hero: item, kept: { type: 'array', items: item } } },
  );
});

test('$first of a list whose items may be null gives the item, as a missing item is left out', () => {
  assert.deepEqual(schemaOf({ top: { $first: { $map: '$user.lists', to: { $count: '$' } } } }), {
    type: 'object',
    properties: { top: { type: 'integer', minimum: 0 } },
  });
});

test('a list written in respond keeps each place, null where a value is missing', () => {
  assert.deepEqual(schemaOf({ pair: ['a', '$user.name'] }), {
    type: 'object',
    properties: { pair: { type: 'array', prefixItems: [{ type: 'string', const: 'a' }, {}], minItems: 2, maxItems: 2 } },
    required: ['pair'],
  });
  assert.deepEqual(schemaOf('$request.params.id'), { type: 'string' });
});
