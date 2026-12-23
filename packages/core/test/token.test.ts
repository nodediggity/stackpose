import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestToken, validateConfig, type Auth, type Values } from '@stackpose/core';
import { fakeUpstream, settle } from './fake-upstream.ts';

type OAuth2 = Extract<Auth, { type: 'oauth2-client-credentials' }>;

function auth(extra: Record<string, unknown> = {}): OAuth2 {
  const result = validateConfig({
    version: 1,
    upstreams: {
      api: {
        baseUrl: 'https://api.example.com',
        auth: {
          type: 'oauth2-client-credentials',
          tokenUrl: 'https://auth.example.com/oauth/token',
          clientId: { secret: 'CLIENT_ID' },
          clientSecret: { secret: 'CLIENT_SECRET' },
          ...extra,
        },
      },
    },
    routes: [{ path: '/x', steps: { a: { upstream: 'api', path: '/a' } }, respond: null }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config.upstreams.api?.auth as OAuth2;
}

const env = { CLIENT_ID: 'my client', CLIENT_SECRET: 's3cr:t&' };

async function asked(oauth2: OAuth2, answer: (call: ReturnType<ReturnType<typeof fakeUpstream>['call']>) => void, values: Values = { env }) {
  const upstream = fakeUpstream();
  const result = requestToken(oauth2, values, { fetch: upstream.fetch, signal: new AbortController().signal });
  await settle();
  const call = upstream.calls[0];
  if (call !== undefined) answer(call);
  return { result: await result, call };
}

const good = (call: { answer: (status: number, body?: unknown) => void }) =>
  call.answer(200, { access_token: 'tok-1', token_type: 'Bearer', expires_in: 3600 });

test('the token request is a form POST with HTTP Basic sign-in, its ID and secret form-encoded first', async () => {
  const { call } = await asked(auth(), good);
  assert.equal(call?.url, 'https://auth.example.com/oauth/token');
  assert.equal(call?.init.method, 'POST');
  assert.equal(call?.init.redirect, 'manual');
  const headers = call?.init.headers as Record<string, string>;
  assert.equal(headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(headers.accept, 'application/json');
  assert.equal(headers.authorization, `Basic ${btoa('my+client:s3cr%3At%26')}`);
  assert.equal(call?.init.body, 'grant_type=client_credentials');
});

test('scopes are sent joined by spaces, then audience', async () => {
  const { call } = await asked(auth({ scopes: ['orders.read', 'orders.write'], audience: 'https://orders.api' }), good);
  assert.equal(call?.init.body, 'grant_type=client_credentials&scope=orders.read+orders.write&audience=https%3A%2F%2Forders.api');
});

test('clientAuth: body sends the ID and secret in the form, with no authorization header', async () => {
  const { call } = await asked(auth({ clientAuth: 'body' }), good);
  assert.equal((call?.init.headers as Record<string, string>).authorization, undefined);
  assert.equal(call?.init.body, 'grant_type=client_credentials&client_id=my+client&client_secret=s3cr%3At%26');
});

test('a good answer gives the token and its life in milliseconds', async () => {
  assert.deepEqual((await asked(auth(), good)).result, { ok: true, value: { token: 'tok-1', expiresIn: 3_600_000 } });
  const text = await asked(auth(), (call) => call.answer(200, { access_token: 'tok-2', token_type: 'bearer', expires_in: '120' }));
  assert.deepEqual(text.result, { ok: true, value: { token: 'tok-2', expiresIn: 120_000 } });
  const bare = await asked(auth(), (call) => call.answer(200, { access_token: 'tok-3' }));
  assert.deepEqual(bare.result, { ok: true, value: { token: 'tok-3' } });
});

test('a missing client ID or secret fails before calling, naming the secret', async () => {
  const id = await asked(auth(), good, { env: { CLIENT_SECRET: 'x' } });
  assert.equal(id.call, undefined);
  assert.deepEqual(id.result, { ok: false, error: { code: 'missing_value', message: "the secret CLIENT_ID isn't set" } });
  const secret = await asked(auth(), good, { env: { CLIENT_ID: 'x' } });
  assert.deepEqual(secret.result, { ok: false, error: { code: 'missing_value', message: "the secret CLIENT_SECRET isn't set" } });
});

test('a bad answer fails with upstream_auth_failed, never holding the answer', async () => {
  const failed = async (answer: Parameters<typeof asked>[1]) => {
    const { result } = await asked(auth(), answer);
    assert.equal(result.ok, false);
    if (result.ok) return '';
    assert.equal(result.error.code, 'upstream_auth_failed');
    return result.error.message;
  };
  assert.equal(await failed((call) => call.answer(401, { error: 'invalid_client', secret: 'leak' })), 'the token endpoint answered 401');
  assert.equal(await failed((call) => call.answer(302)), 'the token endpoint answered 302');
  assert.equal(await failed((call) => call.answer(200, { token_type: 'Bearer' })), 'the token answer has no access_token');
  assert.equal(await failed((call) => call.answer(200, { access_token: '' })), 'the token answer has no access_token');
  assert.equal(await failed((call) => call.answer(200, { access_token: 7 })), 'the token answer has no access_token');
  assert.equal(await failed((call) => call.answer(200, [])), 'the token answer has no access_token');
  assert.equal(await failed((call) => call.answer(200, { access_token: 'a\r\nb' })), "the token answer's access_token can't be sent in a header");
  assert.equal(await failed((call) => call.answer(200, { access_token: 'a', token_type: 'mac' })), "the token answer's token_type isn't Bearer");
  assert.equal(await failed((call) => call.answer(200, { access_token: 'a', expires_in: 'soon' })), "the token answer's expires_in isn't a number of seconds");
  assert.equal(await failed((call) => call.answer(200, { access_token: 'a', expires_in: -1 })), "the token answer's expires_in isn't a number of seconds");
  assert.equal(await failed((call) => call.reply(new Response('{not json', { status: 200 }))), "the token answer isn't JSON");
  assert.equal(await failed((call) => call.fail(new TypeError('fetch failed'))), "the token endpoint couldn't be reached");
});

test('a token answer over the size limit fails', async () => {
  const upstream = fakeUpstream();
  const result = requestToken(auth(), { env }, { fetch: upstream.fetch, signal: new AbortController().signal, maxBytes: 10 });
  await settle();
  upstream.calls[0]?.answer(200, { access_token: 'a-long-token' });
  assert.deepEqual(await result, { ok: false, error: { code: 'upstream_auth_failed', message: 'the token answer is over 10 bytes' } });
});

test('an aborted token request says it timed out', async () => {
  const upstream = fakeUpstream();
  const controller = new AbortController();
  const result = requestToken(auth(), { env }, { fetch: upstream.fetch, signal: controller.signal });
  await settle();
  controller.abort(new DOMException('timed out', 'TimeoutError'));
  assert.deepEqual(await result, { ok: false, error: { code: 'upstream_auth_failed', message: 'the token request timed out' } });
  assert.equal(upstream.calls[0]?.aborted, true);
});
