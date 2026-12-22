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
