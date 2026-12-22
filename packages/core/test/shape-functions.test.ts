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

test('$filter keeps the items whose fields equal where', () => {
  const inbox = {
    items: [
      { id: 1, read: false, author: { verified: true }, tag: null },
      { id: 2, read: true, author: { verified: true } },
      { id: 3, read: false, author: { verified: false } },
      'not a map',
      null,
      { id: 4, read: 'false', author: { verified: true }, tag: null },
    ],
  };
  const filtered = (where: unknown, input: unknown = '$inbox.items'): unknown => {
    const result = shape({ out: { $filter: input, where } } as never, { inbox });
    assert.ok(result.ok);
    return (result.value as { out?: unknown }).out;
  };
  assert.deepEqual(filtered({ read: false }), [inbox.items[0], inbox.items[2]]);
  assert.deepEqual(filtered({ read: false, 'author.verified': true }), [inbox.items[0]]);
  assert.deepEqual(filtered({ tag: null }), [inbox.items[0], inbox.items[5]]);
  assert.deepEqual(filtered({ read: 'nope' }), []);
  assert.deepEqual(filtered({ 'missing.field': 1 }), []);
  assert.equal(filtered({ read: false }, '$inbox'), undefined);
  assert.equal(filtered({ read: false }, '$inbox.missing'), undefined);
});

test('functions take $.x inside a $map, and other functions', () => {
  const data = { feeds: [{ items: [{ read: false }, { read: true }, { read: false }] }, { items: [] }] };
  const result = shape({ unread: { $map: '$data.feeds', to: { $count: { $filter: '$.items', where: { read: false } } } } } as never, { data });
  assert.ok(result.ok);
  assert.deepEqual(result.value, { unread: [2, 0] });
});
