import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseYaml } from '../src/yaml.ts';

function valueOf(text: string): unknown {
  const result = parseYaml(text);
  assert.ok(result.ok, 'expected a value');
  return result.value;
}

function problems(text: string) {
  const result = parseYaml(text);
  assert.equal(result.ok, false, 'expected problems');
  return result.ok ? [] : result.problems.map((p) => `${p.position.line}:${p.position.column} ${p.message}`);
}

test('valid YAML gives its plain value', () => {
  assert.deepEqual(valueOf('version: 1\nupstreams:\n  api: { baseUrl: "https://api.example.com" }\nlist: [1, two]\n'), {
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    list: [1, 'two'],
  });
});

test('YAML 1.2: no, on and dates stay strings', () => {
  assert.deepEqual(valueOf('a: no\nb: on\nc: 2026-12-23\nd: true\n'), { a: 'no', b: 'on', c: '2026-12-23', d: true });
});

test('an empty file gives null, for the core to refuse', () => {
  assert.deepEqual(valueOf(''), null);
});

test('a duplicate key is a problem at the second one', () => {
  assert.deepEqual(problems('version: 1\nroutes: []\nversion: 2\n'), ['3:1 duplicate key "version"']);
});

test('a second document is a problem', () => {
  assert.deepEqual(problems('version: 1\n---\nversion: 2\n'), ['2:1 holds more than one document']);
});

test('anchors and aliases are problems', () => {
  assert.deepEqual(problems('a: &shared { x: 1 }\nb: *shared\n'), [
    "1:4 anchors aren't allowed: write the value out",
    "2:4 aliases aren't allowed: write the value out",
  ]);
});

test('a merge key is a problem, and a quoted "<<" is an ordinary key', () => {
  assert.deepEqual(problems('a:\n  <<: { x: 1 }\n'), ["2:3 merge keys (<<) aren't allowed"]);
  assert.deepEqual(valueOf('"<<": 1\n'), { '<<': 1 });
});

test('tags are problems, custom or built in', () => {
  assert.deepEqual(problems('a: !secret x\nb: !!binary aGk=\nc: !!str 1\n'), [
    "1:4 tags aren't allowed",
    "2:4 tags aren't allowed",
    "3:4 tags aren't allowed",
  ]);
});

test('a key that is a list or map is a problem', () => {
  assert.deepEqual(problems('? [a, b]\n: 1\n'), ['1:3 a key must be text or a number']);
});

test('a directive is a problem', () => {
  assert.deepEqual(problems('%YAML 1.1\n---\na: yes\n'), ["1:1 directives aren't allowed"]);
  assert.deepEqual(problems('%TAG !e! tag:example.com,2000:\n---\na: 1\n'), ["1:1 directives aren't allowed"]);
});

test('syntax errors keep the parser message, with their position', () => {
  assert.deepEqual(problems('a: [1\n'), [
    '2:1 Flow sequence in block collection must be sufficiently indented and end with a ]',
  ]);
  assert.deepEqual(problems('routes:\n\t- x\n'), ['2:1 Tabs are not allowed as indentation']);
});

test('problems are listed in file order', () => {
  assert.deepEqual(problems('b: *x\na: !t 1\na: 2\n'), [
    "1:4 aliases aren't allowed: write the value out",
    "2:4 tags aren't allowed",
    '3:1 duplicate key "a"',
  ]);
});

test('anchors and tags are found where they are written, in every form', () => {
  assert.deepEqual(problems('a: !t &k [1]\nb:\n  !e!x\n  - 1\nc: !<tag:x> 1\n'), [
    "1:4 tags aren't allowed",
    "1:7 anchors aren't allowed: write the value out",
    "3:3 tags aren't allowed",
    "5:4 tags aren't allowed",
  ]);
});
