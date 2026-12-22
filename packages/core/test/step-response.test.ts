import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readResponse } from '@stackpose/core';

const json = (body: string, status = 200, type = 'application/json') => new Response(body, { status, headers: { 'content-type': type } });

test('JSON is parsed, a 204 or empty body gives no value, and other content gives text', async () => {
  assert.deepEqual(await readResponse(json('{"id":"u1","tags":[1]}')), { ok: true, value: { id: 'u1', tags: [1] } });
  assert.deepEqual(await readResponse(json('[1,2]', 201, 'application/problem+json; charset=utf-8')), { ok: true, value: [1, 2] });
  assert.deepEqual(await readResponse(json('null', 200, 'Application/JSON')), { ok: true, value: null });
  assert.deepEqual(await readResponse(new Response(null, { status: 204 })), { ok: true, value: undefined });
  assert.deepEqual(await readResponse(json('')), { ok: true, value: undefined });
  assert.deepEqual(await readResponse(json('hello', 200, 'text/plain')), { ok: true, value: 'hello' });
  assert.deepEqual(await readResponse(new Response('{"a":1}')), { ok: true, value: '{"a":1}' });
  assert.deepEqual(await readResponse(json('{"a":1}', 200, 'application/jsonx')), { ok: true, value: '{"a":1}' });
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

test('invalid JSON fails the step', async () => {
  assert.deepEqual(await readResponse(json('{"id":')), { ok: false, error: { code: 'upstream_invalid_response', message: 'the upstream sent invalid JSON', status: 200 } });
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
