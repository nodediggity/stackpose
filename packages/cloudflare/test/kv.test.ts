import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorker } from '@stackpose/cloudflare';

const routes = (cache: Record<string, unknown>) => [
  { path: '/me', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user.name', cache },
  { path: '/news', steps: { news: { upstream: 'api', path: '/news' } }, respond: '$news.name', cache: { ttl: '1m' } },
];
const config = (cache: Record<string, unknown> = { ttl: '1h', store: 'kv' }) => ({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: routes(cache) });

type Put = { readonly key: string; readonly value: string; readonly expirationTtl: number; readonly metadata: unknown };

/**
 * A KV namespace in memory that refuses what KV refuses (an `expirationTtl` under 60 seconds, a key over 512 bytes, a
 * value over 25 MiB) and, like a Workers binding, throws when a method is called off it.
 */
function namespace() {
  const kept = new Map<string, { readonly value: string; readonly metadata: unknown }>();
  const puts: Put[] = [];
  const kv = {
    puts,
    kept,
    async getWithMetadata(this: unknown, key: string, options: { readonly type: string }) {
      if (this !== kv) throw new TypeError('Illegal invocation');
      assert.equal(options.type, 'text');
      const entry = kept.get(key);
      return entry === undefined ? { value: null, metadata: null } : { value: entry.value, metadata: entry.metadata };
    },
    async put(this: unknown, key: string, value: string, options: { readonly expirationTtl: number; readonly metadata: unknown }) {
      if (this !== kv) throw new TypeError('Illegal invocation');
      if (new TextEncoder().encode(key).length > 512) throw new Error('KV PUT failed: 414 UTF-8 encoded length of key exceeds 512 bytes');
      if (options.expirationTtl < 60) throw new Error('KV PUT failed: 400 Invalid expiration_ttl: must be at least 60');
      if (new TextEncoder().encode(value).length > 25 * 1024 * 1024) throw new Error('KV PUT failed: 413 Value too large');
      puts.push({ key, value, ...options });
      kept.set(key, { value, metadata: options.metadata });
    },
  };
  return kv;
}

function context() {
  const pending: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException() {} }, settled: () => Promise.all(pending) };
}

async function get(worker: ReturnType<typeof createWorker>, env: Record<string, unknown>, path = '/me'): Promise<Response> {
  const run = context();
  const response = await worker.fetch(new Request(`https://bff.example.com${path}`), env, run.ctx);
  await run.settled();
  return response;
}

const fetchAda = async () => Response.json({ name: 'Ada' });

test('a store: kv route keeps its answers in the STACKPOSE_CACHE binding, with their expiry in metadata', async () => {
  const kv = namespace();
  let calls = 0;
  const worker = createWorker(config(), { fetch: async () => (calls++, fetchAda()), cache: null });
  const before = Date.now();
  assert.equal((await get(worker, { STACKPOSE_CACHE: kv })).headers.get('x-stackpose-cache'), 'miss');
  assert.equal(kv.puts.length, 1);
  const [put] = kv.puts;
  assert.match(put?.key ?? '', /^https:\/\/bff\.example\.com\/__stackpose\/cache\/[0-9a-f]{64}$/);
  assert.equal(put?.value, '"Ada"');
  assert.equal(put?.expirationTtl, 3600);
  const { expires } = put?.metadata as { expires: number };
  assert.ok(expires >= before + 3_600_000 && expires <= Date.now() + 3_600_000);
  assert.equal(Object.keys(put?.metadata as object).join(), 'expires');

  const hit = await get(worker, { STACKPOSE_CACHE: kv });
  assert.equal(hit.headers.get('x-stackpose-cache'), 'hit');
  assert.equal(await hit.text(), '"Ada"');
  assert.equal(calls, 1);
});

test("KV keeps an entry for at least 60 seconds, and for ttl + stale; stackpose's own expiry still decides", async () => {
  const short = namespace();
  await get(createWorker(config({ ttl: '1s', store: 'kv' }), { fetch: fetchAda, cache: null }), { STACKPOSE_CACHE: short });
  assert.equal(short.puts[0]?.expirationTtl, 60);
  assert.ok((short.puts[0]?.metadata as { expires: number }).expires <= Date.now() + 1000);

  const stale = namespace();
  await get(createWorker(config({ ttl: '1h', stale: '1h', store: 'kv' }), { fetch: fetchAda, cache: null }), { STACKPOSE_CACHE: stale });
  assert.equal(stale.puts[0]?.expirationTtl, 7200);
  const metadata = stale.puts[0]?.metadata as { expires: number; staleUntil: number };
  assert.equal(metadata.staleUntil - metadata.expires, 3_600_000);
});

test('an entry past its expiry in metadata is missed, though KV still holds it', async () => {
  const kv = namespace();
  let calls = 0;
  const worker = createWorker(config(), { fetch: async () => (calls++, fetchAda()), cache: null });
  await get(worker, { STACKPOSE_CACHE: kv });
  for (const [key, entry] of kv.kept) kv.kept.set(key, { ...entry, metadata: { expires: Date.now() - 1 } });
  assert.equal((await get(worker, { STACKPOSE_CACHE: kv })).headers.get('x-stackpose-cache'), 'miss');
  for (const [key, entry] of kv.kept) kv.kept.set(key, { ...entry, metadata: null });
  assert.equal((await get(worker, { STACKPOSE_CACHE: kv })).headers.get('x-stackpose-cache'), 'miss');
  assert.equal(calls, 3);
});

test('an entry past its expiry but within its stale time is served stale from KV, and refreshed into it', async () => {
  const kv = namespace();
  let calls = 0;
  const worker = createWorker(config({ ttl: '1h', stale: '1h', store: 'kv' }), { fetch: async () => (calls++, fetchAda()), cache: null });
  await get(worker, { STACKPOSE_CACHE: kv });
  for (const [key, entry] of kv.kept) kv.kept.set(key, { ...entry, metadata: { expires: Date.now() - 1, staleUntil: Date.now() + 60_000 } });
  assert.equal((await get(worker, { STACKPOSE_CACHE: kv })).headers.get('x-stackpose-cache'), 'stale');
  assert.equal(calls, 2);
  assert.equal(kv.puts.length, 2);
  assert.equal((await get(worker, { STACKPOSE_CACHE: kv })).headers.get('x-stackpose-cache'), 'hit');
});

test('the kv option names another binding', async () => {
  const kv = namespace();
  const worker = createWorker(config(), { fetch: fetchAda, cache: null, kv: 'ANSWERS' });
  await get(worker, { ANSWERS: kv });
  assert.equal(kv.puts.length, 1);
  assert.equal((await get(worker, { STACKPOSE_CACHE: namespace() })).status, 500);
});

test('without a KV binding by that name, or with one that is text, a store: kv route answers 500; other routes still answer', async () => {
  const worker = createWorker(config(), { fetch: fetchAda, cache: null, log: null });
  assert.equal((await get(worker, {})).status, 500);
  assert.equal((await get(worker, { STACKPOSE_CACHE: 'a secret' })).status, 500);
  const bucket = { get: async () => null, put: async () => undefined };
  assert.equal((await get(worker, { STACKPOSE_CACHE: bucket })).status, 500);
  assert.equal((await get(worker, {}, '/news')).status, 200);
});

test("a route without store: kv never touches the binding", async () => {
  const kv = namespace();
  const worker = createWorker(config(), { fetch: fetchAda, cache: null });
  await get(worker, { STACKPOSE_CACHE: kv }, '/news');
  assert.equal(kv.puts.length, 0);
});

test('a kv option that is not a binding name throws at start', () => {
  for (const bad of ['', 7 as unknown as string, null as unknown as string]) {
    assert.throws(() => createWorker(config(), { fetch: fetchAda, kv: bad }), { name: 'TypeError', message: 'kv must name a KV binding, such as "STACKPOSE_CACHE"' });
  }
});
