import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorker } from '@stackpose/cloudflare';

const config = {
  version: 1,
  upstreams: { api: { baseUrl: 'https://api.example.com' } },
  routes: [{ path: '/me', steps: { user: { upstream: 'api', path: '/me' } }, respond: '$user' }],
};

test('a valid config makes a Workers module', () => {
  const worker = createWorker(config);
  assert.equal(typeof worker.fetch, 'function');
});

test('an invalid config throws at start, listing every problem with its path and hint', () => {
  const invalid = {
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com', timout: '1s' } },
    routes: [{ path: '/me', steps: { user: { upstream: 'apu', path: '/me' } }, respond: '$user' }],
  };
  assert.throws(
    () => createWorker(invalid),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        [
          'stackpose config is invalid:',
          '  upstreams.api.timout: is not a known key (did you mean "timeout"?)',
          '  routes[0].steps.user.upstream: must name an upstream (did you mean "api"?)',
        ].join('\n'),
      );
      return true;
    },
  );
});

test('a problem with the whole config is named as the config', () => {
  assert.throws(() => createWorker('version: 1'), { message: 'stackpose config is invalid:\n  the config: must be a map' });
});

test('with no fetch option, the platform fetch is called as a plain function', async (t) => {
  const seen: unknown[] = [];
  t.mock.method(globalThis, 'fetch', function (this: unknown, url: string) {
    // Workers allows a plain call or one on globalThis, and throws "Illegal invocation" for any other object.
    seen.push(this === undefined || this === globalThis, url);
    return Promise.resolve(Response.json({ id: 1 }));
  });
  const response = await createWorker(config).fetch(new Request('https://bff.example.com/me'));
  assert.deepEqual(await response.json(), { id: 1 });
  assert.deepEqual(seen, [true, 'https://api.example.com/me']);
});
