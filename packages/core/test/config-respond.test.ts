import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

function responding(respond: unknown, path = '/users/:id'): Record<string, unknown> {
  return {
    ...minimal(),
    forwardHeaders: ['authorization'],
    routes: [{ path, method: 'GET', steps: { user: { upstream: 'api', path: '/me' }, feed: { upstream: 'api', path: '/feed' } }, respond }],
  };
}

const at = (...rest: (string | number)[]) => ['routes', 0, 'respond', ...rest];

test('respond may read the steps in its route, route parameters and the query', () => {
  const result = validateConfig(
    responding({ name: '$user.name', first: '$feed.items[0]', id: '$request.params.id', lang: '$request.query.lang', posts: { $map: '$feed.items', to: { id: '$.id' } }, price: '$$5' }),
  );
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
});

test('a reference to a step not in the route is a problem, with "did you mean"', () => {
  assert.deepEqual(problemsOf(responding({ a: '$usr.name', b: ['$ghost'], c: { $map: '$fed.items', to: '$' } })), [
    { path: at('a'), message: '$usr.name refers to unknown step "usr"', hint: 'did you mean "user"?' },
    { path: at('b', 0), message: '$ghost refers to unknown step "ghost"', hint: 'the steps in this route are user and feed' },
    { path: at('c', '$map'), message: '$fed.items refers to unknown step "fed"', hint: 'did you mean "feed"?' },
  ]);
});

test('a route parameter in respond must be in the route\'s path', () => {
  assert.deepEqual(problemsOf(responding({ id: '$request.params.slug' })), [
    { path: at('id'), message: "$request.params.slug needs :slug in the route's path", hint: "the route's parameters are id" },
  ]);
});

test('respond cannot read env, request headers or the request body', () => {
  assert.deepEqual(problemsOf(responding({ key: '$env.API_KEY', token: '$request.headers.authorization', echo: '$request.body.text', all: '$request', odd: '$request.cookies.id' })), [
    { path: at('key'), message: "$env.API_KEY can't be read in respond", hint: 'the response goes to the app, so it never carries secrets' },
    { path: at('token'), message: "$request.headers.authorization can't be read in respond", hint: "the response goes to the app, so it never carries the caller's credentials" },
    { path: at('echo'), message: "$request.body.text can't be read in respond", hint: 'respond returns what the upstreams said, from the steps' },
    { path: at('all'), message: '$request must name a part of the request', hint: 'expected request.params or request.query' },
    { path: at('odd'), message: '$request.cookies.id reads an unknown part of the request', hint: 'expected request.params or request.query' },
  ]);
});

test('the request query and route parameters in respond must name one', () => {
  assert.deepEqual(problemsOf(responding({ q: '$request.query', p: '$request.params.id.x' })), [
    { path: at('q'), message: '$request.query must name one query parameter', hint: 'such as $request.query.id' },
    { path: at('p'), message: '$request.params.id.x must name one route parameter', hint: 'such as $request.params.id' },
  ]);
});
