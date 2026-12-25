import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepRequest, validateConfig, type Config, type Step } from '@stackpose/core';
import { routeOf } from './fixtures.ts';

function setup(step: Record<string, unknown>, upstream: Record<string, unknown> = {}): { config: Config; step: Step } {
  const result = validateConfig({
    version: 1,
    forwardHeaders: ['authorization', 'accept-language'],
    upstreams: { api: { baseUrl: 'https://api.example.com/v2/', ...upstream } },
    routes: [{ path: '/things/:id', method: 'POST', steps: { user: { upstream: 'api', path: '/me' }, thing: { upstream: 'api', ...step } }, respond: null }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const thing = routeOf(result.config).steps.thing;
  assert.ok(thing);
  return { config: result.config, step: thing };
}

const values = {
  request: {
    params: { id: 'a b/c' },
    query: { q: 'tea & cake', empty: '' },
    headers: { authorization: 'Bearer abc' },
    body: { postId: 7, tags: ['x'] },
  },
  env: { KEY: 'k1' },
  user: { id: 'u1', team: null },
};

function built(step: Record<string, unknown>, upstream: Record<string, unknown> = {}) {
  const { config, step: read } = setup(step, upstream);
  const result = stepRequest(config, read, values);
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return result.value;
}

test('the URL is the base URL, its prefix and the rendered path, with the query in written order', () => {
  const request = built({ path: '/things/${request.params.id}?fixed=1', query: { q: '${request.query.q}', limit: 3, fresh: true, by: 'user ${user.id}' } });
  assert.equal(request.method, 'GET');
  assert.equal(request.url, 'https://api.example.com/v2/things/a%20b%2Fc?fixed=1&q=tea+%26+cake&limit=3&fresh=true&by=user+u1');
});

test('a query pair or header whose whole value is missing is left out', () => {
  const request = built({
    path: '/x',
    query: { team: '${user.team}', gone: '${request.query.nope}', empty: '${request.query.empty}' },
    headers: { 'accept-language': '${request.headers.accept-language}', 'x-team': '${user.team}' },
  });
  assert.equal(request.url, 'https://api.example.com/v2/x?empty=');
  assert.deepEqual(request.headers, { accept: 'application/json' });
});

test("headers are accept, then the upstream's, then the step's, matched in any case", () => {
  const request = built(
    { path: '/x', headers: { Accept: 'text/plain', authorization: '${request.headers.authorization}', 'X-Trace': 'step' } },
    { headers: { 'x-key': '${env.KEY}', 'x-trace': 'upstream', 'X-Only-Upstream': 'yes' } },
  );
  assert.deepEqual(request.headers, {
    accept: 'text/plain',
    'x-key': 'k1',
    'x-trace': 'step',
    'x-only-upstream': 'yes',
    authorization: 'Bearer abc',
  });
});

test('a body is sent as JSON, with a content type the step can replace', () => {
  const json = built({ method: 'POST', path: '/likes', body: { postId: '${request.body.postId}', tags: '${request.body.tags}', gone: '${user.team}' } });
  assert.equal(json.method, 'POST');
  assert.equal(json.body, '{"postId":7,"tags":["x"]}');
  assert.equal(json.headers['content-type'], 'application/json');

  const own = built({ method: 'PUT', path: '/likes', body: { a: 1 }, headers: { 'Content-Type': 'application/merge-patch+json' } });
  assert.equal(own.headers['content-type'], 'application/merge-patch+json');

  const nothing = built({ method: 'POST', path: '/likes', body: '${user.team}' });
  assert.equal(nothing.body, undefined);
  assert.equal('content-type' in nothing.headers, false);

  const none = built({ method: 'DELETE', path: '/likes' });
  assert.equal(none.body, undefined);
  assert.equal('content-type' in none.headers, false);
});

test("a value that can't be rendered fails the step, saying where", () => {
  const failed = (step: Record<string, unknown>, upstream: Record<string, unknown> = {}) => {
    const { config, step: read } = setup(step, upstream);
    const result = stepRequest(config, read, values);
    assert.equal(result.ok, false);
    if (result.ok) return '';
    assert.equal(result.error.code, 'missing_value');
    return result.error.message;
  };
  assert.equal(failed({ path: '/x/${user.team}' }), 'path: no value for ${user.team}');
  assert.equal(failed({ path: '/x', query: { q: 'team ${user.team}' } }), 'query.q: no value for ${user.team}');
  assert.equal(failed({ path: '/x', headers: { 'x-a': 'a ${user.team}' } }), 'headers.x-a: no value for ${user.team}');
  assert.equal(failed({ path: '/x' }, { headers: { 'x-key': 'key ${env.MISSING}' } }), 'upstream headers.x-key: no value for ${env.MISSING}');
  assert.equal(failed({ method: 'POST', path: '/x', body: { a: 'a ${user.team}' } }), 'body: no value for ${user.team}');
});

test("a header value with a line break or NUL fails the step, since a header can't hold one", () => {
  const invalid = (where: string) => ({ ok: false, error: { code: 'invalid_value', message: `${where}: the value has a line break or NUL, which a header can't hold` } });
  for (const bad of ['a\nb', 'a\rb', 'a\r\nx-admin: 1', 'a\u0000b']) {
    const sent = { ...values, request: { ...values.request, query: { q: bad } } };
    const { config, step } = setup({ path: '/x', headers: { 'x-q': '${request.query.q}' } });
    assert.deepEqual(stepRequest(config, step, sent), invalid('headers.x-q'), JSON.stringify(bad));
    const upstream = setup({ path: '/x' }, { headers: { 'x-key': 'k ${env.KEY}' } });
    assert.deepEqual(stepRequest(upstream.config, upstream.step, { ...values, env: { KEY: bad } }), invalid('upstream headers.x-key'), JSON.stringify(bad));
  }
  const fine = setup({ path: '/x', query: { q: '${request.query.q}' }, headers: { 'x-q': 'tab\there' } });
  assert.ok(stepRequest(fine.config, fine.step, { ...values, request: { ...values.request, query: { q: 'a\nb' } } }).ok);
});

test('a header written as { secret } sends the secret, from an upstream or a step', () => {
  const request = built({ path: '/me', headers: { 'x-step-key': { secret: 'KEY' } } }, { headers: { 'x-api-key': { secret: 'KEY' } } });
  assert.equal(request.headers['x-api-key'], 'k1');
  assert.equal(request.headers['x-step-key'], 'k1');
});

test('a secret that is not set fails the step, naming the secret and no value', () => {
  const { config, step } = setup({ path: '/me', headers: { 'x-key': { secret: 'MISSING_KEY' } } });
  assert.deepEqual(stepRequest(config, step, values), {
    ok: false,
    error: { code: 'missing_value', message: "headers.x-key: the secret MISSING_KEY isn't set" },
  });
});

test("a secret that isn't text, or only comes from Object's prototype, isn't set", () => {
  const { config, step } = setup({ path: '/me', headers: { 'x-key': { secret: 'CACHE' } } });
  const missing = (env: object) => stepRequest(config, step, { ...values, env });
  assert.deepEqual(missing({ CACHE: { get() {} } }), { ok: false, error: { code: 'missing_value', message: "headers.x-key: the secret CACHE isn't set" } });
  const prototyped = setup({ path: '/me', headers: { 'x-key': { secret: 'T' } } });
  const env = Object.create({ T: 'inherited' }) as object;
  assert.equal(stepRequest(prototyped.config, prototyped.step, { ...values, env }).ok, false);
});

test('a text step sends accept: */*, and an accept the upstream or step writes still wins', () => {
  assert.equal(built({ path: '/x', parse: 'text' }).headers.accept, '*/*');
  assert.equal(built({ path: '/x', parse: 'text' }, { headers: { Accept: 'text/html' } }).headers.accept, 'text/html');
  assert.equal(built({ path: '/x', parse: 'text', headers: { accept: 'text/csv' } }).headers.accept, 'text/csv');
  assert.equal(built({ path: '/x' }).headers.accept, 'application/json');
});

test('an upstream with pathSlashes: refuse fails a step whose path value holds a / or \\, naming the reference', () => {
  const { config, step } = setup({ path: '/things/${request.params.id}' }, { pathSlashes: 'refuse' });
  const refused = { ok: false, error: { code: 'invalid_value', message: 'path: ${request.params.id} holds a / or \\, which this upstream refuses in a path' } };
  assert.deepEqual(stepRequest(config, step, values), refused);
  const withId = (id: string) => ({ ...values, request: { ...values.request, params: { id } } });
  assert.deepEqual(stepRequest(config, step, withId('a\\b')), refused);
  const plain = stepRequest(config, step, withId('a b'));
  assert.ok(plain.ok);
  assert.equal(plain.value.url, 'https://api.example.com/v2/things/a%20b');
});

test("pathSlashes: refuse reads only the values put into the path, not the path's own slashes", () => {
  const request = built({ path: '/things/x/${user.id}', query: { q: '${request.params.id}' } }, { pathSlashes: 'refuse' });
  assert.equal(request.url, 'https://api.example.com/v2/things/x/u1?q=a+b%2Fc');
});

test('pathSlashes: encode, the default, sends a / in a value as %2F, in its one segment', () => {
  assert.equal(built({ path: '/things/${request.params.id}' }, { pathSlashes: 'encode' }).url, 'https://api.example.com/v2/things/a%20b%2Fc');
  assert.equal(built({ path: '/things/${request.params.id}' }).url, 'https://api.example.com/v2/things/a%20b%2Fc');
});
