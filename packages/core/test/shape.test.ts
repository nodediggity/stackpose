import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shape } from '@stackpose/core';

const values = {
  request: { params: { id: '42' }, query: { lang: 'en' } },
  user: { id: 9, name: 'Ada', company: { name: 'Analytical' }, nothing: null, tags: ['x', 'y'] },
  posts: [{ id: 1, title: 'One' }],
};

function shaped(respond: unknown): unknown {
  const result = shape(respond as never, values);
  assert.ok(result.ok, result.ok ? '' : result.error);
  return result.value;
}

test('numbers, booleans, null and plain strings are themselves', () => {
  assert.deepEqual(shaped({ n: 3, ok: true, none: null, text: 'hello', price: '5 $' }), { n: 3, ok: true, none: null, text: 'hello', price: '5 $' });
  assert.equal(shaped('hello'), 'hello');
  assert.equal(shaped(0), 0);
});

test('a $path reads a value, and maps and lists are shaped all the way down', () => {
  assert.deepEqual(
    shaped({
      user: { id: '$user.id', name: '$user.name', company: '$user.company.name' },
      first: '$user.tags[0]',
      posts: '$posts',
      both: ['$user.id', { lang: '$request.query.lang' }],
      id: '$request.params.id',
    }),
    { user: { id: 9, name: 'Ada', company: 'Analytical' }, first: 'x', posts: [{ id: 1, title: 'One' }], both: [9, { lang: 'en' }], id: '42' },
  );
  assert.deepEqual(shaped('$user.company'), { name: 'Analytical' });
});

test('a missing value is left out of a map and is null in a list', () => {
  assert.deepEqual(shaped({ a: '$user.missing', b: '$user.nothing', c: '$ghost.x', d: 1 }), { d: 1 });
  assert.deepEqual(shaped(['$user.missing', '$user.nothing', 1]), [null, null, 1]);
  assert.deepEqual(shaped({ inner: { a: '$user.missing' } }), { inner: {} });
});

test('references read own properties only', () => {
  assert.deepEqual(shaped({ a: '$user.__proto__', b: '$user.constructor', c: '$user.name.length', d: '$user.tags.length' }), {});
});

test('a respond with no value is reported', () => {
  for (const respond of ['$user.missing', '$user.nothing', '$ghost']) {
    assert.deepEqual(shape(respond, values), { ok: false, error: 'respond has no value' });
  }
});

test('$$ at the start of a string or a key writes a literal $', () => {
  assert.deepEqual(shaped({ price: '$$5', total: '$$$user.id', $$ref: '#/a', $$$$x: 1, cost: 'only $$5' }), {
    price: '$5',
    total: '$$user.id',
    $ref: '#/a',
    $$$x: 1,
    cost: 'only $$5',
  });
  assert.equal(shaped('$$'), '$');
});

const feed = {
  feed: {
    items: [
      { id: 1, title: 'One', tags: ['a'], author: { name: 'Ada' } },
      { id: 2, title: 'Two', tags: [], author: null },
    ],
    count: 2,
  },
};

function shapedFeed(respond: unknown): unknown {
  const result = shape(respond as never, feed);
  assert.ok(result.ok, result.ok ? '' : result.error);
  return result.value;
}

test('$map shapes each item of a list with to, where $ is the item and $.x a field of it', () => {
  assert.deepEqual(shapedFeed({ posts: { $map: '$feed.items', to: { id: '$.id', title: '$.title', by: '$.author.name', first: '$.tags[0]', count: '$feed.count' } } }), {
    posts: [
      { id: 1, title: 'One', by: 'Ada', first: 'a', count: 2 },
      { id: 2, title: 'Two', count: 2 },
    ],
  });
  assert.deepEqual(shapedFeed({ $map: '$feed.items', to: '$' }), feed.feed.items);
  assert.deepEqual(shapedFeed({ ids: { $map: '$feed.items', to: '$.id' }, authors: { $map: '$feed.items', to: '$.author' } }), {
    ids: [1, 2],
    authors: [{ name: 'Ada' }, null],
  });
  assert.deepEqual(shape({ $map: '$list', to: { v: '$' } }, { list: [null, 1] }), { ok: true, value: [{}, { v: 1 }] });
});

test('a nested $map sees its own item', () => {
  assert.deepEqual(shapedFeed({ $map: '$feed.items', to: { id: '$.id', tags: { $map: '$.tags', to: { tag: '$' } } } }), [
    { id: 1, tags: [{ tag: 'a' }] },
    { id: 2, tags: [] },
  ]);
});

test("$map over something that isn't a list leaves the field out", () => {
  assert.deepEqual(shapedFeed({ a: { $map: '$feed.count', to: '$' }, b: { $map: '$feed', to: '$' }, c: { $map: '$ghost.items', to: '$' }, d: 1 }), { d: 1 });
});

test('$user.tags.0 reads the first tag, in a respond, a $map item and a $filter where', () => {
  assert.deepEqual(shaped({ first: '$user.tags.0', second: '$user.tags.1', none: '$user.tags.2' }), { first: 'x', second: 'y' });
  assert.deepEqual(shape({ firsts: { $map: '$rows', to: '$.tags.0' } } as never, { rows: [{ tags: ['a'] }, { tags: [] }] }), { ok: true, value: { firsts: ['a', null] } });
  assert.deepEqual(shape({ hits: { $filter: '$rows', where: { 'tags.0': 'b' } } } as never, { rows: [{ tags: ['a'] }, { tags: ['b', 'c'] }] }), { ok: true, value: { hits: [{ tags: ['b', 'c'] }] } });
});
