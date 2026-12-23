import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Path } from '@stackpose/core';
import { parseYaml } from '../src/yaml.ts';

const config = `version: 1
upstreams:
  api:
    baseUrl: https://api.example.com
    timout: 2s
routes:
  - path: /me
    steps:
      user: { upstream: apo, path: /me }
    respond:
      name: $user.name
  - path: /feed
    forwardHeaders: [authorization, host]
    steps:
`;

function at(path: Path, text = config): string {
  const result = parseYaml(text);
  assert.ok(result.ok);
  const { line, column } = result.locate(path);
  return `${line}:${column}`;
}

test('a key is found where it is written', () => {
  assert.equal(at(['upstreams', 'api', 'timout']), '5:5');
  assert.equal(at(['routes', 0, 'respond', 'name']), '11:7');
});

test('a key in a flow map is found where it is written', () => {
  assert.equal(at(['routes', 0, 'steps', 'user', 'upstream']), '9:15');
});

test('an item in a list is found where it starts', () => {
  assert.equal(at(['routes', 1]), '12:5');
  assert.equal(at(['routes', 1, 'forwardHeaders', 1]), '13:37');
});

test('a missing path falls back to the nearest part that is there', () => {
  assert.equal(at(['upstreams', 'api', 'headers']), '3:3');
  assert.equal(at(['routes', 1, 'steps', 'user']), '14:5');
  assert.equal(at(['routes', 5, 'path']), '6:1');
  assert.equal(at(['routes', 0, 'path', 'deeper']), '7:5');
  assert.equal(at(['routes', 'length']), '6:1');
  assert.equal(at(['routes', 5, 0]), '6:1');
});

test('the top level, or a missing top-level key, is line 1', () => {
  assert.equal(at([]), '1:1');
  assert.equal(at(['endpoints']), '1:1');
  assert.equal(at(['version'], '\n\n# a comment\nroutes: []\n'), '1:1');
});

test('a key written as a number is found by its text', () => {
  assert.equal(at(['codes', '404'], 'codes:\n  404: missing\n'), '2:3');
});
