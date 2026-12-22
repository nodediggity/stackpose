import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRequest } from '@stackpose/core';

const url = 'https://bff.example.com/users/7';

test('request holds the route parameters, and the first value of each query parameter', async () => {
  const read = await readRequest(new Request(`${url}?q=1&q=2&tag=a%20b&empty=`), { id: '7' }, []);
  assert.deepEqual(read, { ok: true, value: { params: { id: '7' }, query: { q: '1', tag: 'a b', empty: '' }, headers: {} } });
});

test('request holds only the headers named in forwardHeaders, in lower case', async () => {
  const request = new Request(url, { headers: { Authorization: 'Bearer abc', 'X-Trace': 't1', Cookie: 'secret=1', 'Accept-Language': 'en' } });
  const read = await readRequest(request, {}, ['authorization', 'accept-language', 'x-missing']);
  assert.deepEqual(read, { ok: true, value: { params: {}, query: {}, headers: { authorization: 'Bearer abc', 'accept-language': 'en' } } });
});

test('a JSON body is read for methods that send one', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON', 'application/merge-patch+json']) {
      const read = await readRequest(new Request(url, { method, headers: { 'content-type': type }, body: '{"postId":7}' }), {}, []);
      assert.deepEqual(read, { ok: true, value: { params: {}, query: {}, headers: {}, body: { postId: 7 } } }, `${method} ${type}`);
    }
  }
});

test('an empty body, or one that is not JSON, gives no body', async () => {
  const bodies = [
    new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '' }),
    new Request(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"a":1}' }),
    new Request(url, { method: 'POST', body: '{"a":1}' }),
    new Request(url, { method: 'POST' }),
  ];
  for (const request of bodies) {
    assert.deepEqual(await readRequest(request, {}, []), { ok: true, value: { params: {}, query: {}, headers: {} } });
  }
});

test('invalid JSON is an invalid request', async () => {
  const read = await readRequest(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":' }), {}, []);
  assert.deepEqual(read, { ok: false, error: { code: 'invalid_json', message: "the request's body is not valid JSON" } });
});

test('a query parameter named __proto__ is an ordinary value', async () => {
  const read = await readRequest(new Request(`${url}?__proto__=x&constructor=y`), {}, []);
  assert.ok(read.ok);
  assert.equal(Object.getPrototypeOf(read.value.query), Object.prototype);
  assert.deepEqual(Object.entries(read.value.query), [['__proto__', 'x'], ['constructor', 'y']]);
});

test('a GET that says it sends JSON has no body', async () => {
  const read = await readRequest(new Request(url, { headers: { 'content-type': 'application/json' } }), {}, []);
  assert.deepEqual(read, { ok: true, value: { params: {}, query: {}, headers: {} } });
});

/** A JSON body sent in chunks with no length, recording how much was pulled and whether it was cancelled. */
function streamed(chunk: string, chunks: number, last = '', headers: Record<string, string> = {}) {
  const seen = { pulled: 0, cancelled: false };
  const bytes = new TextEncoder().encode(chunk);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.pulled === chunks) {
        if (last !== '') controller.enqueue(new TextEncoder().encode(last));
        return controller.close();
      }
      seen.pulled += 1;
      controller.enqueue(bytes);
    },
    cancel() {
      seen.cancelled = true;
    },
  }, { highWaterMark: 0 });
  const request = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, duplex: 'half' } as RequestInit);
  return { request, seen };
}

const tooLarge = { ok: false, error: { code: 'request_too_large', message: "the request's body is over 1 MB" } };

test('a body whose content-length is over 1 MB is refused before any of it is read', async () => {
  const { request, seen } = streamed(' ', 10, '', { 'content-length': '1000001' });
  assert.equal(request.headers.get('content-length'), '1000001');
  const read = await readRequest(request, {}, []);
  assert.deepEqual(read, tooLarge);
  assert.equal(seen.pulled, 0);
});

test('a body with no length is counted as it arrives, and reading stops once it passes 1 MB', async () => {
  const { request, seen } = streamed(' '.repeat(65_536), 1_000);
  assert.deepEqual(await readRequest(request, {}, []), tooLarge);
  assert.ok(seen.pulled <= 17, `pulled ${seen.pulled} chunks`);
  assert.equal(seen.cancelled, true);
});

test('a body of exactly 1 MB is read', async () => {
  const text = `"${'a'.repeat(999_998)}"`;
  const read = await readRequest(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text }), {}, []);
  assert.ok(read.ok);
  assert.equal(read.value.body, 'a'.repeat(999_998));
  const { request } = streamed(' '.repeat(100_000), 9, `${' '.repeat(99_999)}1`);
  assert.deepEqual(await readRequest(request, {}, []), { ok: true, value: { params: {}, query: {}, headers: {}, body: 1 } });
});

test('a character split across two chunks is read whole', async () => {
  const chunks = [new Uint8Array([0x22, 0xc3]), new Uint8Array([0xa9, 0x22])];
  const body = new ReadableStream<Uint8Array>({ pull: (controller) => (chunks.length === 0 ? controller.close() : controller.enqueue(chunks.shift()!)) });
  const request = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' } as RequestInit);
  assert.deepEqual(await readRequest(request, {}, []), { ok: true, value: { params: {}, query: {}, headers: {}, body: 'é' } });
});
