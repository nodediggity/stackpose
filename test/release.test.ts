import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { publishOrder, releaseProblems } from '../scripts/release.ts';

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
  jobs: Record<string, { environment?: string; permissions?: Record<string, string>; env?: unknown; steps: Step[] }>;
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

test('the release workflow runs only for a pushed tag, in the release environment the owner approves', () => {
  const release = workflow();
  assert.deepEqual(Object.keys(release.on), ['push']);
  assert.deepEqual(Object.keys(release.on['push'] as object), ['tags']);
  assert.deepEqual(release.permissions, { contents: 'read' });
  const jobs = Object.values(release.jobs);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.environment, 'release');
  assert.deepEqual(jobs[0]!.permissions, { contents: 'write', 'id-token': 'write' });
});

test('the release workflow checks the tag, the versions, the notes and the tests before it publishes anything', () => {
  const steps = Object.values(workflow().jobs)[0]!.steps;
  const at = (pattern: RegExp) => steps.findIndex((step) => pattern.test(step.run ?? ''));
  const publish = at(/npm publish/);
  assert.ok(publish > 0, 'no publish step');
  for (const pattern of [/git merge-base --is-ancestor "\$GITHUB_SHA" origin\/main/, /node scripts\/release-check\.ts "\$GITHUB_REF_NAME"/, /^npm ci --ignore-scripts$/m, /^npm test$/m]) {
    const index = at(pattern);
    assert.ok(index >= 0 && index < publish, String(pattern));
  }
  assert.ok(at(/gh release create "\$GITHUB_REF_NAME"/) > publish, 'the GitHub release comes after npm');
  // Each check is the step's whole command, so nothing can be put in front of it to skip it.
  const onMain = steps.find((step) => step.name === 'The tag is on main');
  assert.match(onMain?.run ?? '', /^git merge-base --is-ancestor "\$GITHUB_SHA" origin\/main \|\| \{ echo "::error::[^"]*"; exit 1; \}\n?$/);
  const versions = steps.find((step) => /release-check/.test(step.run ?? ''));
  assert.match(versions?.run ?? '', /^node scripts\/release-check\.ts "\$GITHUB_REF_NAME"\n?$/);
  for (const step of steps) assert.doesNotMatch(step.run ?? '', /\|\| true|continue-on-error/, step.name);
  for (const step of steps) assert.equal((step as { 'continue-on-error'?: unknown })['continue-on-error'], undefined, step.name);
});

test('the release workflow publishes each package in order, once, with no npm token: npm signs in as a trusted publisher', () => {
  const job = Object.values(workflow().jobs)[0]!;
  const publish = job.steps.find((step) => /npm publish/.test(step.run ?? ''))!;
  assert.match(publish.run!, /for folder in packages\/core packages\/cloudflare packages\/cli; do/);
  assert.match(publish.run!, /npm view "\$name@\$version" version/, 'a re-run skips what is already published');
  assert.equal(publish.env, undefined);
  assert.equal(job.env, undefined);
  assert.doesNotMatch(JSON.stringify(workflow()), /secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/);
});

test("the release workflow's actions are pinned by SHA, nothing is restored from a cache, and checkout keeps no credentials", () => {
  const steps = Object.values(workflow().jobs)[0]!.steps;
  for (const step of steps.filter((step) => step.uses)) assert.match(step.uses!, /@[0-9a-f]{40}$/, step.uses);
  const node = steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
  assert.equal(node?.with?.['cache'], undefined, 'a release restores no cache');
  const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout?.with?.['persist-credentials'], false);
});
