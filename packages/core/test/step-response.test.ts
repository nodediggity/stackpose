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
