import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, stepRequest, validateConfig, type Config } from '@stackpose/core';
import { routeOf } from './fixtures.ts';

function configWith(auth: unknown, extra: Record<string, unknown> = {}): Config {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com', ...(auth === undefined ? {} : { auth }), ...extra }, other: { baseUrl: 'https://other.example.com' } },
    routes: [{ path: '/me', steps: { me: { upstream: 'api', path: '/me', query: { fields: 'name' } }, more: { upstream: 'other', path: '/more' } }, respond: '$me' }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

const env = { API_KEY: 'k-123', TOKEN: 't-456' };

function sent(auth: unknown, credentials: { readonly [name: string]: string } = {}, values: Record<string, unknown> = { env }) {
  const config = configWith(auth);
  const step = routeOf(config).steps.me;
  assert.ok(step);
  const built = stepRequest(config, step, { request: { params: {}, query: {}, headers: {} }, ...values }, credentials);
  assert.ok(built.ok, built.ok ? '' : built.error.message);
  return built.value;
}

test('none and no auth send nothing more', () => {
  assert.deepEqual(sent({ type: 'none' }, { authorization: 'Bearer app' }).headers, { accept: 'application/json' });
  assert.deepEqual(sent(undefined, { authorization: 'Bearer app' }).headers, { accept: 'application/json' });
});

test("forward sends the app's header with its own name", () => {
  assert.equal(sent({ type: 'forward', header: 'Authorization' }, { authorization: 'Bearer app' }).headers.authorization, 'Bearer app');
});

test("forward sends nothing when the app didn't send the header", () => {
  assert.deepEqual(sent({ type: 'forward', header: 'authorization' }).headers, { accept: 'application/json' });
});

test('api-key sends the secret in a header, or after the query', () => {
  assert.equal(sent({ type: 'api-key', in: 'header', name: 'X-Api-Key', value: { secret: 'API_KEY' } }).headers['x-api-key'], 'k-123');
  const inQuery = sent({ type: 'api-key', in: 'query', name: 'key', value: { secret: 'API_KEY' } });
  assert.equal(inQuery.url, 'https://api.example.com/me?fields=name&key=k-123');
  assert.equal(inQuery.headers.key, undefined);
});

test("an api-key in the query replaces a value of the same name the step wrote", () => {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com', auth: { type: 'api-key', in: 'query', name: 'key', value: { secret: 'API_KEY' } } } },
    routes: [{ path: '/me', steps: { me: { upstream: 'api', path: '/me?key=fixed', query: { key: 'mine' } } }, respond: '$me' }],
  });
  assert.ok(result.ok);
  const step = routeOf(result.config).steps.me;
  assert.ok(step);
  const built = stepRequest(result.config, step, { env });
  assert.ok(built.ok);
  assert.equal(built.value.url, 'https://api.example.com/me?key=k-123');
});

test('bearer sends authorization: Bearer and the secret', () => {
  assert.equal(sent({ type: 'bearer', token: { secret: 'TOKEN' } }).headers.authorization, 'Bearer t-456');
});

test('an auth secret that is not set fails the step, naming the secret', () => {
  const config = configWith({ type: 'bearer', token: { secret: 'NOPE' } });
  const step = routeOf(config).steps.me;
  assert.ok(step);
  assert.deepEqual(stepRequest(config, step, { env }), { ok: false, error: { code: 'missing_value', message: "auth: the secret NOPE isn't set" } });
});

test("an auth secret with a line break isn't sent", () => {
  const config = configWith({ type: 'api-key', in: 'header', name: 'x-api-key', value: { secret: 'API_KEY' } });
  const step = routeOf(config).steps.me;
  assert.ok(step);
  assert.equal(stepRequest(config, step, { env: { API_KEY: 'k\r\nx-evil: 1' } }).ok, false);
});

test("the handler forwards the app's header to its upstream only, without forwardHeaders", async () => {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const handle = createHandler(configWith({ type: 'forward', header: 'authorization' }), {
    log: null,
    fetch: async (url, init) => {
      calls.push({ url: String(url), headers: Object.fromEntries(new Headers(init?.headers)) });
      return Response.json({ name: 'Ada' });
    },
  });
  const response = await handle(new Request('https://bff.example.com/me', { headers: { authorization: 'Bearer app' } }), { env: {} });
  assert.equal(response.status, 200);
  const by = (host: string) => calls.find((call) => call.url.includes(host))?.headers;
  assert.equal(by('api.example.com')?.authorization, 'Bearer app');
  assert.equal(by('other.example.com')?.authorization, undefined);
});

test("forward never sends a credential that only comes from Object's prototype", () => {
  const credentials = Object.create({ authorization: 'Bearer inherited' }) as { readonly [name: string]: string };
  assert.equal(sent({ type: 'forward', header: 'authorization' }, credentials).headers.authorization, undefined);
});

test('an api-key with a line break in the query is percent-encoded, as any query value is', () => {
  const inQuery = sent({ type: 'api-key', in: 'query', name: 'key', value: { secret: 'API_KEY' } }, {}, { env: { API_KEY: 'k\nx' } });
  assert.equal(inQuery.url, 'https://api.example.com/me?fields=name&key=k%0Ax');
});

test('oauth2-client-credentials sends the token it is given as a bearer token, and fails without one', () => {
  const oauth2 = { type: 'oauth2-client-credentials', tokenUrl: 'https://auth.example.com/token', clientId: { secret: 'ID' }, clientSecret: { secret: 'SECRET' } };
  const config = configWith(oauth2);
  const step = routeOf(config).steps.me;
  assert.ok(step);
  const values = { request: { params: {}, query: {}, headers: {} }, env };
  const built = stepRequest(config, step, values, {}, 'tok-1');
  assert.equal(built.ok && built.value.headers.authorization, 'Bearer tok-1');
  assert.deepEqual(stepRequest(config, step, values), { ok: false, error: { code: 'missing_value', message: 'auth: no access token was fetched' } });
});
