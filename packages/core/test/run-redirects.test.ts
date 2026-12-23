import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { runSteps, validateConfig } from '@stackpose/core';
import { fakeUpstream, outcome, routeConfig, settle } from './fake-upstream.ts';
import { routeOf } from './fixtures.ts';

const input = { request: { params: {}, query: {}, headers: {} }, env: { KEY: 'k1' } };

test('each call asks fetch not to follow redirects', async () => {
  const config = routeConfig({ user: { upstream: 'api', path: '/me' } });
  const upstream = fakeUpstream();
  const running = runSteps(config, routeOf(config), input, { fetch: upstream.fetch });
  await settle();
  assert.equal(upstream.call('/me').init.redirect, 'manual');
  upstream.call('/me').answer(302);
  assert.deepEqual(outcome(await running), {
    ok: false,
    failure: { step: 'user', error: { code: 'upstream_status', message: 'the upstream answered 302', status: 302 } },
  });
});

test("with the platform's fetch, a redirect fails the step and its target is never called", async (t) => {
  const reached: string[] = [];
  const server = createServer((request, response) => {
    reached.push(`${request.url} ${request.headers['x-key'] ?? ''}`);
    if (request.url === '/me') response.writeHead(302, { location: '/elsewhere' }).end();
    else response.writeHead(200, { 'content-type': 'application/json' }).end('{"leaked":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  const result = validateConfig({
    version: 1,
    upstreams: { api: { baseUrl: `http://127.0.0.1:${port}`, headers: { 'x-key': '${env.KEY}' } } },
    routes: [{ path: '/home', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user' }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const run = await runSteps(result.config, routeOf(result.config), input, { fetch });
  assert.equal(run.ok, false);
  assert.deepEqual(reached, ['/me k1']);
});
