import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig, type Config } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

function withUpstream(upstream: unknown): Record<string, unknown> {
  return { ...minimal(), upstreams: { api: upstream } };
}

function accepted(input: unknown): Config {
  const result = validateConfig(input);
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config;
}

const at = (...rest: (string | number)[]) => ['upstreams', 'api', ...rest];

test('an upstream needs a baseUrl', () => {
  assert.deepEqual(problemsOf(withUpstream({})), [{ path: at('baseUrl'), message: 'is required' }]);
});

test('a baseUrl is an http or https URL', () => {
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 42 })), [{ path: at('baseUrl'), message: 'must be a string' }]);
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 'api.example.com' })), [
    { path: at('baseUrl'), message: 'must be a URL', hint: 'such as https://api.example.com/v1' },
  ]);
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 'ftp://files.example.com' })), [{ path: at('baseUrl'), message: 'must use http or https' }]);
});

test('a baseUrl may not have a query, a fragment or credentials', () => {
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 'https://api.example.com/v1?key=1' })), [
    { path: at('baseUrl'), message: "can't have a query", hint: "put query values in each step's query" },
  ]);
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 'https://api.example.com/v1#top' })), [{ path: at('baseUrl'), message: "can't have a fragment" }]);
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 'https://me:secret@api.example.com' })), [
    { path: at('baseUrl'), message: "can't have a username or password", hint: 'send credentials in headers, from ${env.NAME}' },
  ]);
});

test('a baseUrl comes back normalised, without a trailing slash', () => {
  assert.equal(accepted(withUpstream({ baseUrl: 'https://api.example.com/v2/' })).upstreams.api?.baseUrl, 'https://api.example.com/v2');
  assert.equal(accepted(withUpstream({ baseUrl: 'HTTPS://API.example.com' })).upstreams.api?.baseUrl, 'https://api.example.com');
});

test('headers map header names to strings', () => {
  const headers = { authorization: 'Bearer ${env.TOKEN}', 'x-api-key': '${env.API_KEY}' };
  assert.deepEqual(accepted(withUpstream({ baseUrl: 'https://api.example.com', headers })).upstreams.api?.headers, headers);
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 'https://api.example.com', headers: 'x' })), [{ path: at('headers'), message: 'must be a map' }]);
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 'https://api.example.com', headers: { 'x-version': 2, 'bad name': 'x' } })), [
    { path: at('headers', 'x-version'), message: 'must be a string', hint: 'put it in quotes: "2"' },
    { path: at('headers', 'bad name'), message: 'is not a valid header name' },
  ]);
});

test('headers are optional and may be empty', () => {
  assert.equal(accepted(withUpstream({ baseUrl: 'https://api.example.com' })).upstreams.api?.headers, undefined);
  assert.deepEqual(accepted(withUpstream({ baseUrl: 'https://api.example.com', headers: {} })).upstreams.api?.headers, {});
});

test('an unknown key in an upstream is a problem', () => {
  assert.deepEqual(problemsOf(withUpstream({ baseURL: 'https://api.example.com' })), [
    { path: at('baseUrl'), message: 'is required' },
    { path: at('baseURL'), message: 'is not a known key', hint: 'did you mean "baseUrl"?' },
  ]);
});

test("headers can't set connection headers, host or content-length, in any case", () => {
  const connection = "it belongs to one connection, so stackpose never sends it";
  const headers = { Connection: 'close', 'keep-alive': 'x', te: 'x', trailer: 'x', 'Transfer-Encoding': 'chunked', upgrade: 'x', 'proxy-authorization': 'x', 'proxy-authenticate': 'x', Host: 'evil.example.com', 'content-length': '1' };
  assert.deepEqual(problemsOf(withUpstream({ baseUrl: 'https://api.example.com', headers })), [
    ...['Connection', 'keep-alive', 'te', 'trailer', 'Transfer-Encoding', 'upgrade', 'proxy-authorization', 'proxy-authenticate'].map((name) => ({ path: at('headers', name), message: "can't be set", hint: connection })),
    { path: at('headers', 'Host'), message: "can't be set", hint: "each upstream's host comes from its baseUrl" },
    { path: at('headers', 'content-length'), message: "can't be set", hint: 'it is worked out from the body' },
  ]);
});

test("a step's headers can't set them either", () => {
  const config = { ...minimal(), routes: [{ path: '/home', steps: { user: { upstream: 'api', path: '/me', headers: { host: 'x', 'x-ok': 'y' } } }, respond: null }] };
  assert.deepEqual(problemsOf(config), [{ path: ['routes', 0, 'steps', 'user', 'headers', 'host'], message: "can't be set", hint: "each upstream's host comes from its baseUrl" }]);
});

test('pathSlashes is encode or refuse, and is left out unless written', () => {
  const base = { baseUrl: 'https://api.example.com' };
  assert.equal(accepted(withUpstream(base)).upstreams.api?.pathSlashes, undefined);
  for (const value of ['encode', 'refuse'] as const) assert.equal(accepted(withUpstream({ ...base, pathSlashes: value })).upstreams.api?.pathSlashes, value);
  assert.deepEqual(problemsOf(withUpstream({ ...base, pathSlashes: 'drop' })), [{ path: at('pathSlashes'), message: 'must be one of encode, refuse' }]);
});
