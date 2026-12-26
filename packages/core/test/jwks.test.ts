import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { keySet, type Fetch } from '@stackpose/core';
import { fakeClock, fakeUpstream, settle } from './fake-upstream.ts';
import { signer, type Signer } from './tokens.ts';

const url = 'https://auth.example.com/.well-known/jwks.json';
const algorithms = ['RS256', 'ES256'] as const;

let es: Signer;
let rotated: Signer;
before(async () => {
  [es, rotated] = await Promise.all([signer('ES256', 'key-1'), signer('ES256', 'key-2')]);
});

/** A key set endpoint that answers at once with what the test last set, and counts its calls. */
function endpoint(initial: () => Response) {
  let answer = initial;
  const calls: { url: string; redirect: string }[] = [];
  const fetch: Fetch = async (called, init) => {
    calls.push({ url: called, redirect: init.redirect });
    return answer();
  };
  return { fetch, calls, set: (next: () => Response) => (answer = next) };
}

const set = (keys: readonly unknown[], cacheControl?: string) => () =>
  new Response(JSON.stringify({ keys }), { headers: { 'content-type': 'application/json', ...(cacheControl === undefined ? {} : { 'cache-control': cacheControl }) } });

test('the keys are fetched when first needed, without following redirects, and kept for their max-age', async () => {
  const clock = fakeClock();
  const issuer = endpoint(set([es.jwk], 'public, max-age=600'));
  const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock });
  assert.equal(issuer.calls.length, 0);
  assert.equal((await keys('key-1', 'ES256')).ok, true);
  assert.deepEqual(issuer.calls, [{ url, redirect: 'manual' }]);
  await clock.advance(599_999);
  assert.equal((await keys('key-1', 'ES256')).ok, true);
  assert.equal(issuer.calls.length, 1);
  await clock.advance(1);
  assert.equal((await keys('key-1', 'ES256')).ok, true);
  assert.equal(issuer.calls.length, 2);
});

test('a max-age is taken as at least 5 minutes and at most a day, and an hour without one', async () => {
  for (const [cacheControl, life] of [['max-age=10', 300_000], ['no-cache, max-age=0', 300_000], ['max-age=999999', 86_400_000], [undefined, 3_600_000]] as const) {
    const clock = fakeClock();
    const issuer = endpoint(set([es.jwk], cacheControl));
    const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock });
    await keys('key-1', 'ES256');
    await clock.advance(life - 1);
    await keys('key-1', 'ES256');
    assert.equal(issuer.calls.length, 1, String(cacheControl));
    await clock.advance(1);
    await keys('key-1', 'ES256');
    assert.equal(issuer.calls.length, 2, String(cacheControl));
  }
});

test('an unknown kid fetches the keys again at most once every 30 seconds, so made-up kids cost one call', async () => {
  const clock = fakeClock();
  const issuer = endpoint(set([es.jwk]));
  const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock });
  await keys('key-1', 'ES256');
  await clock.advance(30_000);
  const answers = [];
  for (let index = 0; index < 100; index += 1) answers.push(await keys(`made-up-${index}`, 'ES256'));
  assert.ok(answers.every((answer) => !answer.ok && answer.reason === 'unknown_key'));
  assert.equal(issuer.calls.length, 2);
  await clock.advance(29_999);
  await keys('made-up', 'ES256');
  assert.equal(issuer.calls.length, 2);
  await clock.advance(1);
  await keys('made-up', 'ES256');
  assert.equal(issuer.calls.length, 3);
});

test("a rotated key is found by fetching again for its kid", async () => {
  const clock = fakeClock();
  const issuer = endpoint(set([es.jwk]));
  const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock });
  await keys('key-1', 'ES256');
  issuer.set(set([es.jwk, rotated.jwk]));
  await clock.advance(30_000);
  assert.equal((await keys('key-2', 'ES256')).ok, true);
});

test('requests while the keys are being fetched wait on that one fetch, an unknown kid included', async () => {
  const clock = fakeClock();
  const issuer = fakeUpstream();
  const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock });
  const waiting = [keys('key-1', 'ES256'), keys('key-1', 'ES256'), keys('key-2', 'ES256')];
  await settle();
  assert.equal(issuer.calls.length, 1);
  issuer.calls[0]?.answer(200, { keys: [es.jwk, rotated.jwk] });
  assert.deepEqual((await Promise.all(waiting)).map((each) => each.ok), [true, true, true]);
});

test("without keys, a failed fetch makes the keys unavailable, and it's tried again after 30 seconds", async () => {
  const clock = fakeClock();
  const issuer = endpoint(() => new Response('down', { status: 503 }));
  const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock });
  assert.deepEqual(await keys('key-1', 'ES256'), { ok: false, reason: 'keys_unavailable' });
  assert.deepEqual(await keys('key-1', 'ES256'), { ok: false, reason: 'keys_unavailable' });
  assert.equal(issuer.calls.length, 1);
  issuer.set(set([es.jwk]));
  await clock.advance(30_000);
  assert.equal((await keys('key-1', 'ES256')).ok, true);
  assert.equal(issuer.calls.length, 2);
});

test('when the keys can\'t be refreshed, the old ones are used for up to a day past their life', async () => {
  const clock = fakeClock();
  const issuer = endpoint(set([es.jwk], 'max-age=3600'));
  const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock });
  await keys('key-1', 'ES256');
  issuer.set(() => new Response('down', { status: 500 }));
  await clock.advance(3_600_000);
  assert.equal((await keys('key-1', 'ES256')).ok, true);
  await clock.advance(86_400_000 - 1);
  assert.equal((await keys('key-1', 'ES256')).ok, true);
  await clock.advance(1);
  assert.deepEqual(await keys('key-1', 'ES256'), { ok: false, reason: 'keys_unavailable' });
});

test('a redirect, an answer over the byte limit, one that isn\'t JSON, or a fetch that throws, each gets no keys', async () => {
  const answers: (() => Response)[] = [
    () => new Response(null, { status: 302, headers: { location: 'https://evil.example.com/jwks' } }),
    () => new Response('x'.repeat(2000)),
    () => new Response('not json'),
    () => {
      throw new TypeError('network');
    },
  ];
  for (const answer of answers) {
    const issuer = endpoint(answer);
    const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock: fakeClock(), maxBytes: 1000 });
    assert.deepEqual(await keys('key-1', 'ES256'), { ok: false, reason: 'keys_unavailable' });
    assert.equal(issuer.calls.length, 1);
  }
});

test('a fetch of the keys that takes over 5 seconds is cancelled', async () => {
  const clock = fakeClock();
  const issuer = fakeUpstream();
  const keys = keySet({ url, algorithms, fetch: issuer.fetch, clock });
  const answer = keys('key-1', 'ES256');
  await clock.advance(4_999);
  assert.equal(issuer.calls[0]?.aborted, false);
  await clock.advance(1);
  assert.equal(issuer.calls[0]?.aborted, true);
  assert.deepEqual(await answer, { ok: false, reason: 'keys_unavailable' });
});
