import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig, type Handle, type RequestMetrics } from '@stackpose/core';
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

test('an access token, the client ID and secret, and the token answer reach no log line, error, metrics report or Server-Timing', async () => {
  const clientEnv = { BILLING_ID: 'client-id-321', BILLING_SECRET: 'client-secret-654' };
  const basic = btoa('client-id-321:client-secret-654');
  const hidden = [...Object.values(clientEnv), basic, 'access-token-987', 'invalid_client_detail'];
  const configFor = (onError: 'fail' | 'partial') => validateConfig({
    version: 1,
    upstreams: {
      billing: {
        baseUrl: 'https://billing.example.com',
        auth: { type: 'oauth2-client-credentials', tokenUrl: 'https://auth.example.com/token', clientId: { secret: 'BILLING_ID' }, clientSecret: { secret: 'BILLING_SECRET' } },
      },
    },
    routes: [{ path: '/bills', steps: { bills: { upstream: 'billing', path: '/bills', onError } }, respond: { bills: '$bills' } }],
  });
  // The token endpoint refuses, echoing what it was sent; then it answers and billing fails, or refuses the token.
  const outcomes: { readonly token: [number, unknown]; readonly billing?: number }[] = [
    { token: [400, { error: 'invalid_client', error_description: 'invalid_client_detail', got: basic }] },
    { token: [200, { access_token: 'access-token-987' }], billing: 503 },
    { token: [200, { access_token: 'access-token-987' }], billing: 401 },
  ];
  // Under fail the app sees the step's error message; under partial, only its code.
  for (const [outcome, onError] of outcomes.flatMap((each) => [[each, 'fail'], [each, 'partial']] as const)) {
    const result = configFor(onError);
    assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
    const upstream = fakeUpstream();
    const lines: string[] = [];
    const reports: RequestMetrics[] = [];
    const handle: Handle = createHandler(result.config, { fetch: upstream.fetch, clock: fakeClock(), log: (line) => void lines.push(line), onMetrics: (report) => void reports.push(report) });
    const responding: Promise<Response> = handle(new Request('https://bff.example.com/bills'), { env: clientEnv });
    await new Promise((resolve) => setTimeout(resolve, 0));
    upstream.call('/token').answer(...outcome.token);
    if (outcome.billing !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const bills = upstream.call('/bills');
      assert.equal((bills.init.headers as Record<string, string>).authorization, 'Bearer access-token-987');
      bills.answer(outcome.billing, { echo: 'Bearer access-token-987' });
    }
    const response: Response = await responding;
    assert.equal(response.status, onError === 'fail' ? 502 : 200);
    const all = await seen(response, lines, reports);
    assert.ok(lines.length > 0 && reports.length === 1, 'expected log lines and a metrics report');
    for (const secret of hidden) assert.doesNotMatch(all, new RegExp(secret), `${secret} leaked with ${JSON.stringify(outcome)} and onError: ${onError}`);
  }
});
