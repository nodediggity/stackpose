import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { npmCanStage, publishOrder, releaseProblems } from '../scripts/release.ts';

const root = join(import.meta.dirname, '..');

/** A copy of the repository's shape: three packages at `version`, and the notes given. */
function fixture(version: string, notes: Record<string, string> = {}, cliVersion = version): string {
  const dir = mkdtempSync(join(tmpdir(), 'stackpose-release-'));
  for (const [folder, name] of [['core', '@stackpose/core'], ['cloudflare', '@stackpose/cloudflare'], ['cli', 'stackpose']] as const) {
    mkdirSync(join(dir, 'packages', folder), { recursive: true });
    writeFileSync(join(dir, 'packages', folder, 'package.json'), JSON.stringify({ name, version: folder === 'cli' ? cliVersion : version }));
  }
  mkdirSync(join(dir, 'release-notes'));
  for (const [file, text] of Object.entries(notes)) writeFileSync(join(dir, 'release-notes', file), text);
  return dir;
}

test("this repository is ready to release its packages' version", () => {
  const { version } = JSON.parse(readFileSync(join(root, 'packages', 'core', 'package.json'), 'utf8')) as { version: string };
  assert.deepEqual(releaseProblems(`v${version}`, root), []);
});

test('a tag that matches every package, with written notes, is ready', () => {
  assert.deepEqual(releaseProblems('v2.3.4', fixture('2.3.4', { '2.3.4.md': '## Better\n' })), []);
});

test('a tag that is not vX.Y.Z is refused, before anything else is read', () => {
  for (const tag of ['1.0.0', 'v1.0', 'v1.0.0-rc.1', 'v01.0.0', 'release']) {
    assert.deepEqual(releaseProblems(tag, fixture('1.0.0', { '1.0.0.md': 'x' })), [`${tag} isn't a tag like v1.2.3`], tag);
  }
});

test("a package whose version isn't the tag's is named", () => {
  assert.deepEqual(releaseProblems('v1.0.0', fixture('1.0.0', { '1.0.0.md': 'x' }, '1.0.1')), [
    'stackpose is 1.0.1, not 1.0.0',
  ]);
});

test('a release without notes, or with empty ones, is refused', () => {
  assert.deepEqual(releaseProblems('v1.0.0', fixture('1.0.0')), ['release-notes/1.0.0.md is missing']);
  assert.deepEqual(releaseProblems('v1.0.0', fixture('1.0.0', { '1.0.0.md': ' \n' })), ['release-notes/1.0.0.md is empty']);
});

test('packages are published in dependency order: the engine, the adapter, then the CLI', () => {
  assert.deepEqual(publishOrder, ['packages/core', 'packages/cloudflare', 'packages/cli']);
  for (const [index, folder] of publishOrder.entries()) {
    const pkg = JSON.parse(readFileSync(join(root, folder, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    for (const name of Object.keys(pkg.dependencies ?? {}).filter((dependency) => dependency.startsWith('@stackpose/'))) {
      const at = publishOrder.findIndex((other) => JSON.parse(readFileSync(join(root, other, 'package.json'), 'utf8')).name === name);
      assert.ok(at >= 0 && at < index, `${folder} needs ${name} published first`);
    }
  }
});

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Workflow = {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { environment?: string; needs?: string | string[]; permissions?: Record<string, string>; env?: unknown; steps: Step[] }>;
};

const workflow = () => parse(readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8')) as Workflow;

/** Whether a GitHub Actions tag filter matches a tag: `*` matches anything but `/`. */
function matches(filter: string, tag: string): boolean {
  const pattern = filter.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
  return new RegExp(`^${pattern}$`).test(tag);
}

test('the release workflow runs for a version tag, never for a moved v1', () => {
  const tags = (workflow().on as { push: { tags: string[] } }).push.tags;
  for (const tag of ['v1.0.0', 'v12.3.45']) assert.ok(tags.some((filter) => matches(filter, tag)), tag);
  for (const tag of ['v1', 'v1.0', 'latest']) assert.ok(!tags.some((filter) => matches(filter, tag)), tag);
});

test('the release workflow runs only for a pushed tag: it stages in release, and makes the GitHub release in npm-approved, both approved by the owner', () => {
  const release = workflow();
  assert.deepEqual(Object.keys(release.on), ['push']);
  assert.deepEqual(Object.keys(release.on['push'] as object), ['tags']);
  assert.deepEqual(release.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(release.jobs), ['stage', 'github-release']);
  const { stage, 'github-release': github } = release.jobs;
  assert.equal(stage!.environment, 'release');
  assert.deepEqual(stage!.permissions, { contents: 'read', 'id-token': 'write' });
  assert.equal(github!.environment, 'npm-approved');
  assert.equal(github!.needs, 'stage');
  assert.deepEqual(github!.permissions, { contents: 'write' });
});

test('the release workflow checks the tag, the versions, the notes, npm and the tests before it stages anything', () => {
  const steps = workflow().jobs['stage']!.steps;
  const at = (pattern: RegExp) => steps.findIndex((step) => pattern.test(step.run ?? ''));
  const stage = at(/npm stage publish/);
  assert.ok(stage > 0, 'no stage step');
  for (const pattern of [/git merge-base --is-ancestor "\$GITHUB_SHA" origin\/main/, /node scripts\/release-check\.ts "\$GITHUB_REF_NAME"/, /node scripts\/npm-check\.ts/, /^npm ci --ignore-scripts$/m, /^npm test$/m]) {
    const index = at(pattern);
    assert.ok(index >= 0 && index < stage, String(pattern));
  }
  // Each check is the step's whole command, so nothing can be put in front of it to skip it.
  const onMain = steps.find((step) => step.name === 'The tag is on main');
  assert.match(onMain?.run ?? '', /^git merge-base --is-ancestor "\$GITHUB_SHA" origin\/main \|\| \{ echo "::error::[^"]*"; exit 1; \}\n?$/);
  const versions = steps.find((step) => /release-check/.test(step.run ?? ''));
  assert.match(versions?.run ?? '', /^node scripts\/release-check\.ts "\$GITHUB_REF_NAME"\n?$/);
  const npmCheck = steps.find((step) => /npm-check/.test(step.run ?? ''));
  assert.match(npmCheck?.run ?? '', /^node scripts\/npm-check\.ts "\$\(npm --version\)"\n?$/);
  for (const job of Object.values(workflow().jobs)) {
    for (const step of job.steps) assert.doesNotMatch(step.run ?? '', /\|\| true|continue-on-error/, step.name);
    for (const step of job.steps) assert.equal((step as { 'continue-on-error'?: unknown })['continue-on-error'], undefined, step.name);
  }
});

test('the release workflow stages each package in order, once, and never publishes one: only the owner can, on npm', () => {
  const job = workflow().jobs['stage']!;
  const stage = job.steps.find((step) => /npm stage publish/.test(step.run ?? ''))!;
  assert.match(stage.run!, /for folder in packages\/core packages\/cloudflare packages\/cli; do/);
  assert.match(stage.run!, /npm view "\$name@\$version" version/, 'a re-run skips what is already published');
  assert.match(stage.run!, /npm stage publish -w "\$folder" --provenance --access public/);
  for (const each of Object.values(workflow().jobs)) {
    for (const step of each.steps) assert.doesNotMatch((step.run ?? '').replaceAll('npm stage publish', ''), /npm publish/, step.name);
  }
});

test('no step of the release workflow sees an npm token or any secret: npm signs in as a trusted publisher', () => {
  for (const job of Object.values(workflow().jobs)) assert.equal(job.env, undefined);
  assert.doesNotMatch(JSON.stringify(workflow()), /secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/);
});

test('the GitHub release is made only once every package is installable from npm, with the notes from this tag', () => {
  const steps = workflow().jobs['github-release']!.steps;
  const at = (pattern: RegExp) => steps.findIndex((step) => pattern.test(step.run ?? ''));
  const check = at(/npm view "\$name@\$version" version/);
  const release = at(/gh release create "\$GITHUB_REF_NAME"/);
  assert.ok(check >= 0, 'no npm check');
  assert.ok(release > check, 'the GitHub release comes after the npm check');
  assert.match(steps[check]!.run!, /for folder in packages\/core packages\/cloudflare packages\/cli; do/);
  assert.match(steps[check]!.run!, /exit 1/);
});

test('npm can stage packages from 11.15.0', () => {
  for (const version of ['11.15.0', '11.19.1', '11.100.0', '12.0.0', '12.2.3']) assert.equal(npmCanStage(version), true, version);
  for (const version of ['11.14.1', '11.12.1', '10.9.2', '9.99.99', '', 'eleven']) assert.equal(npmCanStage(version), false, version);
});

test("the release workflow's actions are pinned by SHA, nothing is restored from a cache, and checkout keeps no credentials", () => {
  const steps = Object.values(workflow().jobs).flatMap((job) => job.steps);
  for (const step of steps.filter((step) => step.uses)) assert.match(step.uses!, /@[0-9a-f]{40}$/, step.uses);
  const node = steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
  assert.equal(node?.with?.['cache'], undefined, 'a release restores no cache');
  const checkouts = steps.filter((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkouts.length, 2);
  for (const checkout of checkouts) assert.equal(checkout.with?.['persist-credentials'], false);
});
