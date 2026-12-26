import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '@stackpose/core';
import { problemsOf, routeOf } from './fixtures.ts';

function config(route: Record<string, unknown>, upstream: Record<string, unknown> = {}, top: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com', ...upstream }, open: { baseUrl: 'https://open.example.com' } },
    routes: [{ path: '/home', steps: { feed: { upstream: 'api', path: '/feed' } }, respond: '$feed', ...route }],
    ...top,
  };
}

const at = (...rest: (string | number)[]) => ['routes', 0, 'cache', ...rest];

test('a GET route can cache its answer for a ttl, with headers to vary on, in lower case', () => {
  const result = validateConfig(config({ cache: { ttl: '60s', vary: ['Accept-Language'] } }));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  assert.deepEqual(routeOf(result.config).cache, { ttl: 60_000, vary: ['accept-language'] });
  const plain = validateConfig(config({ cache: { ttl: 1000 } }));
  assert.ok(plain.ok);
  assert.deepEqual(routeOf(plain.config).cache, { ttl: 1000 });
  const none = validateConfig(config({}));
  assert.ok(none.ok);
  assert.equal(routeOf(none.config).cache, undefined);
});

test('ttl is from 1s to 1d, and is required', () => {
  assert.ok(validateConfig(config({ cache: { ttl: '1d' } })).ok);
  assert.deepEqual(problemsOf(config({ cache: { ttl: '999ms' } })), [{ path: at('ttl'), message: 'must be from 1s to 1d' }]);
  assert.deepEqual(problemsOf(config({ cache: { ttl: '25h' } })), [{ path: at('ttl'), message: 'must be from 1s to 1d' }]);
  assert.deepEqual(problemsOf(config({ cache: {} })), [{ path: at('ttl'), message: 'is required' }]);
  assert.deepEqual(problemsOf(config({ cache: { ttl: '1m', where: 'kv' } })), [{ path: at('where'), message: 'is not a known key', hint: 'expected one of ttl, stale, store, vary' }]);
});

test('stale is how long an answer past its ttl may still be served while it refreshes, from 1s to 7d', () => {
  const result = validateConfig(config({ cache: { ttl: '5m', stale: '1h' } }));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  assert.deepEqual(routeOf(result.config).cache, { ttl: 300_000, stale: 3_600_000 });
  assert.ok(validateConfig(config({ cache: { ttl: '1m', stale: '1s' } })).ok);
  assert.ok(validateConfig(config({ cache: { ttl: '1m', stale: '7d' } })).ok);
  assert.deepEqual(problemsOf(config({ cache: { ttl: '1m', stale: '999ms' } })), [{ path: at('stale'), message: 'must be from 1s to 7d' }]);
  assert.deepEqual(problemsOf(config({ cache: { ttl: '1m', stale: '169h' } })), [{ path: at('stale'), message: 'must be from 1s to 7d' }]);
});

test('vary holds header names that can split the cache', () => {
  assert.deepEqual(problemsOf(config({ cache: { ttl: '1m', vary: ['bad header'] } })), [{ path: at('vary', 0), message: 'is not a valid header name' }]);
  assert.deepEqual(problemsOf(config({ cache: { ttl: '1m', vary: [] } })), [{ path: at('vary'), message: 'needs at least one header' }]);
});

test("a route with a write step can't be cached, since a kept answer would skip the write", () => {
  const writing = config({ steps: { feed: { upstream: 'api', path: '/feed' }, seen: { upstream: 'api', path: '/seen', method: 'POST' } }, cache: { ttl: '1m' } });
  assert.deepEqual(problemsOf(writing), [{ path: at(), message: "can't be used with a step that writes", hint: 'seen uses POST, and a kept answer would skip it' }]);
});

test('only a GET route can be cached', () => {
  const post = config({ method: 'POST', steps: { like: { upstream: 'api', path: '/likes', method: 'POST' } }, respond: null, cache: { ttl: '1m' } });
  assert.deepEqual(problemsOf(post), [{ path: at(), message: "can't be used with POST", hint: 'only GET answers are cached' }]);
});

const leak = (header: string) => ({ path: at(), message: `can cache one user's answer for another: ${header} reaches an upstream`, hint: `add "${header}" to vary` });

test("a cached route must vary on every app header its upstreams receive, through forward or a template", () => {
  const forwarding = { auth: { type: 'forward', header: 'Authorization' } };
  assert.deepEqual(problemsOf(config({ cache: { ttl: '1m' } }, forwarding)), [leak('authorization')]);
  assert.ok(validateConfig(config({ cache: { ttl: '1m', vary: ['authorization'] } }, forwarding)).ok);

  const reading = config(
    { steps: { feed: { upstream: 'api', path: '/feed', query: { lang: '${request.headers.accept-language}' }, headers: { 'x-team': '${request.headers.X-Team}' } } }, cache: { ttl: '1m' } },
    {},
    { forwardHeaders: ['accept-language', 'x-team'] },
  );
  assert.deepEqual(problemsOf(reading), [leak('accept-language'), leak('x-team')]);

  const inPath = config({ steps: { feed: { upstream: 'api', path: '/feed/${request.headers.x-region}' } }, cache: { ttl: '1m' } }, {}, { forwardHeaders: ['x-region'] });
  assert.deepEqual(problemsOf(inPath), [leak('x-region')]);

  const inUpstream = config({ cache: { ttl: '1m' } }, { headers: { 'x-tenant': '${request.headers.x-tenant}' } }, { forwardHeaders: ['x-tenant'] });
  assert.deepEqual(problemsOf(inUpstream), [leak('x-tenant')]);
});

test('service credentials and upstreams no step calls need no vary', () => {
  const keyed = { auth: { type: 'api-key', in: 'header', name: 'x-api-key', value: { secret: 'API_KEY' } } };
  assert.ok(validateConfig(config({ cache: { ttl: '1m' } }, keyed)).ok);
  const otherForwards = config({ cache: { ttl: '1m' } }, {}, {});
  (otherForwards.upstreams as Record<string, Record<string, unknown>>).open = { baseUrl: 'https://open.example.com', auth: { type: 'forward', header: 'authorization' } };
  assert.ok(validateConfig(otherForwards).ok);
});

test('a versioned route is checked in every version', () => {
  const versioned = config({
    steps: undefined,
    respond: undefined,
    versions: [
      { range: '>=2', steps: { me: { upstream: 'open', path: '/me' } }, respond: '$me' },
      { range: '<2', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me' },
    ],
    cache: { ttl: '1m' },
  }, { auth: { type: 'forward', header: 'authorization' } });
  delete (versioned.routes as Record<string, unknown>[])[0]!.steps;
  delete (versioned.routes as Record<string, unknown>[])[0]!.respond;
  assert.deepEqual(problemsOf(versioned), [leak('authorization')]);
});

test('store says where answers are kept: the Cache API unless it says kv', () => {
  const kv = validateConfig(config({ cache: { ttl: '1h', store: 'kv' } }));
  assert.ok(kv.ok, kv.ok ? '' : JSON.stringify(kv.problems));
  assert.deepEqual(routeOf(kv.config).cache, { ttl: 3_600_000, store: 'kv' });
  const named = validateConfig(config({ cache: { ttl: '1h', store: 'cache' } }));
  assert.ok(named.ok);
  assert.deepEqual(routeOf(named.config).cache, { ttl: 3_600_000, store: 'cache' });
  assert.deepEqual(problemsOf(config({ cache: { ttl: '1h', store: 'disk' } })), [{ path: at('store'), message: 'must be one of cache, kv' }]);
});

test("kv can't keep an answer made with a user's forwarded token, since anyone with the account can read KV", () => {
  const forwarding = { auth: { type: 'forward', header: 'authorization' } };
  assert.deepEqual(problemsOf(config({ cache: { ttl: '1h', store: 'kv', vary: ['authorization'] } }, forwarding)), [
    { path: at('store'), message: "can't be kv: authorization, a user's token, reaches an upstream", hint: 'a user\'s answers in KV can be read in the Cloudflare dashboard: keep them in the Cache API, the default' },
  ]);
  assert.ok(validateConfig(config({ cache: { ttl: '1h', vary: ['authorization'] } }, forwarding)).ok);
  const language = config({ steps: { feed: { upstream: 'api', path: '/feed', query: { lang: '${request.headers.accept-language}' } } }, cache: { ttl: '1h', store: 'kv', vary: ['accept-language'] } }, {}, { forwardHeaders: ['accept-language'] });
  assert.ok(validateConfig(language).ok);
});
