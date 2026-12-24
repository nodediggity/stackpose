// Makes a starter project from the packed packages, the way a user would get it:
// `stackpose init`, then the tarballs installed in place of the npm versions.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('..', import.meta.url));
const packages = ['core', 'cloudflare', 'cli'].map((folder) => `packages/${folder}`);
export const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

export function step(text: string): void {
  console.log(`\n▸ ${text}`);
}

export function sh(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

/** Packs the packages into `work`, makes `work/app` with `stackpose init`, and installs the tarballs there. */
export async function makeStarterProject(work: string, change: (config: string) => string = (config) => config): Promise<string> {
  step('packing @stackpose/core, @stackpose/cloudflare and stackpose');
  const packed = JSON.parse(
    sh(npm, ['pack', '--json', '--ignore-scripts', ...packages.flatMap((folder) => ['-w', folder]), '--pack-destination', work], root),
  ) as { name: string; filename: string }[];
  const tarballs = Object.fromEntries(packed.map(({ name, filename }) => [name, `file:${join(work, filename)}`]));
  assert.deepEqual(Object.keys(tarballs).sort(), ['@stackpose/cloudflare', '@stackpose/core', 'stackpose']);

  step('stackpose init app');
  const app = join(work, 'app');
  sh(process.execPath, [join(root, 'packages/cli/dist/bin.js'), 'init', 'app'], work);

  // Test this checkout, not what's on npm: install the tarballs, here and for each other.
  const pkg = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
  for (const field of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(pkg[field])) if (name in tarballs) pkg[field][name] = tarballs[name];
  }
  pkg.overrides = tarballs;
  await writeFile(join(app, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  const config = join(app, 'stackpose.yaml');
  await writeFile(config, change(await readFile(config, 'utf8')));

  step('npm install, with every install script blocked by the starter\'s .npmrc');
  assert.equal(sh(npm, ['config', 'get', 'ignore-scripts'], app).trim(), 'true');
  sh(npm, ['install', '--no-audit', '--no-fund'], app);
  return app;
}
