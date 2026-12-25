import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorker, type WorkerOptions } from '@stackpose/cloudflare';

const config = {
  version: 1,
  upstreams: { api: { baseUrl: 'https://api.example.com' } },
  routes: [{ method: 'POST', path: '/echo', steps: { echo: { upstream: 'api', method: 'POST', path: '/echo', body: '${request.body}' } }, respond: '$echo' }],
};
const echo = async (_url: string, init: { readonly body?: string }) => new Response(init.body ?? 'null', { headers: { 'content-type': 'application/json' } });
const worker = (options: WorkerOptions) => createWorker(config, { fetch: echo, ...options });

test('limits that are not positive whole numbers throw at start, naming the option', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '10' as unknown as number]) {
    assert.throws(() => worker({ limits: { requestBytes: bad } }), {
      name: 'TypeError',
      message: 'limits.requestBytes must be a positive whole number of bytes',
    });
    assert.throws(() => worker({ limits: { upstreamBytes: bad } }), {
      name: 'TypeError',
      message: 'limits.upstreamBytes must be a positive whole number of bytes',
    });
    assert.throws(() => worker({ limits: { totalUpstreamBytes: bad } }), {
      name: 'TypeError',
      message: 'limits.totalUpstreamBytes must be a positive whole number of bytes',
    });
  }
});

test('a healthPath that is not null and does not start with / throws at start', () => {
  for (const bad of ['', 'health', 'https://x/health', 7 as unknown as string]) {
    assert.throws(() => worker({ healthPath: bad }), {
      name: 'TypeError',
      message: 'healthPath must start with "/", or be null to turn the health check off',
    });
  }
});

test('good limits apply through the Worker', async () => {
  const limited = worker({ limits: { requestBytes: 10, upstreamBytes: 5 } });
  const post = (body: string) => new Request('https://bff.example.com/echo', { method: 'POST', body, headers: { 'content-type': 'application/json' } });
  assert.equal((await limited.fetch(post('"123456789"'))).status, 413);
  const tooLarge = await limited.fetch(post('"12345"'));
  assert.equal(tooLarge.status, 502);
  assert.equal((await tooLarge.json()).error.code, 'upstream_too_large');
  assert.equal((await limited.fetch(post('"123"'))).status, 200);

  const budgeted = worker({ limits: { totalUpstreamBytes: 5 } });
  const overBudget = await budgeted.fetch(post('"12345"'));
  assert.equal(overBudget.status, 502);
  assert.equal((await overBudget.json()).error.message, "the upstreams' responses to this request are over 5 bytes together");
  assert.equal((await budgeted.fetch(post('"123"'))).status, 200);
});

test('healthPath moves or turns off the health check', async () => {
  const get = (path: string) => new Request(`https://bff.example.com${path}`);
  assert.equal((await worker({}).fetch(get('/__stackpose/health'))).status, 200);
  const moved = worker({ healthPath: '/up' });
  assert.equal((await moved.fetch(get('/up'))).status, 200);
  assert.equal((await moved.fetch(get('/__stackpose/health'))).status, 404);
  assert.equal((await worker({ healthPath: null }).fetch(get('/__stackpose/health'))).status, 404);
});

test('serverTiming: false leaves Server-Timing off; it is on by default', async () => {
  const post = () => new Request('https://bff.example.com/echo', { method: 'POST', body: '1', headers: { 'content-type': 'application/json' } });
  assert.match((await worker({}).fetch(post())).headers.get('server-timing') ?? '', /^echo;dur=\d+, total;dur=\d+$/);
  assert.equal((await worker({ serverTiming: false }).fetch(post())).headers.get('server-timing'), null);
});

test('log takes each failed step line, and null turns logging off', async () => {
  const failing = async () => new Response('down', { status: 503 });
  const lines: string[] = [];
  const post = () => new Request('https://bff.example.com/echo', { method: 'POST', body: '1', headers: { 'content-type': 'application/json' } });
  const logged = createWorker(config, { fetch: failing, log: (line) => void lines.push(line) });
  assert.equal((await logged.fetch(post())).status, 502);
  assert.deepEqual(lines.map((line) => JSON.parse(line).msg), ['step failed']);
  const quiet = createWorker(config, { fetch: failing, log: null });
  const warn = console.warn;
  const warned: unknown[] = [];
  console.warn = (...args: unknown[]) => void warned.push(args);
  try {
    assert.equal((await quiet.fetch(post())).status, 502);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warned, []);
});
