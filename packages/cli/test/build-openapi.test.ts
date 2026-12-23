import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { help } from '@stackpose/cli';
import { run } from './helpers.ts';

const config = `version: 1
openapi: { title: Shop app, version: 2.1.0 }
upstreams:
  api: { baseUrl: https://api.example.com }
routes:
  - path: /users/:id
    steps: { user: { upstream: api, path: '/users/\${request.params.id}' } }
    respond: { name: $user.name }
    example: { name: Ada }
  - path: /users/:id
    method: DELETE
    steps: { gone: { upstream: api, path: '/users/\${request.params.id}', method: DELETE } }
    respond: null
  - path: /home
    versions:
      - range: '>=5'
        steps: { me: { upstream: api, path: /v5/me } }
        respond: { v: 5 }
      - range: '<5'
        steps: { me: { upstream: api, path: /v4/me } }
        respond: { v: 4 }
`;

async function document(dir: string, path: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(join(dir, path), 'utf8'));
}

test('--openapi writes the OpenAPI document as well as the build', async () => {
  const ran = await run(['build', '--openapi', 'api/openapi.json'], { 'stackpose.yaml': config });
  assert.equal(
    ran.stdout,
    '✓ built stackpose.yaml -> .stackpose/config.json (3 routes, 4 steps, 1 upstream)\n✓ wrote the OpenAPI document -> api/openapi.json (3 operations)\n',
  );
  assert.equal(ran.stderr, '');
  assert.equal(ran.code, 0);
  const written = await readFile(join(ran.dir, 'api/openapi.json'), 'utf8');
  assert.ok(written.startsWith('{\n  "openapi": "3.1.0",\n'));
  assert.ok(written.endsWith('}\n'));
  const doc = JSON.parse(written);
  assert.deepEqual(doc.info, { title: 'Shop app', version: '2.1.0' });
  assert.deepEqual(Object.keys(doc.paths), ['/home', '/users/{id}']);
  assert.deepEqual(doc.paths['/users/{id}'].get.responses['200'].content['application/json'].example, { name: 'Ada' });
  assert.ok(await readFile(join(ran.dir, '.stackpose/config.json'), 'utf8'));
});

test('--app-version writes what that app version gets', async () => {
  const ran = await run(['build', '--openapi=openapi.json', '--app-version', '4.9.0'], { 'stackpose.yaml': config });
  assert.equal(ran.code, 0);
  assert.match(ran.stdout, /✓ wrote the OpenAPI document for app version 4\.9\.0 -> openapi\.json \(3 operations\)\n$/);
  const doc = await document(ran.dir, 'openapi.json');
  assert.deepEqual(doc.paths['/home'].get.responses['200'].content['application/json'].schema, {
    type: 'object',
    properties: { v: { type: 'integer', const: 4 } },
    required: ['v'],
  });
});

test('--openapi and --app-version each need a value, once, and --app-version needs --openapi', async () => {
  const cases: [string[], string][] = [
    [['build', '--openapi'], '--openapi needs a path'],
    [['build', '--openapi', 'a.json', '--openapi', 'b.json'], '--openapi is given twice'],
    [['build', '--openapi', 'a.json', '--app-version'], '--app-version needs a version'],
    [['build', '--app-version', '4.2.0'], '--app-version needs --openapi'],
    [['build', '--openapi', 'a.json', '--app-version', 'v4'], '--app-version "v4" isn\'t an app version, such as 4.2.0'],
    [['validate', '--openapi', 'a.json'], 'unknown flag "--openapi"'],
  ];
  for (const [args, message] of cases) {
    const ran = await run(args, { 'stackpose.yaml': config });
    assert.equal(ran.stderr, `✗ ${message}\n\n${help}`, args.join(' '));
    assert.equal(ran.code, 2);
    assert.deepEqual(await readdir(ran.dir), ['stackpose.yaml'], args.join(' '));
  }
});

test('--openapi never overwrites the config or the build', async () => {
  const onConfig = await run(['build', '--openapi', 'stackpose.yaml'], { 'stackpose.yaml': config });
  assert.equal(onConfig.stderr, "✗ --openapi would overwrite stackpose.yaml, the config it's built from\n");
  assert.equal(onConfig.code, 2);
  assert.equal(await readFile(join(onConfig.dir, 'stackpose.yaml'), 'utf8'), config);
  assert.deepEqual(await readdir(onConfig.dir), ['stackpose.yaml']);
  const onBuild = await run(['build', '--out', 'out.json', '--openapi', './out.json'], { 'stackpose.yaml': config });
  assert.equal(onBuild.stderr, '✗ --openapi would overwrite out.json, the build\n');
  assert.equal(onBuild.code, 2);
  assert.deepEqual(await readdir(onBuild.dir), ['stackpose.yaml']);
});

test("an OpenAPI document that can't be written exits 2 and leaves no temporary file", async () => {
  const ran = await run(['build', '--openapi', 'taken'], { 'stackpose.yaml': config, 'taken/keep': '' });
  assert.match(ran.stderr, /^✗ can't write taken \(E[A-Z]+\)\n$/);
  assert.equal(ran.code, 2);
  assert.deepEqual(await readdir(join(ran.dir, 'taken')), ['keep']);
  assert.deepEqual((await readdir(ran.dir)).sort(), ['.stackpose', 'stackpose.yaml', 'taken']);
});

test('a config with problems writes no OpenAPI document', async () => {
  const ran = await run(['build', '--openapi', 'openapi.json'], { 'stackpose.yaml': config.replace('example: { name: Ada }', 'example: { nmae: Ada }') });
  assert.equal(ran.code, 1);
  assert.match(ran.stderr, /routes\[0\]\.example\.nmae/);
  assert.deepEqual(await readdir(ran.dir), ['stackpose.yaml']);
});

test('the help shows --openapi and --app-version', () => {
  assert.match(help, /stackpose build \[file\] \[--out <path>\] \[--openapi <path> \[--app-version <v>\]\]/);
});
