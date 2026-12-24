import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const folders = ['core', 'cloudflare', 'cli'];

type Manifest = {
  readonly name: string;
  readonly version: string;
  readonly license?: string;
  readonly author?: string;
  readonly homepage?: string;
  readonly keywords?: readonly string[];
  readonly repository?: unknown;
  readonly bugs?: unknown;
  readonly publishConfig?: unknown;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly scripts?: Readonly<Record<string, string>>;
};

const manifest = (folder: string): Manifest =>
  JSON.parse(readFileSync(join(root, 'packages', folder, 'package.json'), 'utf8')) as Manifest;

/** The files npm would publish for a package, as `npm pack` lists them. */
function packed(folder: string): string[] {
  const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: join(root, 'packages', folder),
    encoding: 'utf8',
  });
  const [result] = JSON.parse(out) as { files: { path: string }[] }[];
  return result!.files.map((file) => file.path);
}

test('every package has one version, and depends on the others at exactly that version', () => {
  const versions = new Set(folders.map((folder) => manifest(folder).version));
  assert.equal(versions.size, 1, [...versions].join(', '));
  const [version] = versions;
  assert.match(version!, /^\d+\.\d+\.\d+$/);
  const names = new Set(folders.map((folder) => manifest(folder).name));
  for (const folder of folders) {
    for (const [name, range] of Object.entries(manifest(folder).dependencies ?? {})) {
      if (names.has(name)) assert.equal(range, version, `${folder} depends on ${name}@${range}`);
    }
  }
});

test('the CLI is published as stackpose, the name npx stackpose looks up, and the rest under @stackpose', () => {
  assert.deepEqual(folders.map((folder) => manifest(folder).name), ['@stackpose/core', '@stackpose/cloudflare', 'stackpose']);
});

test("the packages' version is a release, with its notes written", () => {
  const { version } = manifest('core');
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.ok(existsSync(join(root, 'release-notes', `${version}.md`)), `release-notes/${version}.md`);
});

test("the Action's README pins the Action to the packages' version", () => {
  const pins = [...readFileSync(join(root, 'action', 'README.md'), 'utf8').matchAll(/stackpose\/action@(v[\d.]+)|`@(v\d+\.\d+\.\d+)`/g)].map((match) => match[1] ?? match[2]);
  assert.ok(pins.length >= 2, pins.join(', '));
  for (const pin of pins) assert.equal(pin, `v${manifest('core').version}`);
});

// npm runs these on its own when a package is installed, so they're how a bad package runs its code.
const installScripts = ['preinstall', 'install', 'postinstall', 'prepare'];

for (const folder of folders) {
  test(`${folder} runs nothing when it's installed`, () => {
    const scripts = Object.keys(manifest(folder).scripts ?? {});
    assert.deepEqual(scripts.filter((name) => installScripts.includes(name)), []);
  });
}

test('nothing the repository installs has an install script', () => {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { hasInstallScript?: boolean }>;
  };
  const withScripts = Object.entries(lock.packages).filter(([, entry]) => entry.hasInstallScript).map(([path]) => path);
  assert.deepEqual(withScripts, []);
});

for (const folder of folders) {
  test(`${folder} links back to the repository and site, and publishes publicly with provenance`, () => {
    const pkg = manifest(folder);
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.author, 'Gordon Smith');
    assert.equal(pkg.homepage, 'https://stackpose.com');
    assert.deepEqual(pkg.repository, {
      type: 'git',
      url: 'git+https://github.com/nodediggity/stackpose.git',
      directory: `packages/${folder}`,
    });
    assert.deepEqual(pkg.bugs, { url: 'https://github.com/nodediggity/stackpose/issues' });
    assert.ok((pkg.keywords ?? []).includes('stackpose'), 'keywords');
    assert.deepEqual(pkg.publishConfig, { access: 'public', provenance: true });
  });

  test(`${folder} carries the licence, word for word`, () => {
    assert.equal(
      readFileSync(join(root, 'packages', folder, 'LICENSE'), 'utf8'),
      readFileSync(join(root, 'LICENSE'), 'utf8'),
    );
  });

  test(`${folder} publishes its build, README, licence and manifest, and nothing from its source or tests`, () => {
    const files = packed(folder);
    const allowed = new Set(['dist', 'schema', 'templates', 'README.md', 'LICENSE', 'package.json']);
    for (const file of files) assert.ok(allowed.has(file.split('/')[0]!), file);
    for (const needed of ['README.md', 'LICENSE', 'package.json']) assert.ok(files.includes(needed), needed);
    // npm never publishes a file named .npmrc, so the starter's is _npmrc.
    if (folder === 'cli') assert.ok(files.includes('templates/basic/_npmrc'), 'the starter has no _npmrc');
    assert.ok(files.some((file) => file.startsWith('dist/') && file.endsWith('.js')), 'dist');
    assert.ok(files.some((file) => file.startsWith('dist/') && file.endsWith('.d.ts')), 'types');
    // The starter template is a project of its own, with its own src/.
    for (const file of files.filter((path) => !path.startsWith('templates/'))) {
      assert.doesNotMatch(file, /(^|\/)(src|test)\/|\.tsbuildinfo$/, file);
    }
    for (const file of files) assert.doesNotMatch(file, /(^|\/)test\/|\.test\.|\.tsbuildinfo$/, file);
  });
}
