import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTemplate, type Template } from '@stackpose/core';

function parts(text: string): Template {
  const result = parseTemplate(text);
  assert.ok(result.ok, `expected ${text} to parse`);
  return result.template;
}

function problemsIn(text: string) {
  const result = parseTemplate(text);
  assert.ok(!result.ok, `expected ${text} not to parse`);
  return result.problems;
}

test('text without a reference is one literal part', () => {
  assert.deepEqual(parts('/users/me'), ['/users/me']);
  assert.deepEqual(parts(''), []);
});

test('a reference has a root and a path, and spaces inside are trimmed', () => {
  assert.deepEqual(parts('${user.id}'), [{ text: 'user.id', root: 'user', path: ['id'] }]);
  assert.deepEqual(parts('${ user.id }'), [{ text: 'user.id', root: 'user', path: ['id'] }]);
  assert.deepEqual(parts('${env}'), [{ text: 'env', root: 'env', path: [] }]);
});

test('text around references, and several references, are separate parts', () => {
  assert.deepEqual(parts('/users/${request.params.id}/posts?since=${feed.cursor}'), [
    '/users/',
    { text: 'request.params.id', root: 'request', path: ['params', 'id'] },
    '/posts?since=',
    { text: 'feed.cursor', root: 'feed', path: ['cursor'] },
  ]);
  assert.deepEqual(parts('${a.x}${b.y}'), [
    { text: 'a.x', root: 'a', path: ['x'] },
    { text: 'b.y', root: 'b', path: ['y'] },
  ]);
});

test('list indexes and hyphens in names are read', () => {
  assert.deepEqual(parts('${feed.items[0].id}'), [
    { text: 'feed.items[0].id', root: 'feed', path: ['items', 0, 'id'] },
  ]);
  assert.deepEqual(parts('${request.headers.x-api-key}'), [
    { text: 'request.headers.x-api-key', root: 'request', path: ['headers', 'x-api-key'] },
  ]);
  assert.deepEqual(parts('${grid[1][2]}'), [{ text: 'grid[1][2]', root: 'grid', path: [1, 2] }]);
});

test('$${ is a literal ${', () => {
  assert.deepEqual(parts('price: $${amount}'), ['price: ${amount}']);
  assert.deepEqual(parts('$${'), ['${']);
  assert.deepEqual(parts('$$${user.id}'), ['$${user.id}']);
  assert.deepEqual(parts('cost $5'), ['cost $5']);
});

test('an empty reference is a problem', () => {
  assert.deepEqual(problemsIn('/users/${ }'), [
    { path: [], message: '${} is an empty reference', hint: 'write a reference such as ${request.params.id}' },
  ]);
});

test('an unclosed reference is a problem', () => {
  assert.deepEqual(problemsIn('/users/${user.id'), [
    { path: [], message: '${user.id is not closed', hint: 'add "}" after the reference' },
  ]);
});

test('a malformed reference is a problem, and every one is reported', () => {
  const hint = 'write names joined by dots, with [n] for a list item, as in ${feed.items[0].id}';
  assert.deepEqual(problemsIn('${user..id}/${[0]}/${user.}/${a b}/${x[one]}'), [
    { path: [], message: '${user..id} is not a valid reference', hint },
    { path: [], message: '${[0]} is not a valid reference', hint },
    { path: [], message: '${user.} is not a valid reference', hint },
    { path: [], message: '${a b} is not a valid reference', hint },
    { path: [], message: '${x[one]} is not a valid reference', hint },
  ]);
});
