import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shape, validateConfig } from '@stackpose/core';

// The starter project's route: posts may be omitted, and albums fall back to [].
const starter = {
  version: 1,
  upstreams: { placeholder: { baseUrl: 'https://jsonplaceholder.typicode.com', timeout: '3s' } },
  routes: [
    {
      path: '/users/:id/overview',
      steps: {
        user: { upstream: 'placeholder', path: '/users/${request.params.id}' },
        posts: { upstream: 'placeholder', path: '/posts', query: { userId: '${request.params.id}', _limit: 3 }, onError: 'omit' },
        albums: { upstream: 'placeholder', path: '/albums', query: { userId: '${user.id}' }, retry: { attempts: 1 }, onError: 'default', default: [] },
      },
      respond: {
        user: { id: '$user.id', name: '$user.name', email: '$user.email', company: '$user.company.name' },
        latestPosts: { $map: '$posts', to: { id: '$.id', title: '$.title' } },
        albums: { $map: '$albums', to: { title: '$.title' } },
      },
    },
  ],
};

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
