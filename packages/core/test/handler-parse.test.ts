import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig } from '@stackpose/core';

function setup(steps: Record<string, unknown>, respond: unknown, answer: (path: string) => Response) {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/page', steps, respond }] });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const calls: string[] = [];
  const handle = createHandler(result.config, {
    log: null,
    fetch: async (url) => {
      const { pathname, search } = new URL(url);
      calls.push(pathname + search);
      return answer(pathname);
    },
  });
  return { request: () => handle(new Request('https://bff.example.com/page'), { env: {} }), calls };
}

const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } });

test('a text step reaches respond and later templates as a string', async () => {
  const { request, calls } = setup(
    { slug: { upstream: 'api', path: '/slug', parse: 'text' }, page: { upstream: 'api', path: '/pages', query: { slug: '${slug}' } } },
    { slug: '$slug', title: '$page.title' },
    (path) => (path === '/slug' ? new Response('about-us', { headers: { 'content-type': 'text/plain' } }) : new Response('{"title":"About"}', { headers: { 'content-type': 'text/plain' } })),
  );
  const response = await request();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { slug: 'about-us', title: 'About' });
  assert.deepEqual(calls, ['/slug', '/pages?slug=about-us']);
});

test('an HTML page answered with 200 fails a JSON step, or reports it as partial', async () => {
  const failing = setup({ user: { upstream: 'api', path: '/me' } }, '$user', () => html('<html>sign in</html>'));
  const failed = await failing.request();
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { error: { code: 'upstream_invalid_response', message: "the upstream didn't send JSON", step: 'user', status: 200 } });

  const partial = setup({ user: { upstream: 'api', path: '/me', onError: 'partial' } }, { user: '$user' }, () => html('<html>sign in</html>'));
  const answered = await partial.request();
  assert.equal(answered.status, 200);
  assert.equal(answered.headers.get('x-stackpose-partial'), 'true');
  assert.deepEqual(await answered.json(), { _errors: [{ step: 'user', code: 'upstream_invalid_response', status: 200 }] });
});
