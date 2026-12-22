import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepRequest, validateConfig, type Config, type Step } from '@stackpose/core';

function setup(step: Record<string, unknown>, upstream: Record<string, unknown> = {}): { config: Config; step: Step } {
  const result = validateConfig({
    version: 1,
    forwardHeaders: ['authorization', 'accept-language'],
    upstreams: { api: { baseUrl: 'https://api.example.com/v2/', ...upstream } },
    routes: [{ path: '/things/:id', method: 'POST', steps: { user: { upstream: 'api', path: '/me' }, thing: { upstream: 'api', ...step } }, respond: null }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const thing = result.config.routes[0]?.steps.thing;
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
  assert.ok(result.ok, result.ok ? '' : result.error);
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
    return result.ok ? '' : result.error;
  };
  assert.equal(failed({ path: '/x/${user.team}' }), 'path: no value for ${user.team}');
  assert.equal(failed({ path: '/x', query: { q: 'team ${user.team}' } }), 'query.q: no value for ${user.team}');
  assert.equal(failed({ path: '/x', headers: { 'x-a': 'a ${user.team}' } }), 'headers.x-a: no value for ${user.team}');
  assert.equal(failed({ path: '/x' }, { headers: { 'x-key': 'key ${env.MISSING}' } }), 'upstream headers.x-key: no value for ${env.MISSING}');
  assert.equal(failed({ method: 'POST', path: '/x', body: { a: 'a ${user.team}' } }), 'body: no value for ${user.team}');
});
