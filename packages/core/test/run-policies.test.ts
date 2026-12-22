import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runRoute } from '@stackpose/core';
import { fakeUpstream, routeConfig, settle } from './fake-upstream.ts';

const input = { request: { params: {}, query: {}, headers: {} }, env: {} };

test("omit leaves the step without a value, respond leaves out what reads it, and the other steps carry on", async () => {
  const config = routeConfig(
    {
      user: { upstream: 'api', path: '/me' },
      recs: { upstream: 'api', path: '/recs', onError: 'omit' },
      feed: { upstream: 'api', path: '/feed' },
    },
    { name: '$user.name', recommendations: '$recs.items', feed: '$feed' },
  );
  const upstream = fakeUpstream();
  const running = runRoute(config, config.routes[0]!, input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/recs').answer(503);
  await settle();
  assert.equal(upstream.call('/feed').aborted, false);
  upstream.call('/me').answer(200, { name: 'Ada' });
  upstream.call('/feed').answer(200, [1]);
  assert.deepEqual(await running, { ok: true, value: { name: 'Ada', feed: [1] } });
});

test('default gives the step its default, even null', async () => {
  const config = routeConfig(
    {
      albums: { upstream: 'api', path: '/albums', onError: 'default', default: { items: [] } },
      tags: { upstream: 'api', path: '/tags', onError: 'default', default: null },
    },
    { albums: '$albums.items', tags: ['$tags'] },
  );
  const upstream = fakeUpstream();
  const running = runRoute(config, config.routes[0]!, input, { fetch: upstream.fetch });
  await settle();
  upstream.call('/albums').fail(new TypeError('fetch failed'));
  upstream.call('/tags').answer(500);
  assert.deepEqual(await running, { ok: true, value: { albums: [], tags: [null] } });
});
