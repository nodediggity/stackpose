import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type Config } from '@stackpose/core';
import { fakeClock, fakeUpstream, settle } from './fake-upstream.ts';

function config(steps: Record<string, unknown> = { me: { upstream: 'api', path: '/me' } }, api: Record<string, unknown> = {}): Config {
  const result = validateConfig({
    version: 1,
    upstreams: {
      api: {
        baseUrl: 'https://api.example.com',
        auth: { type: 'oauth2-client-credentials', tokenUrl: 'https://auth.example.com/token', clientId: { secret: 'CLIENT_ID' }, clientSecret: { secret: 'CLIENT_SECRET' } },
        ...api,
      },
    },
    routes: [
      { path: '/me', steps, respond: null },
      { path: '/me', method: 'POST', steps: { save: { upstream: 'api', path: '/me', method: 'POST', body: { a: 1 } } }, respond: null },
    ],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

const env = { CLIENT_ID: 'id', CLIENT_SECRET: 'secret' };

function setup(routes = config()) {
  const upstream = fakeUpstream();
  const clock = fakeClock();
  const lines: string[] = [];
  const handle = createHandler(routes, { fetch: upstream.fetch, clock, log: (line) => lines.push(line) });
  const request = (method = 'GET', values: { env: Record<string, string> } = { env }) => handle(new Request('https://bff.example.com/me', { method }), values);
  const tokenCalls = () => upstream.calls.filter((call) => call.url === 'https://auth.example.com/token');
  const apiCalls = () => upstream.calls.filter((call) => call.url.startsWith('https://api.example.com'));
  return { upstream, clock, lines, request, tokenCalls, apiCalls };
}

const authorization = (call: { init: RequestInit } | undefined) => (call?.init.headers as Record<string, string> | undefined)?.authorization;

test('a step asks for a token first, sends it as a bearer token, and later requests reuse it', async () => {
  const { request, tokenCalls, apiCalls } = setup();
  const first = request();
  await settle();
  assert.equal(apiCalls().length, 0);
  tokenCalls()[0]?.answer(200, { access_token: 'tok-1', token_type: 'Bearer', expires_in: 3600 });
  await settle();
  assert.equal(authorization(apiCalls()[0]), 'Bearer tok-1');
  apiCalls()[0]?.answer(200, {});
  assert.equal((await first).status, 200);

  const second = request();
  await settle();
  assert.equal(authorization(apiCalls()[1]), 'Bearer tok-1');
  apiCalls()[1]?.answer(200, {});
  assert.equal((await second).status, 200);
  assert.equal(tokenCalls().length, 1);
});

test("steps on the same upstream share one token request", async () => {
  const { request, tokenCalls, apiCalls } = setup(config({ a: { upstream: 'api', path: '/a' }, b: { upstream: 'api', path: '/b' } }));
  const responding = request();
  await settle();
  assert.equal(tokenCalls().length, 1);
  tokenCalls()[0]?.answer(200, { access_token: 'tok-1' });
  await settle();
  assert.deepEqual(apiCalls().map(authorization), ['Bearer tok-1', 'Bearer tok-1']);
  for (const call of apiCalls()) call.answer(200, {});
  assert.equal((await responding).status, 200);
});

test('a failed token request answers 502 upstream_auth_failed, without calling the upstream', async () => {
  const { request, tokenCalls, apiCalls, lines } = setup();
  const responding = request();
  await settle();
  tokenCalls()[0]?.answer(401, { error: 'invalid_client' });
  const response = await responding;
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: { code: 'upstream_auth_failed', message: 'the token endpoint answered 401', step: 'me' } });
  assert.equal(apiCalls().length, 0);
  assert.match(lines.join('\n'), /"step":"me","code":"upstream_auth_failed"/);
});

test('a missing client secret answers 502 missing_value, naming the secret', async () => {
  const { request, tokenCalls } = setup();
  const response = await request('GET', { env: { CLIENT_ID: 'id' } });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: { code: 'missing_value', message: "auth: the secret CLIENT_SECRET isn't set", step: 'me' } });
  assert.equal(tokenCalls().length, 0);
});

test('the token request has the upstream\'s time limit', async () => {
  const { request, clock, tokenCalls } = setup(config(undefined, { timeout: '2s' }));
  const responding = request();
  await clock.advance(2_000);
  assert.equal(tokenCalls()[0]?.aborted, true);
  const response = await responding;
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: { code: 'upstream_auth_failed', message: 'the token request timed out', step: 'me' } });
});

test('a 401 from the upstream drops the token, so the next request asks for a new one', async () => {
  const { request, tokenCalls, apiCalls } = setup(config({ me: { upstream: 'api', path: '/me', retry: { attempts: 2 } } }));
  const first = request();
  await settle();
  tokenCalls()[0]?.answer(200, { access_token: 'tok-1', expires_in: 3600 });
  await settle();
  apiCalls()[0]?.answer(401);
  assert.equal((await first).status, 502);
  assert.equal(apiCalls().length, 1);

  const second = request();
  await settle();
  assert.equal(tokenCalls().length, 2);
  tokenCalls()[1]?.answer(200, { access_token: 'tok-2' });
  await settle();
  assert.equal(authorization(apiCalls()[1]), 'Bearer tok-2');
  apiCalls()[1]?.answer(200, {});
  assert.equal((await second).status, 200);
});

test('a write refused with 401 is never sent again', async () => {
  const { request, tokenCalls, apiCalls } = setup();
  const saving = request('POST');
  await settle();
  tokenCalls()[0]?.answer(200, { access_token: 'tok-1' });
  await settle();
  apiCalls()[0]?.answer(401);
  assert.equal((await saving).status, 502);
  await settle();
  assert.equal(apiCalls().length, 1);
});

test("an app that hangs up while the token is fetched doesn't stop the fetch for others", async () => {
  const { upstream, clock, tokenCalls, apiCalls } = setup();
  const handle = createHandler(config(), { fetch: upstream.fetch, clock, log: null });
  const leaving = new AbortController();
  const left = handle(new Request('https://bff.example.com/me', { signal: leaving.signal }), { env });
  const staying = handle(new Request('https://bff.example.com/me'), { env });
  await settle();
  leaving.abort();
  assert.equal((await left).status, 499);
  assert.equal(tokenCalls()[0]?.aborted, false);
  tokenCalls()[0]?.answer(200, { access_token: 'tok-1' });
  await settle();
  apiCalls()[0]?.answer(200, {});
  assert.equal((await staying).status, 200);
  assert.equal(tokenCalls().length, 1);
});
