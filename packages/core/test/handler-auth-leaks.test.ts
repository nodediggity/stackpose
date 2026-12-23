import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type RequestMetrics } from '@stackpose/core';
import { fakeClock, fakeUpstream } from './fake-upstream.ts';

const env = { CATALOG_KEY: 'query-key-123', ORDERS_TOKEN: 'bearer-token-456' };
const secrets = [...Object.values(env), 'Bearer app-token-789'];

function setup(onError: 'fail' | 'partial') {
  const result = validateConfig({
    version: 1,
    upstreams: {
      catalog: { baseUrl: 'https://catalog.example.com', auth: { type: 'api-key', in: 'query', name: 'key', value: { secret: 'CATALOG_KEY' } } },
      orders: { baseUrl: 'https://orders.example.com', auth: { type: 'bearer', token: { secret: 'ORDERS_TOKEN' } } },
      me: { baseUrl: 'https://me.example.com', auth: { type: 'forward', header: 'authorization' } },
    },
    routes: [{
      path: '/home',
      steps: {
        items: { upstream: 'catalog', path: '/items', onError },
        orders: { upstream: 'orders', path: '/orders', onError },
        me: { upstream: 'me', path: '/me', onError },
      },
      respond: { items: '$items', orders: '$orders', me: '$me' },
    }],
  });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  const lines: string[] = [];
  const reports: RequestMetrics[] = [];
  const handle = createHandler(result.config, {
    fetch: upstream.fetch,
    clock: fakeClock(),
    log: (line) => void lines.push(line),
    onMetrics: (report) => void reports.push(report),
  });
  return { upstream, lines, reports, handle };
}

async function seen(response: Response, lines: readonly string[], reports: readonly RequestMetrics[]): Promise<string> {
  return [await response.text(), JSON.stringify([...response.headers]), ...lines, JSON.stringify(reports)].join('\n');
}

test('secrets auth sends reach the upstream, and no log line, error, metrics report or Server-Timing', async () => {
  const echoes = { '/items': 'query-key-123', '/orders': 'bearer-token-456', '/me': 'Bearer app-token-789' };
  // Each step fails alone, so its own error is the one the app sees.
  for (const failing of Object.keys(echoes)) {
    for (const onError of ['fail', 'partial'] as const) {
      const { upstream, lines, reports, handle } = setup(onError);
      const responding = handle(new Request('https://bff.example.com/home', { headers: { authorization: 'Bearer app-token-789' } }), { env });
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(upstream.call('/items').url, 'https://catalog.example.com/items?key=query-key-123');
      // The failing upstream echoes what it was sent; the others answer plainly.
      for (const [path, echo] of Object.entries(echoes)) upstream.call(path).answer(path === failing ? 503 : 200, path === failing ? { echo } : { ok: true });
      const response = await responding;
      assert.equal(response.status, onError === 'fail' ? 502 : 200);
      const all = await seen(response, lines, reports);
      assert.ok(lines.length > 0 && reports.length === 1, 'expected log lines and a metrics report');
      for (const secret of secrets) assert.doesNotMatch(all, new RegExp(secret), `${secret} leaked when ${failing} failed with onError: ${onError}`);
    }
  }
});

test('a missing secret is reported by name only', async () => {
  const { lines, reports, handle } = setup('fail');
  const response = await handle(new Request('https://bff.example.com/home'), { env: { ORDERS_TOKEN: 'bearer-token-456' } });
  assert.equal(response.status, 502);
  const all = await seen(response, lines, reports);
  assert.match(all, /missing_value/);
  for (const secret of secrets) assert.doesNotMatch(all, new RegExp(secret));
});
