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
  const headers = { authorization: '${request.headers.authorization}', 'x-api-key': '${env.API_KEY}' };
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
