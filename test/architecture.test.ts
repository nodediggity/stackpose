import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const packagesFolder = join(import.meta.dirname, '..', 'packages');

function runtimeDependencies(packageFolder: string): string[] {
  const manifest = JSON.parse(readFileSync(join(packagesFolder, packageFolder, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  return Object.keys(manifest.dependencies ?? {});
}

test('the core has no runtime dependencies', () => {
  assert.deepEqual(runtimeDependencies('core'), []);
});

test('the Cloudflare adapter depends only on the core', () => {
  assert.deepEqual(runtimeDependencies('cloudflare'), ['@stackpose/core']);
});
