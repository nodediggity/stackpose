import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type RequestMetrics } from '@stackpose/core';

function setup(top: Record<string, unknown> = {}) {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [
      {
        path: '/home',
        versions: [
          { range: '>=4.2.0', steps: { user: { upstream: 'api', path: '/v3/me' } }, respond: { v: 3, name: '$user.name' } },
          { range: '>=4.0.0 <4.2.0', steps: { user: { upstream: 'api', path: '/v2/me' } }, respond: { v: 2, name: '$user.name' } },
        ],
      },
      { path: '/plain', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user.name' },
    ],
    ...top,
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const calls: string[] = [];
  const reports: RequestMetrics[] = [];
  const handle = createHandler(result.config, {
    log: null,
    onMetrics: (report) => void reports.push(report),
    fetch: async (url) => {
      calls.push(new URL(url).pathname);
      return Response.json({ name: 'Ada' });
    },
  });
  const request = (headers: Record<string, string> = {}, path = '/home') => handle(new Request(`https://bff.example.com${path}`, { headers }), { env: {} });
  return { request, calls, reports };
}

test("the first range that matches the app's version answers, with that version's steps", async () => {
  const { request, calls } = setup();
  const newer = await request({ 'x-app-version': '4.3.1' });
  assert.equal(newer.status, 200);
  assert.deepEqual(await newer.json(), { v: 3, name: 'Ada' });
  const older = await request({ 'x-app-version': '4.1' });
  assert.deepEqual(await older.json(), { v: 2, name: 'Ada' });
  const beta = await request({ 'x-app-version': '4.2.0-beta.3' });
  assert.deepEqual(await beta.json(), { v: 3, name: 'Ada' });
  assert.deepEqual(calls, ['/v3/me', '/v2/me', '/v3/me']);
});

test('responses to a versioned route vary on the version header, and others don\'t', async () => {
  const { request } = setup({ versionHeader: 'X-Client-Version' });
  assert.equal((await request({ 'x-client-version': '4.3.0' })).headers.get('vary'), 'x-client-version');
  assert.equal((await request({})).headers.get('vary'), 'x-client-version');
  assert.equal((await request({ 'x-client-version': '4.3.0' }, '/plain')).headers.get('vary'), null);
});

test('a missing or invalid version answers 400 invalid_app_version, running nothing', async () => {
  const { request, calls } = setup();
  const missing = await request();
  assert.equal(missing.status, 400);
  assert.deepEqual(await missing.json(), { error: { code: 'invalid_app_version', message: 'the x-app-version header is missing' } });
  const invalid = await request({ 'x-app-version': 'latest' });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: { code: 'invalid_app_version', message: "the x-app-version header isn't a version" } });
  assert.deepEqual(calls, []);
});

test('with missingVersion: default, a missing or invalid version uses defaultVersion', async () => {
  const { request, calls } = setup({ missingVersion: 'default', defaultVersion: '4.0' });
  assert.deepEqual(await (await request()).json(), { v: 2, name: 'Ada' });
  assert.deepEqual(await (await request({ 'x-app-version': 'latest' })).json(), { v: 2, name: 'Ada' });
  assert.deepEqual(calls, ['/v2/me', '/v2/me']);
});

test('a version no range matches answers 400 unsupported_app_version, running nothing', async () => {
  const { request, calls } = setup();
  const response = await request({ 'x-app-version': '3.9' });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: { code: 'unsupported_app_version', message: 'no version of this route serves app version 3.9.0' } });
  assert.deepEqual(calls, []);
});

test("metrics name the range that answered, or null, and only for versioned routes", async () => {
  const { request, reports } = setup();
  await request({ 'x-app-version': '4.1.0' });
  await request({ 'x-app-version': '3.0.0' });
  await request({}, '/plain');
  assert.deepEqual(reports.map((report) => report.version), ['>=4.0.0 <4.2.0', null, undefined]);
  assert.equal('version' in (reports[2] ?? {}), false);
  assert.equal(reports[1]?.code, 'unsupported_app_version');
});

test("a version keeps the route's budget", async () => {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [{ path: '/home', timeout: '50ms', versions: [{ range: '*', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user' }] }],
  });
  assert.ok(result.ok);
  const handle = createHandler(result.config, { log: null, fetch: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))) });
  const response = await handle(new Request('https://bff.example.com/home', { headers: { 'x-app-version': '1' } }), { env: {} });
  assert.equal(response.status, 504);
  assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'budget_exceeded');
});

test('when ranges overlap, the first one written answers', async () => {
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [{
      path: '/home',
      versions: [
        { range: '4.x', steps: { user: { upstream: 'api', path: '/four' } }, respond: 'four' },
        { range: '*', steps: { user: { upstream: 'api', path: '/any' } }, respond: 'any' },
      ],
    }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const handle = createHandler(result.config, { log: null, fetch: async () => Response.json({}) });
  const answer = async (version: string) => (await handle(new Request('https://bff.example.com/home', { headers: { 'x-app-version': version } }), { env: {} })).json();
  assert.deepEqual([await answer('4.3'), await answer('5.0')], ['four', 'any']);
});
