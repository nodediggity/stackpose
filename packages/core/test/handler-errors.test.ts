import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler, validateConfig } from '@stackpose/core';
import { fakeClock, fakeUpstream, settle } from './fake-upstream.ts';

const env = {};

function handler(steps: Record<string, unknown>, respond: unknown = { user: '$user' }, route: Record<string, unknown> = {}) {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/home', method: 'POST', steps, respond, ...route }] });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  const clock = fakeClock();
  return { upstream, clock, handle: createHandler(result.config, { fetch: upstream.fetch, clock }) };
}

function handlerWith(limits: { requestBytes?: number; upstreamBytes?: number }) {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/home', method: 'POST', steps: { user: { upstream: 'api', path: '/me' } }, respond: { user: '$user' } }] });
  assert.ok(result.ok);
  const upstream = fakeUpstream();
  return { upstream, handle: createHandler(result.config, { fetch: upstream.fetch, clock: fakeClock(), limits }) };
}

const post = (body?: string) =>
  new Request('https://bff.example.com/home', { method: 'POST', ...(body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }) });

async function expectError(response: Response, status: number, error: Record<string, unknown>) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { error });
}

test("an upstream's error status gives 502, naming the step and the status, never the upstream's body", async () => {
  const { upstream, handle } = handler({ user: { upstream: 'api', path: '/me' } });
  const responding = handle(post(), { env });
  await settle();
  upstream.call('/me').answer(503, { secret: 'internal stack trace' });
  await expectError(await responding, 502, { code: 'upstream_status', message: 'the upstream answered 503', step: 'user', status: 503 });
});

test('an unreachable upstream, an invalid answer and a missing value give 502', async () => {
  const unreachable = handler({ user: { upstream: 'api', path: '/me' } });
  let responding = unreachable.handle(post(), { env });
  await settle();
  unreachable.upstream.call('/me').fail(new TypeError('fetch failed: https://internal.example'));
  await expectError(await responding, 502, { code: 'upstream_unreachable', message: "the upstream couldn't be reached", step: 'user' });

  const invalid = handler({ user: { upstream: 'api', path: '/me' } });
  responding = invalid.handle(post(), { env });
  await settle();
  invalid.upstream.call('/me').reply(new Response('<html>oops', { headers: { 'content-type': 'application/json' } }));
  await expectError(await responding, 502, { code: 'upstream_invalid_response', message: "the upstream didn't send JSON", step: 'user', status: 200 });

  const missing = handler({ user: { upstream: 'api', path: '/me' }, feed: { upstream: 'api', path: '/feed/${user.id}' } });
  responding = missing.handle(post(), { env });
  await settle();
  missing.upstream.call('/me').answer(200, { name: 'Ada' });
  await expectError(await responding, 502, { code: 'missing_value', message: 'path: no value for ${user.id}', step: 'feed' });
});

test('a timeout and a spent budget give 504', async () => {
  const timeout = handler({ user: { upstream: 'api', path: '/me', timeout: '1s' } });
  let responding = timeout.handle(post(), { env });
  await timeout.clock.advance(1_000);
  await expectError(await responding, 504, { code: 'upstream_timeout', message: 'no answer within 1000ms', step: 'user' });

  const budget = handler({ user: { upstream: 'api', path: '/me', onError: 'omit' } }, { user: '$user' }, { timeout: '2s' });
  responding = budget.handle(post(), { env });
  await budget.clock.advance(2_000);
  await expectError(await responding, 504, { code: 'budget_exceeded', message: 'no response within 2000ms' });
});

test('respond with no value gives 502', async () => {
  const { upstream, handle } = handler({ user: { upstream: 'api', path: '/me', onError: 'omit' } }, '$user');
  const responding = handle(post(), { env });
  await settle();
  upstream.call('/me').answer(500);
  await expectError(await responding, 502, { code: 'empty_response', message: 'respond has no value' });
});

test("a request body that isn't valid JSON gives 400, calling no upstream", async () => {
  const { upstream, handle } = handler({ user: { upstream: 'api', path: '/me' } });
  await expectError(await handle(post('{"a":'), { env }), 400, { code: 'invalid_json', message: "the request's body is not valid JSON" });
  assert.equal(upstream.calls.length, 0);
});

test("a request the app abandons stops its steps and is answered 499, which no app sees", async () => {
  const { upstream, handle } = handler({ user: { upstream: 'api', path: '/me' } });
  const app = new AbortController();
  const responding = handle(new Request('https://bff.example.com/home', { method: 'POST', signal: app.signal }), { env });
  await settle();
  app.abort();
  await expectError(await responding, 499, { code: 'cancelled', message: 'the request was cancelled' });
  assert.equal(upstream.call('/me').aborted, true);
});

test('a request the app abandons while its body is being read is answered 499, not 400', async () => {
  const { upstream, handle } = handler({ user: { upstream: 'api', path: '/me' } });
  const app = new AbortController();
  let sending!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (controller) => void (sending = controller) });
  const request = new Request('https://bff.example.com/home', {
    method: 'POST',
    body,
    duplex: 'half',
    headers: { 'content-type': 'application/json' },
    signal: app.signal,
  } as RequestInit);
  const responding = handle(request, { env });
  sending.enqueue(new TextEncoder().encode('{"half":'));
  await settle();
  app.abort();

  await expectError(await responding, 499, { code: 'cancelled', message: 'the request was cancelled' });
  assert.equal(upstream.calls.length, 0);
});

test('a request already abandoned is answered 499 without waiting for its body', async () => {
  const { handle } = handler({ user: { upstream: 'api', path: '/me' } });
  const body = new ReadableStream<Uint8Array>({});
  const request = new Request('https://bff.example.com/home', {
    method: 'POST',
    body,
    duplex: 'half',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.abort(),
  } as RequestInit);

  await expectError(await handle(request, { env }), 499, { code: 'cancelled', message: 'the request was cancelled' });
});

test("an answered request leaves no listener on the request's signal", async () => {
  const { upstream, handle } = handler({ user: { upstream: 'api', path: '/me' } });
  const request = post('{"a":1}');
  let listening = 0;
  const add = request.signal.addEventListener.bind(request.signal);
  const remove = request.signal.removeEventListener.bind(request.signal);
  request.signal.addEventListener = ((type: string, listener: EventListener) => {
    listening += 1;
    add(type, listener);
  }) as typeof request.signal.addEventListener;
  request.signal.removeEventListener = ((type: string, listener: EventListener) => {
    listening -= 1;
    remove(type, listener);
  }) as typeof request.signal.removeEventListener;
  const responding = handle(request, { env });
  await settle();
  upstream.call('/me').answer(200, {});
  assert.equal((await responding).status, 200);
  assert.equal(listening, 0);
});

test('a request body over 1 MB is answered 413, with no upstream called', async () => {
  const { upstream, handle } = handler({ user: { upstream: 'api', path: '/me' } });
  const response = await handle(post(`"${'a'.repeat(1_000_000)}"`), { env });
  assert.ok(response.headers.has('server-timing'));
  await expectError(response, 413, { code: 'request_too_large', message: "the request's body is over 1 MB" });
  await settle();
  assert.equal(upstream.calls.length, 0);
});

test('limits changes the most a request and an upstream may send', async () => {
  const { upstream, handle } = handlerWith({ requestBytes: 10, upstreamBytes: 2_000_000 });
  await expectError(await handle(post('"123456789"'), { env }), 413, { code: 'request_too_large', message: "the request's body is over 10 bytes" });
  const fits = handle(post('"12345678"'), { env });
  await settle();
  upstream.call('/me').reply(new Response('[]', { headers: { 'content-type': 'application/json', 'content-length': '2000001' } }));
  await expectError(await fits, 502, { code: 'upstream_too_large', message: "the upstream's response is over 2 MB", step: 'user', status: 200 });
});

test('a limit left out keeps its default', async () => {
  const { handle } = handlerWith({ upstreamBytes: 10 });
  await expectError(await handle(post(`"${'a'.repeat(1_000_000)}"`), { env }), 413, { code: 'request_too_large', message: "the request's body is over 1 MB" });
});

test('a header value with a line break gives 502 invalid_value, and no upstream is called', async () => {
  const { upstream, handle } = handler({ user: { upstream: 'api', path: '/me', headers: { 'x-name': '${request.body.name}' } } });
  const response = await handle(post('{"name":"ada\\r\\nx-admin: true"}'), { env });
  await expectError(response, 502, { code: 'invalid_value', message: "headers.x-name: the value has a line break or NUL, which a header can't hold", step: 'user' });
  await settle();
  assert.equal(upstream.calls.length, 0);
});

/** A route whose steps read nothing of each other, so they run, and hold their answers, at the same time. */
function parallelSteps(names: readonly string[], limits?: { totalUpstreamBytes?: number }) {
  const steps = Object.fromEntries(names.map((name) => [name, { upstream: 'api', path: `/${name}`, parse: 'text' }]));
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/fan', steps, respond: { done: true } }] });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const upstream = fakeUpstream();
  return { upstream, handle: createHandler(result.config, { fetch: upstream.fetch, clock: fakeClock(), ...(limits === undefined ? {} : { limits }) }) };
}

const text = (body: string) => new Response(body, { headers: { 'content-type': 'text/plain' } });

test("a request's upstream answers can't together pass totalUpstreamBytes, though each is under upstreamBytes", async () => {
  const { upstream, handle } = parallelSteps(['a', 'b'], { totalUpstreamBytes: 10 });
  const responding = handle(new Request('https://bff.example.com/fan'), { env });
  await settle();
  upstream.call('/a').reply(text('123456'));
  await settle();
  upstream.call('/b').reply(text('12345'));
  await expectError(await responding, 502, { code: 'upstream_too_large', message: "the upstreams' responses to this request are over 10 bytes together", step: 'b', status: 200 });
});

test('the request-wide budget is 16 MB unless set, so 20 parallel steps of 5 MB each cannot all be held', async () => {
  const names = ['a', 'b', 'c', 'd'];
  // Four answers of exactly 4 MB fill the 16 MB budget, and are read.
  const fits = parallelSteps(names);
  const filling = fits.handle(new Request('https://bff.example.com/fan'), { env });
  await settle();
  for (const name of names) fits.upstream.call(`/${name}`).reply(text('x'.repeat(4_000_000)));
  assert.equal((await filling).status, 200);

  // One byte more is refused, though every answer is under the 5 MB each may hold.
  const over = parallelSteps(names);
  const passing = over.handle(new Request('https://bff.example.com/fan'), { env });
  await settle();
  for (const name of names) over.upstream.call(`/${name}`).reply(text('x'.repeat(name === 'd' ? 4_000_001 : 4_000_000)));
  const { error } = (await (await passing).json()) as { error: { code: string; message: string } };
  assert.equal(error.code, 'upstream_too_large');
  assert.equal(error.message, "the upstreams' responses to this request are over 16 MB together");
});
