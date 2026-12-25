import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byteBudget, readResponse } from '@stackpose/core';

const json = (body: string, status = 200, type = 'application/json') => new Response(body, { status, headers: { 'content-type': type } });

test('parse: json reads the body as JSON whatever its content type, and an empty body gives no value', async () => {
  assert.deepEqual(await readResponse(json('{"id":"u1","tags":[1]}')), { ok: true, value: { id: 'u1', tags: [1] } });
  assert.deepEqual(await readResponse(json('[1,2]', 201, 'application/problem+json; charset=utf-8')), { ok: true, value: [1, 2] });
  assert.deepEqual(await readResponse(json('null', 200, 'Application/JSON')), { ok: true, value: null });
  assert.deepEqual(await readResponse(json('{"a":1}', 200, 'text/plain')), { ok: true, value: { a: 1 } });
  assert.deepEqual(await readResponse(new Response('{"a":1}')), { ok: true, value: { a: 1 } });
  assert.deepEqual(await readResponse(json(' 42 ', 200, 'application/jsonx'), { parse: 'json' }), { ok: true, value: 42 });
  assert.deepEqual(await readResponse(new Response(null, { status: 204 })), { ok: true, value: undefined });
  assert.deepEqual(await readResponse(json('')), { ok: true, value: undefined });
  assert.deepEqual(await readResponse(json(' \r\n')), { ok: true, value: undefined });
  assert.deepEqual(await readResponse(json(' \n'), { parse: 'text' }), { ok: true, value: ' \n' });
});

test("parse: json fails a body that isn't JSON, never quoting it", async () => {
  const notJson = { ok: false, error: { code: 'upstream_invalid_response', message: "the upstream didn't send JSON", status: 200 } };
  assert.deepEqual(await readResponse(json('hello', 200, 'text/plain')), notJson);
  assert.deepEqual(await readResponse(json('<html>secret-page</html>', 200, 'text/html')), notJson);
  assert.deepEqual(await readResponse(new Response('{"a":')), notJson);
});

test('parse: text gives the body as a string whatever its content type, and an empty body as ""', async () => {
  const text = { parse: 'text' } as const;
  assert.deepEqual(await readResponse(json('hello', 200, 'text/plain'), text), { ok: true, value: 'hello' });
  assert.deepEqual(await readResponse(json('<p>hi</p>', 200, 'text/html'), text), { ok: true, value: '<p>hi</p>' });
  assert.deepEqual(await readResponse(json('{"a":1}'), text), { ok: true, value: '{"a":1}' });
  assert.deepEqual(await readResponse(json('{"a":', 200), text), { ok: true, value: '{"a":' });
  assert.deepEqual(await readResponse(json(''), text), { ok: true, value: '' });
  assert.deepEqual(await readResponse(new Response(null, { status: 204 }), text), { ok: true, value: '' });
  assert.deepEqual(await readResponse(json('no', 500, 'text/plain'), text), { ok: false, error: { code: 'upstream_status', message: 'the upstream answered 500', status: 500 } });
});

test('a status outside 2xx fails the step and cancels its body unread', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    pull() {},
    cancel() {
      cancelled = true;
    },
  });
  assert.deepEqual(await readResponse(new Response(body, { status: 503 })), { ok: false, error: { code: 'upstream_status', message: 'the upstream answered 503', status: 503 } });
  assert.equal(cancelled, true);
  assert.deepEqual(await readResponse(json('{"error":"nope"}', 404)), { ok: false, error: { code: 'upstream_status', message: 'the upstream answered 404', status: 404 } });
  assert.deepEqual(await readResponse(new Response(null, { status: 304 })), { ok: false, error: { code: 'upstream_status', message: 'the upstream answered 304', status: 304 } });
});

test("a body that can't be read fails the step", async () => {
  const body = new ReadableStream({
    pull(controller) {
      controller.error(new Error('connection reset'));
    },
  });
  assert.deepEqual(await readResponse(new Response(body, { headers: { 'content-type': 'application/json' } })), {
    ok: false,
    error: { code: 'upstream_invalid_response', message: "the upstream's response couldn't be read", status: 200 },
  });
});

const tooLarge = { ok: false, error: { code: 'upstream_too_large', message: "the upstream's response is over 5 MB", status: 200 } };

/** A body sent in chunks, recording how many were pulled and whether it was cancelled. */
function streamed(chunk: string, chunks: number, headers: Record<string, string> = {}) {
  const seen = { pulled: 0, cancelled: false };
  const bytes = new TextEncoder().encode(chunk);
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (seen.pulled === chunks) return controller.close();
        seen.pulled += 1;
        controller.enqueue(bytes);
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { response: new Response(body, { headers: { 'content-type': 'application/json', ...headers } }), seen };
}

test('a response whose content-length is over 5 MB fails the step before any of it is read', async () => {
  const { response, seen } = streamed(' ', 10, { 'content-length': '5000001' });
  assert.deepEqual(await readResponse(response), tooLarge);
  assert.equal(seen.pulled, 0);
  assert.equal(seen.cancelled, true);
});

test('a response with no length is counted as it arrives, and reading stops once it passes 5 MB', async () => {
  const { response, seen } = streamed(' '.repeat(65_536), 10_000);
  assert.deepEqual(await readResponse(response), tooLarge);
  assert.ok(seen.pulled <= 77, `pulled ${seen.pulled} chunks`);
  assert.equal(seen.cancelled, true);
});

test('a response of exactly 5 MB is read', async () => {
  const read = await readResponse(json(`"${'a'.repeat(4_999_998)}"`));
  assert.deepEqual(read, { ok: true, value: 'a'.repeat(4_999_998) });
});

const overBudget = (total: string) => ({ ok: false, error: { code: 'upstream_too_large', message: `the upstreams' responses to this request are over ${total} together`, status: 200 } });

test("responses that share a budget can't together pass it, though each is under its own limit", async () => {
  const budget = byteBudget(10);
  assert.deepEqual(await readResponse(json('"123456"'), { budget }), { ok: true, value: '123456' });
  assert.equal(budget.remaining, 2);
  // 3 bytes, well under 5 MB on its own, but only 2 are left of the budget.
  assert.deepEqual(await readResponse(json('"1"'), { budget }), overBudget('10 bytes'));
  assert.deepEqual(await readResponse(json(''), { budget }), { ok: true, value: undefined });
});

test("a content-length over what is left of the budget fails before any of the body is read", async () => {
  const { response, seen } = streamed(' ', 10, { 'content-length': '5' });
  assert.deepEqual(await readResponse(response, { budget: byteBudget(4) }), overBudget('4 bytes'));
  assert.equal(seen.pulled, 0);
  assert.equal(seen.cancelled, true);
});

test('a body with no length is cancelled once it passes the budget, and its own limit is named when it passes that first', async () => {
  const { response, seen } = streamed(' '.repeat(1_000), 100);
  assert.deepEqual(await readResponse(response, { budget: byteBudget(2_500) }), overBudget('2500 bytes'));
  assert.equal(seen.pulled, 3);
  assert.equal(seen.cancelled, true);
  assert.deepEqual(await readResponse(json('"12345"'), { maxBytes: 4, budget: byteBudget(100) }), {
    ok: false,
    error: { code: 'upstream_too_large', message: "the upstream's response is over 4 bytes", status: 200 },
  });
});
