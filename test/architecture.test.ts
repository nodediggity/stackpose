import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const packagesFolder = join(import.meta.dirname, '..', 'packages');

function manifest(packageFolder: string): {
  name: string;
  dependencies?: Record<string, string>;
  exports: Record<string, Record<string, string>>;
} {
  return JSON.parse(readFileSync(join(packagesFolder, packageFolder, 'package.json'), 'utf8'));
}

const runtimeDependencies = (packageFolder: string) => Object.keys(manifest(packageFolder).dependencies ?? {});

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

for (const packageFolder of ['core', 'cloudflare', 'cli']) {
  test(`@stackpose/${packageFolder} offers its source only under its own condition`, () => {
    // Bundlers turn on "development" by themselves, and the source isn't published.
    assert.deepEqual(Object.keys(manifest(packageFolder).exports['.'] ?? {}), ['@stackpose/source', 'types', 'default']);
  });

  test(`@stackpose/${packageFolder} resolves to its source under that condition`, async () => {
    const { name } = manifest(packageFolder);
    assert.equal(import.meta.resolve(name), pathToFileURL(join(packagesFolder, packageFolder, 'src', 'index.ts')).href);
    await import(name);
  });
}
