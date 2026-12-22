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
    responding({ name: '$user.name', first: '$feed.items[0]', id: '$request.params.id', lang: '$request.query.lang', posts: { $map: '$feed.items', to: { id: '$.id' } }, price: '$$5', $$ref: '#/a' }),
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

test('${...} in respond is a problem', () => {
  const hint = 'respond reads $paths such as $user.name; ${...} is for requests';
  assert.deepEqual(problemsOf(responding({ a: '${user.name}', b: 'Hi ${user.name}' })), [
    { path: at('a'), message: "can't use ${...}", hint },
    { path: at('b'), message: "can't use ${...}", hint },
  ]);
  assert.ok(validateConfig(responding({ a: '$${user.name}' })).ok);
});

test("$ and $.x outside a $map's to are problems", () => {
  const hint = "$ is the current item of a $map, read in its to";
  assert.deepEqual(problemsOf(responding({ a: '$', b: '$.id', c: { $map: '$.items', to: '$' } })), [
    { path: at('a'), message: "$ can only be read inside a $map's to", hint },
    { path: at('b'), message: "$.id can only be read inside a $map's to", hint },
    { path: at('c', '$map'), message: "$.items can only be read inside a $map's to", hint },
  ]);
  assert.ok(validateConfig(responding({ $map: '$feed.items', to: { id: '$.id', tags: { $map: '$.tags', to: '$' } } })).ok);
});

test('a $map takes a $path and a to, and nothing else', () => {
  assert.deepEqual(problemsOf(responding({ a: { $map: '$feed.items' }, b: { $map: '$feed.items', to: '$', as: 'x' }, c: { $map: 'feed.items', to: '$' }, d: { $map: 3, to: '$' }, e: { $map: '$$x', to: '$' } })), [
    { path: at('a', 'to'), message: 'is required', hint: 'to shapes each item, such as to: { id: $.id }' },
    { path: at('b', 'as'), message: 'is not a known key', hint: 'a $map takes only $map and to' },
    { path: at('c', '$map'), message: 'must be a $path', hint: 'such as $feed.items' },
    { path: at('d', '$map'), message: 'must be a $path', hint: 'such as $feed.items' },
    { path: at('e', '$map'), message: 'must be a $path', hint: 'such as $feed.items' },
  ]);
});

test('other keys starting with $ are problems, with "did you mean"', () => {
  assert.deepEqual(problemsOf(responding({ a: { $mpa: '$feed.items' }, b: { $ref: 1 }, c: { $count: '$feed.items' } })), [
    { path: at('a', '$mpa'), message: 'is not a known key', hint: 'did you mean "$map"?' },
    { path: at('b', '$ref'), message: 'is not a known key', hint: 'keys starting with $ are kept for $map; write $$ for a literal $' },
    { path: at('c', '$count'), message: 'is reserved for a later version', hint: 'keys starting with $ are kept for $map; write $$ for a literal $' },
  ]);
});

test('malformed paths in respond are problems', () => {
  const hint = 'write names joined by dots, with [n] for a list item, as in $feed.items[0].id';
  assert.deepEqual(problemsOf(responding({ a: '$user..id', b: '$', c: { $map: '$feed.items', to: '$.a..b' }, d: '$ user' })), [
    { path: at('a'), message: '$user..id is not a valid reference', hint },
    { path: at('b'), message: "$ can only be read inside a $map's to", hint: "$ is the current item of a $map, read in its to" },
    { path: at('c', 'to'), message: '$.a..b is not a valid reference', hint },
    { path: at('d'), message: '$ user is not a valid reference', hint },
  ]);
});
