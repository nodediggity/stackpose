import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shape, validateConfig } from '@stackpose/core';
import { starter } from './fixtures.ts';

const user = { id: 1, name: 'Leanne', email: 'l@example.com', company: { name: 'Romaguera' }, phone: '1-770' };

function respondOf(): never {
  const result = validateConfig(starter);
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config.routes[0]?.respond as never;
}

test("the starter route's response carries only the fields the screen renders", () => {
  const posts = [{ id: 1, title: 'a', body: 'long' }];
  const albums = [{ id: 7, userId: 1, title: 'b' }];
  assert.deepEqual(shape(respondOf(), { request: { params: { id: '1' } }, user, posts, albums }), {
    ok: true,
    value: {
      user: { id: 1, name: 'Leanne', email: 'l@example.com', company: 'Romaguera' },
      latestPosts: [{ id: 1, title: 'a' }],
      albums: [{ title: 'b' }],
    },
  });
});

test('in the starter route, omitted posts are left out and the default albums are an empty list', () => {
  assert.deepEqual(shape(respondOf(), { request: { params: { id: '1' } }, user, albums: [] }), {
    ok: true,
    value: { user: { id: 1, name: 'Leanne', email: 'l@example.com', company: 'Romaguera' }, albums: [] },
  });
});
