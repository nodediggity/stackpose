import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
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

function importedModules(sourceFolder: string): { file: string; name: string }[] {
  const specifier = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g;
  return readdirSync(sourceFolder, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) =>
      [...readFileSync(join(sourceFolder, file), 'utf8').matchAll(specifier)].map((match) => ({ file, name: match[1] ?? '' })),
    );
}

const isNodeModule = (name: string) => name.startsWith('node:') || builtinModules.includes(name);

test('the core imports no Node modules', () => {
  const nodeImports = importedModules(join(packagesFolder, 'core', 'src'))
    .filter(({ name }) => isNodeModule(name))
    .map(({ file, name }) => `${file}: ${name}`);
  assert.deepEqual(nodeImports, []);
});
