import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dependencies, validateConfig, type RouteSteps } from '@stackpose/core';
import { routeOf } from './fixtures.ts';

function route(steps: Record<string, unknown>, respond: unknown = { ok: true }): RouteSteps {
  const result = validateConfig({
    version: 1,
    forwardHeaders: ['authorization'],
    upstreams: { api: { baseUrl: 'https://api.example.com', headers: { 'x-key': '${env.KEY}' } } },
    routes: [{ path: '/things/:id', method: 'POST', steps, respond }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return routeOf(result.config);
}

test("a step depends on the steps its path, query, headers and body read", () => {
  const plan = dependencies(
    route({
      user: { upstream: 'api', path: '/me' },
      team: { upstream: 'api', path: '/teams' },
      org: { upstream: 'api', path: '/orgs' },
      flags: { upstream: 'api', path: '/flags' },
      byPath: { upstream: 'api', path: '/users/${user.id}' },
      byQuery: { upstream: 'api', path: '/search', query: { team: '${team.id}', size: 3 } },
      byHeader: { upstream: 'api', path: '/x', headers: { 'x-org': 'org ${org.slug}' } },
      byBody: { upstream: 'api', path: '/y', method: 'POST', body: { ids: ['${flags.list[0]}', { deep: '${user.id}' }] } },
      everything: {
        upstream: 'api',
        path: '/z/${byPath.id}/${byPath.other}',
        query: { a: '${byQuery.a}' },
        headers: { b: '${byHeader.b}' },
      },
    }),
  );
  assert.deepEqual(plan, {
    user: [],
    team: [],
    org: [],
    flags: [],
    byPath: ['user'],
    byQuery: ['team'],
    byHeader: ['org'],
    byBody: ['user', 'flags'],
    everything: ['byPath', 'byQuery', 'byHeader'],
  });
});

test('request, env and respond add no dependencies', () => {
  const plan = dependencies(
    route(
      {
        user: {
          upstream: 'api',
          path: '/users/${request.params.id}',
          query: { q: '${request.query.q}' },
          headers: { authorization: '${request.headers.authorization}', 'x-env': '${env.TOKEN}' },
          body: { text: '${request.body.text}' },
          method: 'POST',
        },
        feed: { upstream: 'api', path: '/feed' },
      },
      { name: '$user.name', feed: '$feed', literal: '$${feed.id}' },
    ),
  );
  assert.deepEqual(plan, { user: [], feed: [] });
});

test("a route's dependencies are worked out once, and can't be changed", () => {
  const routeOf = route({ user: { upstream: 'api', path: '/me' }, feed: { upstream: 'api', path: '/feed/${user.id}' } });
  const first = dependencies(routeOf);
  assert.equal(dependencies(routeOf), first);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.feed));
});
