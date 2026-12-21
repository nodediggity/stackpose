import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatPath } from '@stackpose/core';

test('the root prints as an empty path', () => {
  assert.equal(formatPath([]), '');
});

test('keys print with dots and indexes in brackets', () => {
  assert.equal(formatPath(['routes', 0, 'steps', 'user', 'timeout']), 'routes[0].steps.user.timeout');
});

test('a path may start with an index', () => {
  assert.equal(formatPath([2, 'path']), '[2].path');
});

test("keys that aren't identifiers are quoted", () => {
  assert.equal(formatPath(['upstreams', 'my-api', 'baseUrl']), 'upstreams["my-api"].baseUrl');
  assert.equal(formatPath(['steps', '2fa']), 'steps["2fa"]');
  assert.equal(formatPath(['headers', 'say "hi"']), 'headers["say \\"hi\\""]');
});
