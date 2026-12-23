import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ResponseCache } from '@stackpose/core';
import { createWorker } from '@stackpose/cloudflare';

const config = {
  version: 1,
  upstreams: { api: { baseUrl: 'https://api.example.com' } },
  routes: [{ path: '/me', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user.name', cache: { ttl: '1m' } }],
};

function memoryCache(): ResponseCache & { readonly keys: string[] } {
  const kept = new Map<string, string>();
  const keys: string[] = [];
  return {
    keys,
    match: async (key) => {
      const body = kept.get(key);
      return body === undefined ? undefined : new Response(body, { headers: { 'x-stackpose-expires': String(Date.now() + 60_000) } });
    },
    put: async (key, response) => {
      keys.push(key);
      kept.set(key, await response.text());
    },
  };
}

function context() {
  const pending: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException() {} }, settled: () => Promise.all(pending) };
}

const fetchAda = async () => Response.json({ name: 'Ada' });

test("the Worker keeps answers in caches.default, writing through ctx.waitUntil", async (t) => {
  const cache = memoryCache();
  // Workers throws "Illegal invocation" for a method taken off its Cache, so this one does too.
  const strict = {
    match(this: unknown, key: string) {
      if (this !== strict) throw new TypeError('Illegal invocation');
      return cache.match(key);
    },
    put(this: unknown, key: string, response: Response) {
      if (this !== strict) throw new TypeError('Illegal invocation');
      return cache.put(key, response);
    },
  };
  const global = globalThis as { caches?: unknown };
  const before = global.caches;
  global.caches = { default: strict };
  t.after(() => (global.caches = before));
  let calls = 0;
  const worker = createWorker(config, { fetch: async () => (calls++, fetchAda()) });
  const first = context();
  assert.equal((await worker.fetch(new Request('https://bff.example.com/me'), {}, first.ctx)).headers.get('x-stackpose-cache'), 'miss');
  await first.settled();
  assert.equal(cache.keys.length, 1);
  const second = await worker.fetch(new Request('https://bff.example.com/me'), {}, context().ctx);
  assert.equal(second.headers.get('x-stackpose-cache'), 'hit');
  assert.equal(await second.text(), '"Ada"');
  assert.equal(calls, 1);

  const off = createWorker(config, { fetch: fetchAda, cache: null });
  assert.equal((await off.fetch(new Request('https://bff.example.com/me'), {}, context().ctx)).headers.get('x-stackpose-cache'), null);
});

test('a cache can be given, or turned off with null; without caches, nothing is kept', async () => {
  const given = memoryCache();
  const worker = createWorker(config, { fetch: fetchAda, cache: given });
  const run = context();
  await worker.fetch(new Request('https://bff.example.com/me'), {}, run.ctx);
  await run.settled();
  assert.equal(given.keys.length, 1);

  const off = createWorker(config, { fetch: fetchAda, cache: null });
  assert.equal((await off.fetch(new Request('https://bff.example.com/me'))).headers.get('x-stackpose-cache'), null);

  assert.equal((globalThis as { caches?: unknown }).caches, undefined);
  const none = createWorker(config, { fetch: fetchAda });
  assert.equal((await none.fetch(new Request('https://bff.example.com/me'))).headers.get('x-stackpose-cache'), null);
});
