import assert from 'node:assert/strict';
import { test } from 'node:test';
import { run, starter } from './helpers.ts';

test('a valid config prints its summary and exits 0', async () => {
  const ran = await run(['validate'], { 'stackpose.yaml': starter });
  assert.equal(ran.stdout, '✓ stackpose.yaml is valid (1 route, 3 steps, 1 upstream)\n');
  assert.equal(ran.stderr, '');
  assert.equal(ran.code, 0);
});

test('the summary counts in the plural, and the file can be named', async () => {
  const config = `version: 1
upstreams:
  a: { baseUrl: https://a.example.com }
  b: { baseUrl: https://b.example.com }
routes:
  - path: /one
    steps: { x: { upstream: a, path: /x } }
    respond: $x
  - path: /two
    steps: { y: { upstream: b, path: /y } }
    respond: $y
`;
  const ran = await run(['validate', 'config/api.yaml'], { 'config/api.yaml': config });
  assert.equal(ran.stdout, '✓ config/api.yaml is valid (2 routes, 2 steps, 2 upstreams)\n');
  assert.equal(ran.code, 0);
});

test("the summary counts every version's steps", async () => {
  const config = `version: 1
upstreams:
  a: { baseUrl: https://a.example.com }
routes:
  - path: /home
    versions:
      - range: ">=4.2"
        steps: { x: { upstream: a, path: /x }, y: { upstream: a, path: /y } }
        respond: $x
      - range: "<4.2"
        steps: { x: { upstream: a, path: /old } }
        respond: $x
`;
  const ran = await run(['validate'], { 'stackpose.yaml': config });
  assert.equal(ran.stdout, '✓ stackpose.yaml is valid (1 route, 3 steps, 1 upstream)\n');
});

test('every problem is listed in file order with file:line:col, and exits 1', async () => {
  const config = `version: 1
upstreams:
  api:
    baseUrl: https://api.example.com
    timout: 2s
routes:
  - path: /me
    steps:
      user: { upstream: apo, path: /me }
    respond: $user
`;
  const ran = await run(['validate'], { 'stackpose.yaml': config });
  assert.equal(ran.stdout, '');
  assert.equal(
    ran.stderr,
    [
      '✗ stackpose.yaml has 2 problems:',
      '  stackpose.yaml:5:5  upstreams.api.timout: is not a known key (did you mean "timeout"?)',
      '  stackpose.yaml:9:15  routes[0].steps.user.upstream: must name an upstream (did you mean "api"?)',
      '',
    ].join('\n'),
  );
  assert.equal(ran.code, 1);
});

test('a problem with the whole config is named "the config"', async () => {
  const ran = await run(['validate'], { 'stackpose.yaml': '- a list\n' });
  assert.equal(ran.stderr, '✗ stackpose.yaml has 1 problem:\n  stackpose.yaml:1:1  the config: must be a map\n');
  assert.equal(ran.code, 1);
});

test('YAML problems are listed the same way, before the config is checked', async () => {
  const ran = await run(['validate'], { 'stackpose.yaml': 'version: 1\nversion: 1\nx: !t 1\n' });
  assert.equal(
    ran.stderr,
    '✗ stackpose.yaml has 2 problems:\n  stackpose.yaml:2:1  duplicate key "version"\n  stackpose.yaml:3:4  tags aren\'t allowed\n',
  );
  assert.equal(ran.code, 1);
});

test('a missing file exits 2', async () => {
  const ran = await run(['validate', 'nope.yaml']);
  assert.equal(ran.stderr, '✗ nope.yaml not found\n');
  assert.equal(ran.code, 2);
});

test("a file that can't be read exits 2", async () => {
  const ran = await run(['validate', 'folder'], { 'folder/x': '' });
  assert.equal(ran.stderr, "✗ folder can't be read (EISDIR)\n");
  assert.equal(ran.code, 2);
});

test('problems follow the file, whatever order the config is checked in', async () => {
  const config = `version: 1
routes:
  - path: /me
    steps:
      user: { upstream: apo, path: /me }
    respond: $user
upstreams:
  api:
    timout: 2s
    baseUrl: https://api.example.com
`;
  const ran = await run(['validate'], { 'stackpose.yaml': config });
  assert.deepEqual(ran.stderr.split('\n').slice(1, 3), [
    '  stackpose.yaml:5:15  routes[0].steps.user.upstream: must name an upstream (did you mean "api"?)',
    '  stackpose.yaml:9:5  upstreams.api.timout: is not a known key (did you mean "timeout"?)',
  ]);
});
