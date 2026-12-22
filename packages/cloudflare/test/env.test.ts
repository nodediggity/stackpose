import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorker } from '@stackpose/cloudflare';

const config = {
  version: 1,
  upstreams: { api: { baseUrl: 'https://api.example.com', headers: { 'x-key': '${env.API_KEY}' } } },
  routes: [
    { path: '/key', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me' },
    { path: '/binding', steps: { me: { upstream: 'api', path: '/me', headers: { 'x-kv': '${env.CACHE}' } } }, respond: '$me' },
    { path: '/mixed', steps: { me: { upstream: 'api', path: '/me', headers: { 'x-kv': 'kv ${env.CACHE}' } } }, respond: '$me' },
  ],
};

function recording() {
  const headers: Record<string, string>[] = [];
  const fetch = async (_url: string, init: { readonly headers: { readonly [name: string]: string } }) => {
    const { accept, ...rest } = init.headers;
    headers.push(rest);
    return Response.json({ ok: true });
  };
  return { headers, worker: createWorker(config, { fetch }) };
}

const env = { API_KEY: 'k1', CACHE: { get: () => null }, LIMIT: 3 };

test("the Worker's text bindings reach templates", async () => {
  const { headers, worker } = recording();
  const response = await worker.fetch(new Request('https://bff.example.com/key'), env);
  assert.equal(response.status, 200);
  assert.equal(headers[0]?.['x-key'], 'k1');
});

test('a binding that is not text is missing to templates, like an unset secret', async () => {
  const { headers, worker } = recording();
  // A header that is only the reference is left out.
  assert.equal((await worker.fetch(new Request('https://bff.example.com/binding'), env)).status, 200);
  assert.deepEqual(headers, [{ 'x-key': 'k1' }]);
  // Text around the reference can't be sent without it.
  const mixed = await worker.fetch(new Request('https://bff.example.com/mixed'), env);
  assert.equal(mixed.status, 502);
  assert.equal((await mixed.json()).error.code, 'missing_value');
  assert.equal(headers.length, 1);
});

test('a Worker with no env still answers', async () => {
  const { headers, worker } = recording();
  assert.equal((await worker.fetch(new Request('https://bff.example.com/key'))).status, 200);
  assert.deepEqual(headers, [{}]);
});
