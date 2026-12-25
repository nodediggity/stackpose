import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheKey, configHash, validateConfig } from '@stackpose/core';

type KeyInput = Parameters<typeof cacheKey>[0];

const base: KeyInput = {
  config: 'c1',
  route: 'GET /users/:id',
  url: new URL('https://bff.example.com/users/7?b=2&a=1'),
  headers: new Headers({ authorization: 'Bearer alice', 'accept-language': 'en' }),
  vary: ['authorization'],
};

const key = (changes: Partial<KeyInput> = {}) => cacheKey({ ...base, ...changes });

test("a key is a URL on the request's own host that never holds its path, query, headers or their values", async () => {
  const made = await key();
  // The Worker's own hostname, which its zone's cache serves.
  assert.match(made, /^https:\/\/bff\.example\.com\/__stackpose\/cache\/[0-9a-f]{64}$/);
  for (const part of ['users', 'alice', 'Bearer', 'authorization', 'b=2']) assert.equal(made.includes(part), false, part);
  assert.equal(await key(), made);
});

test('the query is sorted by name, so its order never splits the cache, but repeated values keep theirs', async () => {
  assert.equal(await key({ url: new URL('https://bff.example.com/users/7?a=1&b=2') }), await key());
  assert.notEqual(await key({ url: new URL('https://bff.example.com/users/7?a=1&b=3') }), await key());
  assert.notEqual(await key({ url: new URL('https://bff.example.com/users/7?a=1&a=2&b=2') }), await key());
  assert.equal((await key({ url: new URL('http://bff.example.com/users/7?a=1&b=2') })).split('/').pop(), (await key()).split('/').pop());
  // Only the first value of a repeated name is read, so a=1&a=2 and a=2&a=1 answer differently.
  assert.notEqual(await key({ url: new URL('https://x/p?a=1&a=2') }), await key({ url: new URL('https://x/p?a=2&a=1') }));
  assert.equal(await key({ url: new URL('https://x/p?b=0&a=1&a=2') }), await key({ url: new URL('https://x/p?a=1&b=0&a=2') }));
});

test('the path, the route, the version range and the config each split the cache', async () => {
  const made = await key();
  assert.notEqual(await key({ url: new URL('https://bff.example.com/users/8?b=2&a=1') }), made);
  assert.notEqual(await key({ route: 'GET /users/:name' }), made);
  assert.notEqual(await key({ range: '>=4.2.0' }), made);
  assert.notEqual(await key({ range: '>=4.2.0' }), await key({ range: '<4.2.0' }));
  assert.notEqual(await key({ config: 'c2' }), made);
});

test('only the vary headers split the cache, and a missing header differs from an empty one', async () => {
  const made = await key();
  assert.notEqual(await key({ headers: new Headers({ authorization: 'Bearer bob', 'accept-language': 'en' }) }), made);
  assert.equal(await key({ headers: new Headers({ authorization: 'Bearer alice', 'accept-language': 'fr' }) }), made);
  const missing = await key({ headers: new Headers() });
  const empty = await key({ headers: new Headers({ authorization: '' }) });
  assert.notEqual(missing, empty);
  assert.notEqual(await key({ vary: [] }), made);
});

test("given params, the path's spelling no longer splits the key; given query names, only those parameters do", async () => {
  const at = (url: string, changes: Partial<KeyInput> = {}) => key({ url: new URL(url), ...changes });
  const params = { id: '7' };
  assert.equal(await at('https://bff.example.com/users/%37/?b=2&a=1', { params }), await key({ params }));
  assert.notEqual(await key({ params: { id: '8' } }), await key({ params }));
  // With params, the key doesn't depend on the path, so a params-less key differs.
  assert.notEqual(await key({ params }), await key());

  const query = ['a'];
  assert.equal(await at('https://bff.example.com/users/7?a=1&b=9&_=x', { query }), await at('https://bff.example.com/users/7?a=1', { query }));
  assert.notEqual(await at('https://bff.example.com/users/7?a=2', { query }), await at('https://bff.example.com/users/7?a=1', { query }));
  assert.notEqual(await at('https://bff.example.com/users/7', { query }), await at('https://bff.example.com/users/7?a=1', { query }));
  assert.equal(await at('https://bff.example.com/users/7?z=1', { query: [] }), await at('https://bff.example.com/users/7', { query: [] }));
});

test('pieces never run together into the same key', async () => {
  assert.notEqual(await key({ route: 'GET /a', config: 'b' }), await key({ route: 'GET /', config: 'ab' }));
  assert.notEqual(await key({ url: new URL('https://x/p?a=1%262') }), await key({ url: new URL('https://x/p?a=1&2') }));
});

test('the config hash changes when the config does, and not otherwise', async () => {
  const read = (name: string) => {
    const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/me', steps: { me: { upstream: 'api', path: '/me' } }, respond: { name } }] });
    assert.ok(result.ok);
    return result.config;
  };
  assert.match(await configHash(read('$me.name')), /^[0-9a-f]{64}$/);
  assert.equal(await configHash(read('$me.name')), await configHash(read('$me.name')));
  assert.notEqual(await configHash(read('$me.name')), await configHash(read('$me.displayName')));
});
