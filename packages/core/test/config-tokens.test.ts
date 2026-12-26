import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Config } from '@stackpose/core';
import { problemsOf } from './fixtures.ts';

const tokens = { issuer: 'https://auth.example.com/', audience: 'my-app', jwks: 'https://auth.example.com/.well-known/jwks.json' };

function config(route: Record<string, unknown> = {}, top: Record<string, unknown> = { tokens }): Record<string, unknown> {
  return {
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [{ path: '/home', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me', ...route }],
    ...top,
  };
}

function accepted(input: unknown): Config {
  const result = validateConfig(input);
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

test('tokens says whose tokens to accept: the issuer, the audience and where its keys are, with defaults left out', () => {
  assert.deepEqual(accepted(config()).tokens, tokens);
  const full = { ...tokens, algorithms: ['RS256', 'ES256'], header: 'X-Token', leeway: '30s' };
  assert.deepEqual(accepted(config({}, { tokens: full })).tokens, { ...tokens, algorithms: ['RS256', 'ES256'], header: 'x-token', leeway: 30_000 });
  assert.equal(accepted(config({}, {})).tokens, undefined);
});

test('tokens needs an issuer, an audience and keys over https', () => {
  assert.deepEqual(problemsOf(config({}, { tokens: { audience: 'a', jwks: tokens.jwks } })), [{ path: ['tokens', 'issuer'], message: 'is required' }]);
  assert.deepEqual(problemsOf(config({}, { tokens: { ...tokens, audience: '' } })), [{ path: ['tokens', 'audience'], message: "can't be empty" }]);
  assert.deepEqual(problemsOf(config({}, { tokens: { ...tokens, jwks: 'http://auth.example.com/jwks.json' } })), [
    { path: ['tokens', 'jwks'], message: 'must use https', hint: 'the keys decide whose tokens are accepted; plain http is only for localhost' },
  ]);
  assert.ok(validateConfig(config({}, { tokens: { ...tokens, jwks: 'http://localhost:8787/jwks.json' } })).ok);
  assert.deepEqual(problemsOf(config({}, { tokens: { ...tokens, jwks: 'https://user:pw@auth.example.com/jwks' } })), [{ path: ['tokens', 'jwks'], message: "can't have a username or password" }]);
});

test('algorithms are public-key ones only, and leeway is at most 5m', () => {
  assert.deepEqual(problemsOf(config({}, { tokens: { ...tokens, algorithms: ['HS256'] } })), [
    { path: ['tokens', 'algorithms', 0], message: 'must be one of RS256, PS256, ES256, EdDSA', hint: 'did you mean "RS256"?' },
  ]);
  assert.deepEqual(problemsOf(config({}, { tokens: { ...tokens, algorithms: ['none'] } })), [
    { path: ['tokens', 'algorithms', 0], message: 'must be one of RS256, PS256, ES256, EdDSA' },
  ]);
  assert.deepEqual(problemsOf(config({}, { tokens: { ...tokens, leeway: '6m' } })), [{ path: ['tokens', 'leeway'], message: 'must be at most 5m' }]);
  assert.deepEqual(problemsOf(config({}, { tokens: { ...tokens, header: 'host' } })), [
    { path: ['tokens', 'header'], message: "can't be forwarded", hint: "each upstream's host comes from its baseUrl" },
  ]);
});

test('a route may say token: required, optional or none; without tokens, it may not say token', () => {
  for (const token of ['required', 'optional', 'none']) assert.equal(accepted(config({ token })).routes[0]?.token, token);
  assert.equal(accepted(config()).routes[0]?.token, undefined);
  assert.deepEqual(problemsOf(config({ token: 'always' })), [{ path: ['routes', 0, 'token'], message: 'must be one of required, optional, none' }]);
  assert.deepEqual(problemsOf(config({ token: 'required' }, {})), [{ path: ['routes', 0, 'token'], message: 'only applies with tokens', hint: 'add tokens to say whose tokens to accept' }]);
});

test("a token can't be set on a version, since anyone can send any app version", () => {
  const versioned = config({ steps: undefined, respond: undefined, versions: [{ range: '>=1', token: 'none', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me' }] });
  delete (versioned.routes as Record<string, unknown>[])[0]?.steps;
  delete (versioned.routes as Record<string, unknown>[])[0]?.respond;
  assert.deepEqual(problemsOf(versioned), [
    { path: ['routes', 0, 'versions', 0, 'token'], message: 'is not a known key', hint: "token belongs to the route: anyone can send any app version, so a version can't skip the check" },
  ]);
});

test('steps and respond can read the token\'s claims, on a route that checks a token', () => {
  const reading = { path: '/me', steps: { me: { upstream: 'api', path: '/users/${request.claims.sub}', query: { org: '${request.claims.org.id}' }, headers: { 'x-role': '${request.claims.roles.0}' } } }, respond: { me: '$me', sub: '$request.claims.sub' } };
  accepted(config(reading));
  accepted(config({ ...reading, token: 'optional' }));
  assert.deepEqual(problemsOf(config({ ...reading, token: 'none' })), [
    { path: ['routes', 0, 'steps', 'me', 'path'], message: "${request.claims.sub} needs the route to check a token", hint: 'remove token: none' },
    { path: ['routes', 0, 'steps', 'me', 'query', 'org'], message: "${request.claims.org.id} needs the route to check a token", hint: 'remove token: none' },
    { path: ['routes', 0, 'steps', 'me', 'headers', 'x-role'], message: "${request.claims.roles.0} needs the route to check a token", hint: 'remove token: none' },
    { path: ['routes', 0, 'respond', 'sub'], message: "$request.claims.sub needs the route to check a token", hint: 'remove token: none' },
  ]);
  assert.deepEqual(problemsOf(config(reading, {})), [
    { path: ['routes', 0, 'steps', 'me', 'path'], message: "${request.claims.sub} needs the route to check a token", hint: 'add tokens to say whose tokens to accept' },
    { path: ['routes', 0, 'steps', 'me', 'query', 'org'], message: "${request.claims.org.id} needs the route to check a token", hint: 'add tokens to say whose tokens to accept' },
    { path: ['routes', 0, 'steps', 'me', 'headers', 'x-role'], message: "${request.claims.roles.0} needs the route to check a token", hint: 'add tokens to say whose tokens to accept' },
    { path: ['routes', 0, 'respond', 'sub'], message: "$request.claims.sub needs the route to check a token", hint: 'add tokens to say whose tokens to accept' },
  ]);
  assert.deepEqual(problemsOf(config({ steps: { me: { upstream: 'api', path: '/me', query: { x: '${request.claims}' } } } })), [
    { path: ['routes', 0, 'steps', 'me', 'query', 'x'], message: '${request.claims} must name a claim', hint: 'such as ${request.claims.sub}' },
  ]);
});

test("an upstream's headers can't read claims, since they apply to every route", () => {
  const input = config({}, { tokens, upstreams: { api: { baseUrl: 'https://api.example.com', headers: { 'x-user': '${request.claims.sub}' } } } });
  assert.deepEqual(problemsOf(input), [
    { path: ['upstreams', 'api', 'headers', 'x-user'], message: "${request.claims.sub} can't be read in an upstream's headers", hint: "they apply to every route, so they read only env and request.headers; use a step's headers for the rest" },
  ]);
});

test('a cached route that reads claims must require a token, and needs no vary for them', () => {
  const reading = { path: '/me', steps: { me: { upstream: 'api', path: '/users/${request.claims.sub}' } }, respond: '$me', cache: { ttl: '1m' } };
  accepted(config(reading));
  accepted(config({ ...reading, token: 'required' }));
  assert.deepEqual(problemsOf(config({ ...reading, token: 'optional' })), [
    { path: ['routes', 0, 'cache'], message: "can't be used on a route whose token is optional when it reads claims", hint: 'make its token required, or stop reading request.claims' },
  ]);
});
