import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { run } from './helpers.ts';

type Step = { uses?: string; with?: Record<string, string> };
type Workflow = {
  name: string;
  on: { push: { branches: string[]; paths?: string[] }; pull_request: { types: string[]; paths?: string[] } };
  defaults?: { run?: { 'working-directory'?: string } };
  concurrency: { group: string; 'cancel-in-progress': string };
  jobs: Record<string, { steps: Step[] }>;
};

const template = parse(await readFile(new URL('../templates/basic/_github/workflows/deploy.yml', import.meta.url), 'utf8')) as Workflow;
const steps = (workflow: Workflow, prefix: string) => Object.values(workflow.jobs).flatMap((job) => job.steps.filter((step) => step.uses?.startsWith(prefix)));

/** A repository with a README, as git leaves it: `.git` marks its root. */
const repository = { '.git/HEAD': 'ref: refs/heads/main\n', 'README.md': '# app\n' };

test("in a folder of a git repository, init writes the workflow at the repository's root, where GitHub reads it", async () => {
  const ran = await run(['init', 'backend'], repository);
  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(await readdir(join(ran.dir, '.github/workflows')), ['stackpose-backend.yml']);
  await assert.rejects(readdir(join(ran.dir, 'backend/.github')), { code: 'ENOENT' });
  assert.match(ran.stdout, /created \.\.\/\.github\/workflows\/stackpose-backend\.yml/);
  assert.match(ran.stdout, /at the repository's root, where GitHub reads it/);
});

test('the workflow runs in the folder, for changes to it, and is otherwise the starter workflow', async () => {
  const ran = await run(['init', 'backend'], repository);
  const workflow = parse(await readFile(join(ran.dir, '.github/workflows/stackpose-backend.yml'), 'utf8')) as Workflow;
  const paths = ['backend/**', '.github/workflows/stackpose-backend.yml'];
  assert.deepEqual(workflow.on.push, { branches: ['main'], paths });
  assert.deepEqual(workflow.on.pull_request, { types: template.on.pull_request.types, paths });
  assert.equal(workflow.defaults?.run?.['working-directory'], 'backend');
  for (const step of steps(workflow, 'nodediggity/stackpose/action@')) assert.equal(step.with?.['working-directory'], 'backend');
  for (const step of steps(workflow, 'actions/setup-node@')) assert.equal(step.with?.['cache-dependency-path'], 'backend/package-lock.json');
  const wrangler = steps(workflow, 'cloudflare/wrangler-action@');
  assert.equal(wrangler.length, 3);
  for (const step of wrangler) assert.equal(step.with?.['workingDirectory'], 'backend');
  assert.deepEqual(Object.keys(workflow.jobs), Object.keys(template.jobs));
  assert.equal(workflow.concurrency['cancel-in-progress'], template.concurrency['cancel-in-progress']);
});

test("two projects in one repository get their own workflows and concurrency groups, named after each folder's path", async () => {
  const ran = await run(['init', 'apps/shop-bff'], repository);
  const workflow = parse(await readFile(join(ran.dir, '.github/workflows/stackpose-shop-bff.yml'), 'utf8')) as Workflow;
  assert.equal(workflow.defaults?.run?.['working-directory'], 'apps/shop-bff');
  assert.deepEqual(workflow.on.push.paths, ['apps/shop-bff/**', '.github/workflows/stackpose-shop-bff.yml']);
  assert.match(workflow.concurrency.group, /^stackpose-shop-bff-/);
  assert.equal(workflow.name, 'stackpose (apps/shop-bff)');
});

test("at the repository's root, or outside any repository, the workflow is written in the project as before", async () => {
  const atRoot = await run(['init'], repository);
  assert.deepEqual(await readdir(join(atRoot.dir, '.github/workflows')), ['deploy.yml']);
  const outside = await run(['init', 'backend']);
  assert.deepEqual(await readdir(join(outside.dir, 'backend/.github/workflows')), ['deploy.yml']);
});

test("a workflow already at the repository's root is never overwritten", async () => {
  const ran = await run(['init', 'backend'], { ...repository, '.github/workflows/stackpose-backend.yml': 'name: mine\n' });
  assert.equal(await readFile(join(ran.dir, '.github/workflows/stackpose-backend.yml'), 'utf8'), 'name: mine\n');
  assert.match(ran.stdout, /skipped \.\.\/\.github\/workflows\/stackpose-backend\.yml \(already exists\)/);
});

test('a folder whose path needs quoting in YAML still gives a workflow that parses to that path', async () => {
  for (const [dir, file] of [['my app: #1', 'stackpose-my-app-1.yml'], ['price $& $1', 'stackpose-price-1.yml']]) {
    const ran = await run(['init', dir!], repository);
    const workflow = parse(await readFile(join(ran.dir, '.github/workflows', file!), 'utf8')) as Workflow;
    assert.equal(workflow.defaults?.run?.['working-directory'], dir);
    assert.deepEqual(workflow.on.push.paths, [`${dir}/**`, `.github/workflows/${file}`]);
  }
});
