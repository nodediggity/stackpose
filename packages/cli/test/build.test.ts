import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run, starter } from './helpers.ts';

const small = `version: 1
upstreams:
  api: { baseUrl: https://api.example.com, timeout: 2s }
routes:
  - path: /me
    steps: { user: { upstream: api, path: /me } }
    respond: $user
`;

test('build writes the config as JSON beside it and exits 0', async () => {
  const ran = await run(['build'], { 'stackpose.yaml': small });
  assert.equal(ran.stdout, '✓ built stackpose.yaml -> .stackpose/config.json (1 route, 1 step, 1 upstream)\n');
  assert.equal(ran.stderr, '');
  assert.equal(ran.code, 0);
  assert.equal(
    await readFile(join(ran.dir, '.stackpose/config.json'), 'utf8'),
    `{
  "version": 1,
  "upstreams": {
    "api": {
      "baseUrl": "https://api.example.com",
      "timeout": "2s"
    }
  },
  "routes": [
    {
      "path": "/me",
      "steps": {
        "user": {
          "upstream": "api",
          "path": "/me"
        }
      },
      "respond": "$user"
    }
  ]
}
`,
  );
});

test('the JSON is the config as written, not normalised', async () => {
  const ran = await run(['build'], { 'stackpose.yaml': starter });
  const written = JSON.parse(await readFile(join(ran.dir, '.stackpose/config.json'), 'utf8'));
  assert.equal(written.upstreams.placeholder.timeout, '3s');
  assert.equal(written.routes[0].method, undefined);
  assert.equal(written.routes[0].steps.user.path, '/users/${request.params.id}');
});

test("a config in a folder is built in that folder's .stackpose", async () => {
  const ran = await run(['build', 'api/stackpose.yaml'], { 'api/stackpose.yaml': small });
  assert.equal(ran.stdout, '✓ built api/stackpose.yaml -> api/.stackpose/config.json (1 route, 1 step, 1 upstream)\n');
  assert.ok(JSON.parse(await readFile(join(ran.dir, 'api/.stackpose/config.json'), 'utf8')));
});

test('--out is relative to the working folder, and its folders are made', async () => {
  for (const args of [['build', 'api/stackpose.yaml', '--out', 'dist/worker/config.json'], ['build', '--out=dist/worker/config.json', 'api/stackpose.yaml']]) {
    const ran = await run(args, { 'api/stackpose.yaml': small });
    assert.equal(ran.stdout, '✓ built api/stackpose.yaml -> dist/worker/config.json (1 route, 1 step, 1 upstream)\n', args.join(' '));
    assert.ok(JSON.parse(await readFile(join(ran.dir, 'dist/worker/config.json'), 'utf8')));
  }
});

test('build replaces an earlier build', async () => {
  const ran = await run(['build'], { 'stackpose.yaml': small, '.stackpose/config.json': '{"old": true}\n' });
  assert.equal(ran.code, 0);
  assert.equal(JSON.parse(await readFile(join(ran.dir, '.stackpose/config.json'), 'utf8')).version, 1);
  assert.deepEqual(await readdir(join(ran.dir, '.stackpose')), ['config.json']);
});

test('a config with problems is reported as validate does, and nothing is written', async () => {
  const ran = await run(['build'], { 'stackpose.yaml': 'version: 2\n' });
  assert.match(ran.stderr, /^✗ stackpose\.yaml has 3 problems:\n  stackpose\.yaml:1:1  /);
  assert.equal(ran.code, 1);
  assert.deepEqual(await readdir(ran.dir), ['stackpose.yaml']);
});

test("output that can't be written exits 2 and leaves no temporary file", async () => {
  const ran = await run(['build', '--out', 'taken'], { 'stackpose.yaml': small, 'taken/keep': '' });
  assert.match(ran.stderr, /^✗ can't write taken \(E[A-Z]+\)\n$/);
  assert.equal(ran.code, 2);
  assert.deepEqual((await readdir(ran.dir)).sort(), ['stackpose.yaml', 'taken']);
  assert.deepEqual(await readdir(join(ran.dir, 'taken')), ['keep']);
});

test("a folder that can't be made exits 2", async () => {
  const ran = await run(['build', '--out', 'file/config.json'], { 'stackpose.yaml': small, file: '' });
  assert.match(ran.stderr, /^✗ can't write file\/config\.json \(E[A-Z]+\)\n$/);
  assert.equal(ran.code, 2);
});

test('--out naming the config itself exits 2 and leaves the config alone', async () => {
  const ran = await run(['build', 'api/stackpose.yaml', '--out', 'api/../api/stackpose.yaml'], { 'api/stackpose.yaml': small });
  assert.equal(ran.stderr, "✗ --out would overwrite api/stackpose.yaml, the config it's built from\n");
  assert.equal(ran.code, 2);
  assert.equal(await readFile(join(ran.dir, 'api/stackpose.yaml'), 'utf8'), small);
});
