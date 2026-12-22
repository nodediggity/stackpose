import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shape } from '@stackpose/core';

const values = {
  feed: { items: [{ id: 1 }, { id: 2 }, { id: 3 }], empty: [], nulls: [null, 1], title: 'Feed', count: 3, info: { a: 1 }, nothing: null },
};

function shaped(respond: unknown): unknown {
  const result = shape(respond as never, values);
  assert.ok(result.ok, result.ok ? '' : result.error);
  return result.value;
}

test('$first and $count read lists, and give no value otherwise', () => {
  assert.deepEqual(shaped({ hero: { $first: '$feed.items' }, total: { $count: '$feed.items' } }), { hero: { id: 1 }, total: 3 });
  assert.deepEqual(shaped({ hero: { $first: '$feed.empty' }, total: { $count: '$feed.empty' } }), { total: 0 });
  assert.deepEqual(shaped({ hero: { $first: '$feed.nulls' }, total: { $count: '$feed.nulls' } }), { total: 2 });
  for (const input of ['$feed.title', '$feed.count', '$feed.info', '$feed.nothing', '$feed.missing']) {
    assert.deepEqual(shaped({ hero: { $first: input }, total: { $count: input }, keep: 1 }), { keep: 1 }, input);
  }
});

test('a function with no value is left out of a map and is null in a list', () => {
  assert.deepEqual(shaped({ list: [{ $first: '$feed.empty' }, { $count: '$feed.items' }] }), { list: [null, 3] });
});
