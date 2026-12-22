import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderPath } from '@stackpose/core';

const values = {
  request: {
    params: { id: '42' },
    query: { name: 'a b/c?d#e', up: '..', here: '.', encoded: '%2e%2e', dots: '..x', e: 'e', E: 'E' },
    headers: { 'x-dir': '..' },
    body: { dir: '..' },
  },
  user: { id: 9, ids: [1, 2], parent: '..', nothing: null },
};

function path(template: string): string {
  const result = renderPath(template, values);
  assert.ok(result.ok, result.ok ? '' : result.error);
  return result.value;
}

test("each value in a step's path is encoded, so it stays one segment", () => {
  assert.equal(path('/users/${request.params.id}/posts'), '/users/42/posts');
  assert.equal(path('/find/${request.query.name}'), '/find/a%20b%2Fc%3Fd%23e');
  assert.equal(path('/users/${user.id}/batch/${user.ids}'), '/users/9/batch/%5B1%2C2%5D');
  assert.equal(path('/v/${request.query.encoded}'), '/v/%252e%252e');
  assert.equal(path('/v/${request.query.dots}/x${request.query.up}'), '/v/..x/x..');
  assert.equal(path('/search?q=${request.query.up}&n=${request.query.name}'), '/search?q=..&n=a%20b%2Fc%3Fd%23e');
  assert.equal(path('/search?next=/${request.query.up}#/${request.query.up}'), '/search?next=/..#/..');
  assert.equal(path('/page#/${request.query.up}'), '/page#/..');
});

test("a value missing from a step's path is an error, even when it is the whole path", () => {
  assert.deepEqual(renderPath('/users/${request.query.missing}', values), { ok: false, error: 'no value for ${request.query.missing}' });
  assert.deepEqual(renderPath('${user.nothing}', values), { ok: false, error: 'no value for ${user.nothing}' });
});

test('a value that makes a . or .. segment is an error, wherever the value came from', () => {
  for (const reference of ['request.query.up', 'request.query.here', 'request.headers.x-dir', 'request.body.dir', 'user.parent']) {
    assert.deepEqual(renderPath(`/v1/items/\${${reference}}/detail`, values), {
      ok: false,
      error: `\${${reference}} makes a "." or ".." segment in the path`,
    });
  }
  assert.deepEqual(renderPath('/v1/.${request.query.here}', values), {
    ok: false,
    error: '${request.query.here} makes a "." or ".." segment in the path',
  });
  assert.deepEqual(renderPath('/v1/${request.query.here}${request.query.here}', values), {
    ok: false,
    error: '${request.query.here} makes a "." or ".." segment in the path',
  });
});

test('a path written with a . or .. segment is an error too, though validation refuses it first', () => {
  assert.deepEqual(renderPath('/v1/../admin', values), { ok: false, error: 'the path has a "." or ".." segment' });
});

test('a value that completes an encoded dot, %2e, is an error too', () => {
  assert.deepEqual(renderPath('/v1/%2${request.query.e}/admin', values), {
    ok: false,
    error: '${request.query.e} makes a "." or ".." segment in the path',
  });
  assert.deepEqual(renderPath('/v1/.%2${request.query.E}', values), {
    ok: false,
    error: '${request.query.E} makes a "." or ".." segment in the path',
  });
});

test("a value that can't be put in a URL is an error, not a crash", () => {
  const broken = { request: { query: { id: 'a\uD800b' } } };
  assert.deepEqual(renderPath('/items/${request.query.id}', broken), { ok: false, error: "${request.query.id} can't be put in a URL" });
});
