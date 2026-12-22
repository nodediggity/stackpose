import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runRoute, validateConfig, type Config } from '@stackpose/core';
import { fakeUpstream, outcome, paths, routeConfig, settle } from './fake-upstream.ts';
import { starter } from './fixtures.ts';

function valid(input: unknown): Config {
  const result = validateConfig(input);
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

// The POC's test "aggregates, shapes, runs independent steps in parallel and dependent steps after".
const home = valid({
  version: 1,
  forwardHeaders: ['authorization'],
  upstreams: {
    api: { baseUrl: 'https://api.example.com', headers: { authorization: '${request.headers.authorization}' } },
    recs: { baseUrl: 'https://recs.example.com/', headers: { 'x-api-key': '${env.RECS_KEY}' } },
  },
  routes: [
    {
      path: '/home',
      steps: {
        user: { upstream: 'api', path: '/v2/users/me' },
        feed: { upstream: 'api', path: '/v2/feed', query: { limit: 2 } },
        recs: { upstream: 'recs', path: '/for/${user.id}' },
      },
      respond: {
        user: { id: '$user.id', name: '$user.display_name' },
        feed: { $map: '$feed.items', to: { id: '$.id', title: '$.title', thumb: '$.media.thumb' } },
        recommendations: '$recs.items',
      },
    },
  ],
});

test("the route's response is shaped from every step's result", async () => {
  const upstream = fakeUpstream();
  const request = { params: {}, query: {}, headers: { authorization: 'Bearer abc' } };
  const running = runRoute(home, home.routes[0]!, { request, env: { RECS_KEY: 'k1' } }, { fetch: upstream.fetch });
  await settle();
  assert.deepEqual(paths(upstream.calls), ['/v2/users/me', '/v2/feed']);
  assert.equal(upstream.call('/v2/feed').url, 'https://api.example.com/v2/feed?limit=2');
  assert.equal((upstream.call('/v2/users/me').init.headers as Record<string, string>)['authorization'], 'Bearer abc');

  upstream.call('/v2/users/me').answer(200, { id: 'u1', display_name: 'Ada', secret: 'x' });
  await settle();
  assert.deepEqual(paths(upstream.calls), ['/v2/users/me', '/v2/feed', '/for/u1']);
  assert.equal((upstream.call('/for/u1').init.headers as Record<string, string>)['x-api-key'], 'k1');
  upstream.call('/for/u1').answer(200, { items: ['r1', 'r2'] });
  upstream.call('/v2/feed').answer(200, { items: [{ id: 1, title: 'a', media: { thumb: 't1' }, junk: 1 }, { id: 2, title: 'b', media: { thumb: 't2' } }] });

  assert.deepEqual(outcome(await running), {
    ok: true,
    value: {
      user: { id: 'u1', name: 'Ada' },
      feed: [
        { id: 1, title: 'a', thumb: 't1' },
        { id: 2, title: 'b', thumb: 't2' },
      ],
      recommendations: ['r1', 'r2'],
    },
    partial: [],
  });
});

test("respond reads the request, and a respond with no value is the route's own failure, with no step", async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me' } }, { id: '$request.params.id', name: '$user.name' }, '/users/:id');
  const upstream = fakeUpstream();
  const running = runRoute(config, config.routes[0]!, { request: { params: { id: '7' }, query: {}, headers: {} }, env: {} }, { fetch: upstream.fetch });
  await settle();
  upstream.call('/me').answer(200, { name: 'Ada' });
  assert.deepEqual(outcome(await running), { ok: true, value: { id: '7', name: 'Ada' }, partial: [] });

  const empty = routeConfig({ user: { upstream: 'api', path: '/me' } }, '$user.missing');
  const again = fakeUpstream();
  const nothing = runRoute(empty, empty.routes[0]!, { request: { params: {}, query: {}, headers: {} }, env: {} }, { fetch: again.fetch });
  await settle();
  again.call('/me').answer(200, {});
  assert.deepEqual(outcome(await nothing), { ok: false, failure: { error: { code: 'empty_response', message: 'respond has no value' } } });
});

test("a step's failure is the route's failure, and respond is not shaped", async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me' } }, '$user.name');
  const upstream = fakeUpstream();
  const running = runRoute(config, config.routes[0]!, { request: { params: {}, query: {}, headers: {} }, env: {} }, { fetch: upstream.fetch });
  await settle();
  upstream.call('/me').answer(502);
  assert.deepEqual(outcome(await running), { ok: false, failure: { step: 'user', error: { code: 'upstream_status', message: 'the upstream answered 502', status: 502 } } });
});

test('the starter route runs end to end against a fake upstream', async () => {
  const config = valid(starter);
  const upstream = fakeUpstream();
  const running = runRoute(config, config.routes[0]!, { request: { params: { id: '1' }, query: {}, headers: {} }, env: {} }, { fetch: upstream.fetch });
  await settle();
  assert.deepEqual(upstream.calls.map((each) => each.url), [
    'https://jsonplaceholder.typicode.com/users/1',
    'https://jsonplaceholder.typicode.com/posts?userId=1&_limit=3',
  ]);
  upstream.call('/users/1').answer(200, { id: 1, name: 'Leanne Graham', email: 'l@april.biz', company: { name: 'Romaguera-Crona' }, phone: 'x' });
  upstream.call('/posts').answer(200, [{ id: 1, title: 'sunt aut', body: 'quia' }]);
  await settle();
  assert.equal(upstream.call('/albums').url, 'https://jsonplaceholder.typicode.com/albums?userId=1');
  upstream.call('/albums').answer(200, [{ id: 1, title: 'quidem', userId: 1 }]);

  assert.deepEqual(outcome(await running), {
    ok: true,
    value: {
      user: { id: 1, name: 'Leanne Graham', email: 'l@april.biz', company: 'Romaguera-Crona' },
      latestPosts: [{ id: 1, title: 'sunt aut' }],
      albums: [{ title: 'quidem' }],
    },
    partial: [],
  });
});
