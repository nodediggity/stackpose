import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { folder, starter } from './helpers.ts';

// The built command, as npm installs it: dist/, run by Node with no source condition.
const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
  readonly version: string;
  readonly bin: { readonly [name: string]: string };
};

function stackpose(args: readonly string[], cwd: string) {
  return spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' });
}

test('the package installs the command as stackpose, from dist/bin.js', async () => {
  assert.deepEqual(pkg.bin, { stackpose: 'dist/bin.js' });
  assert.match(await readFile(bin, 'utf8'), /^#!\/usr\/bin\/env node\n/);
});

test('the built command prints its version', async () => {
  const ran = stackpose(['--version'], await folder());
  assert.equal(ran.stdout, `stackpose ${pkg.version}\n`);
  assert.equal(ran.status, 0);
});

test('the built command validates a config in its working folder, with exit codes', async () => {
  const dir = await folder({ 'stackpose.yaml': starter, 'bad.yaml': 'version: 2\n' });
  const valid = stackpose(['validate'], dir);
  assert.equal(valid.stdout, '✓ stackpose.yaml is valid (1 route, 3 steps, 1 upstream)\n');
  assert.equal(valid.status, 0);
  const invalid = stackpose(['validate', 'bad.yaml'], dir);
  assert.match(invalid.stderr, /^✗ bad\.yaml has 3 problems:\n/);
  assert.equal(invalid.status, 1);
  assert.equal(stackpose(['nope'], dir).status, 2);
});
