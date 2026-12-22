import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

function withSteps(steps: Record<string, unknown>): Record<string, unknown> {
  return { ...minimal(), routes: [{ path: '/home', steps, respond: null }] };
}

const at = (...rest: (string | number)[]) => ['routes', 0, 'steps', ...rest];

test("a step's templates may read the other steps in its route", () => {
  const result = validateConfig(
    withSteps({
      user: { upstream: 'api', path: '/me' },
      feed: {
        upstream: 'api',
        path: '/users/${user.id}/feed',
        query: { since: '${user.lastSeen}', limit: 20 },
        headers: { 'x-user': '${user.id}' },
      },
      like: { upstream: 'api', method: 'POST', path: '/likes', body: { post: '${feed.items[0].id}' } },
    }),
  );
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
});

test('a reference to a step not in the route is a problem, with "did you mean"', () => {
  assert.deepEqual(
    problemsOf(
      withSteps({
        user: { upstream: 'api', path: '/me' },
        feed: { upstream: 'api', path: '/feed/${usr.id}', query: { q: '${ghost.term}' } },
      }),
    ),
    [
      { path: at('feed', 'path'), message: '${usr.id} refers to unknown step "usr"', hint: 'did you mean "user"?' },
      { path: at('feed', 'query', 'q'), message: '${ghost.term} refers to unknown step "ghost"', hint: 'the steps in this route are user and feed' },
    ],
  );
});

test('a malformed reference is reported where it is written', () => {
  assert.deepEqual(problemsOf(withSteps({ user: { upstream: 'api', path: '/users/${user.id', headers: { 'x-a': '${}' } } })), [
    { path: at('user', 'path'), message: '${user.id is not closed', hint: 'add "}" after the reference' },
    { path: at('user', 'headers', 'x-a'), message: '${} is an empty reference', hint: 'write a reference such as ${request.params.id}' },
  ]);
});

test("references deep in a step's body are reported at their path", () => {
  const body = { items: [{ id: 1 }, { name: 'x ${ghost.name}' }], note: '${ghost}' };
  assert.deepEqual(problemsOf(withSteps({ user: { upstream: 'api', method: 'POST', path: '/users', body } })), [
    {
      path: at('user', 'body', 'items', 1, 'name'),
      message: '${ghost.name} refers to unknown step "ghost"',
      hint: 'the steps in this route are user',
    },
    { path: at('user', 'body', 'note'), message: '${ghost} refers to unknown step "ghost"', hint: 'the steps in this route are user' },
  ]);
});

test('respond and default are not read as templates', () => {
  const result = validateConfig({
    ...minimal(),
    routes: [
      {
        path: '/home',
        steps: { user: { upstream: 'api', path: '/me', onError: 'default', default: { name: '${ghost}' } } },
        respond: { title: '${ghost}' },
      },
    ],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
});
