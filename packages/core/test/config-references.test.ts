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

test('default is not read as a template', () => {
  const result = validateConfig({
    ...minimal(),
    routes: [
      {
        path: '/home',
        steps: { user: { upstream: 'api', path: '/me', onError: 'default', default: { name: '${ghost}' } } },
        respond: null,
      },
    ],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
});

function inRoute(route: Record<string, unknown>): Record<string, unknown> {
  return { ...minimal(), forwardHeaders: ['authorization'], routes: [{ path: '/home', respond: null, ...route }] };
}

test('a step may read the route parameters, query, headers and body of the request', () => {
  const result = validateConfig(
    inRoute({
      path: '/users/:id/posts/:slug',
      method: 'POST',
      steps: {
        save: {
          upstream: 'api',
          method: 'POST',
          path: '/users/${request.params.id}/${request.params.slug}',
          query: { lang: '${request.query.lang}' },
          headers: { authorization: '${request.headers.authorization}', 'x-key': '${env.API_KEY}' },
          body: { post: '${request.body}', title: '${request.body.post.title}' },
        },
      },
    }),
  );
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
});

test('a route parameter must be in the route\'s path, and the hint lists the ones there', () => {
  const step = (path: string) => ({ user: { upstream: 'api', path } });
  assert.deepEqual(problemsOf(inRoute({ path: '/users/:userId', steps: step('/users/${request.params.id}') })), [
    { path: at('user', 'path'), message: "${request.params.id} needs :id in the route's path", hint: "the route's parameters are userId" },
  ]);
  assert.deepEqual(problemsOf(inRoute({ path: '/home', steps: step('/users/${request.params.id}') })), [
    { path: at('user', 'path'), message: "${request.params.id} needs :id in the route's path", hint: 'the route\'s path, /home, has no parameters' },
  ]);
});

test('a reference to the request must name a part of it, and then one name', () => {
  const hint = 'expected request.params, request.query, request.headers or request.body';
  const step = { upstream: 'api', path: '/me', query: { a: '${request}', b: '${request.cookies.id}', c: '${request.query}', d: '${request.query.id.x}', e: '${request.headers[0]}' } };
  assert.deepEqual(problemsOf(inRoute({ steps: { user: step } })), [
    { path: at('user', 'query', 'a'), message: '${request} must name a part of the request', hint },
    { path: at('user', 'query', 'b'), message: '${request.cookies.id} reads an unknown part of the request', hint },
    { path: at('user', 'query', 'c'), message: '${request.query} must name one query parameter', hint: 'such as ${request.query.id}' },
    { path: at('user', 'query', 'd'), message: '${request.query.id.x} must name one query parameter', hint: 'such as ${request.query.id}' },
    { path: at('user', 'query', 'e'), message: '${request.headers[0]} must name one header', hint: 'such as ${request.headers.authorization}' },
  ]);
});

test('the request body cannot be read in a GET or HEAD route', () => {
  for (const method of ['GET', 'HEAD']) {
    assert.deepEqual(problemsOf(inRoute({ method, steps: { user: { upstream: 'api', path: '/users/${request.body.id}' } } })), [
      { path: at('user', 'path'), message: `\${request.body.id} can't be read in a ${method} route`, hint: `${method} requests have no body` },
    ]);
  }
});

test('env can be read only in headers, and must name one variable', () => {
  const hint = 'secrets go in headers, so they never appear in URLs, queries or bodies';
  const user = { upstream: 'api', method: 'POST', path: '/k/${env.KEY}', query: { k: '${env.KEY}' }, body: { k: '${env.KEY}' }, headers: { a: '${env}', b: '${env.A.B}' } };
  assert.deepEqual(problemsOf(inRoute({ method: 'POST', steps: { user } })), [
    { path: at('user', 'path'), message: '${env.KEY} can only be read in headers', hint },
    { path: at('user', 'query', 'k'), message: '${env.KEY} can only be read in headers', hint },
    { path: at('user', 'headers', 'a'), message: '${env} must name one variable', hint: 'such as ${env.API_KEY}' },
    { path: at('user', 'headers', 'b'), message: '${env.A.B} must name one variable', hint: 'such as ${env.API_KEY}' },
    { path: at('user', 'body', 'k'), message: '${env.KEY} can only be read in headers', hint },
  ]);
});

test("an upstream's headers may read env and the request's headers only", () => {
  const headers = { a: '${env.API_KEY}', b: '${request.headers.authorization}', c: '${user.token}', d: '${request.query.k}', e: '${request.params.id}', f: '${request.body.k}' };
  const hint = 'they apply to every route, so they read only env and request.headers; use a step\'s headers for the rest';
  const where = (name: string) => ['upstreams', 'api', 'headers', name];
  assert.deepEqual(problemsOf({ ...minimal(), forwardHeaders: ['authorization'], upstreams: { api: { baseUrl: 'https://api.example.com', headers } } }), [
    { path: where('c'), message: "${user.token} can't be read in an upstream's headers", hint },
    { path: where('d'), message: "${request.query.k} can't be read in an upstream's headers", hint },
    { path: where('e'), message: "${request.params.id} can't be read in an upstream's headers", hint },
    { path: where('f'), message: "${request.body.k} can't be read in an upstream's headers", hint },
  ]);
});

test("a step's path can't have . or .. segments", () => {
  const hint = 'write the path the upstream should receive, such as /users/me';
  const steps = Object.fromEntries(
    ['/a/../b', '/./a', '/a/..', '/a/%2E%2e/b', '/a/%2e', '/x/${user.id}/../y'].map((path, index) => [`s${index}`, { upstream: 'api', path }]),
  );
  steps.user = { upstream: 'api', path: '/me' };
  assert.deepEqual(
    problemsOf(inRoute({ steps })),
    [0, 1, 2, 3, 4, 5].map((index) => ({ path: at(`s${index}`, 'path'), message: 'has a "." or ".." segment', hint })),
  );
});

test("dots that aren't a whole segment, or are in the query, are fine in a step's path", () => {
  const paths = ['/files/a.b', '/v1.2/..x', '/a/.well-known', '/search?next=a/../b', '/page#a/../b', '/x/a${user.id}..', '/x/.${user.id}', '/x/${user.id}.json'];
  const steps = Object.fromEntries(paths.map((path, index) => [`s${index}`, { upstream: 'api', path }]));
  const result = validateConfig(inRoute({ steps: { ...steps, user: { upstream: 'api', path: '/me' } } }));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
});

test("a field of a text step can't be read, in a template, respond or a $map; the whole step can", () => {
  const route = (steps: Record<string, unknown>, respond: unknown) => ({ ...minimal(), routes: [{ path: '/home', steps, respond }] });
  const page = { upstream: 'api', path: '/terms', parse: 'text' };
  assert.deepEqual(
    problemsOf(
      route(
        { page, next: { upstream: 'api', path: '/after/${page.id}', query: { all: '${page}' } } },
        { title: '$page.title', whole: '$page', items: { $map: '$page.items', to: '$.id' }, first: { $first: '$page[0]' } },
      ),
    ),
    [
      { path: at('next', 'path'), message: '${page.id} reads a field of page, which is read as text', hint: 'read the whole step as ${page}, or remove parse: text' },
      { path: ['routes', 0, 'respond', 'title'], message: '$page.title reads a field of page, which is read as text', hint: 'read the whole step as $page, or remove parse: text' },
      { path: ['routes', 0, 'respond', 'items', '$map'], message: '$page.items reads a field of page, which is read as text', hint: 'read the whole step as $page, or remove parse: text' },
      { path: ['routes', 0, 'respond', 'first', '$first'], message: '$page[0] reads a field of page, which is read as text', hint: 'read the whole step as $page, or remove parse: text' },
    ],
  );
  assert.equal(validateConfig(route({ page }, { text: '$page' })).ok, true);
});
