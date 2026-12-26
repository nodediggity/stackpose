import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';

type Step = { id?: string; name?: string; uses?: string; run?: string; if?: string; with?: Record<string, string>; env?: Record<string, string> };
type Job = {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  environment?: { name: string; url?: string };
  steps: Step[];
};
type Workflow = { on: Record<string, unknown>; permissions: Record<string, string>; concurrency: { group: string; 'cancel-in-progress': string | boolean }; jobs: Record<string, Job> };

const text = readFileSync(new URL('../templates/basic/_github/workflows/deploy.yml', import.meta.url), 'utf8');
const workflow = parse(text) as Workflow;
const job = (name: string): Job => {
  const found = workflow.jobs[name];
  assert.ok(found, `no ${name} job`);
  return found;
};
const wrangler = (each: Job) => each.steps.find((step) => step.uses?.startsWith('cloudflare/wrangler-action@'));
const sameRepository = 'github.event.pull_request.head.repo.full_name == github.repository';

test("the starter's workflow runs on pushes to main and on pull requests, including when one closes, never with pull_request_target", () => {
  assert.deepEqual(Object.keys(workflow.on), ['push', 'pull_request']);
  assert.deepEqual(workflow.on['pull_request'], { types: ['opened', 'synchronize', 'reopened', 'closed'] });
  assert.doesNotMatch(text, /pull_request_target|workflow_run/);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
});

test('check runs on every push and open pull request, but not when one closes', () => {
  assert.match(job('check').if ?? '', /github\.event\.action != 'closed'/);
});

test('each pull request from this repository gets a preview named for it, after check, shown on the pull request', () => {
  const preview = job('preview');
  assert.equal(preview.needs, 'check');
  for (const part of ["github.event_name == 'pull_request'", "github.event.action != 'closed'", sameRepository]) assert.ok(preview.if?.includes(part), part);
  assert.deepEqual(preview.permissions, { contents: 'read', deployments: 'write' });
  const deploy = wrangler(preview);
  assert.ok(deploy?.id, 'the preview step has an id');
  assert.equal(deploy.with?.['command'], 'preview --name pr-${{ github.event.pull_request.number }}');
  assert.deepEqual(preview.environment, { name: 'preview', url: `\${{ steps.${deploy.id}.outputs.preview-url }}` });
  assert.ok(preview.steps.some((step) => /GITHUB_STEP_SUMMARY/.test(step.run ?? '')), 'the address goes in the job summary');
});

test('a closed pull request from this repository has its preview deleted, merged or not', () => {
  const cleanup = job('preview-cleanup');
  for (const part of ["github.event_name == 'pull_request'", "github.event.action == 'closed'", sameRepository]) assert.ok(cleanup.if?.includes(part), part);
  assert.equal(cleanup.needs, undefined, "it doesn't wait for check, which doesn't run on close");
  assert.deepEqual(cleanup.permissions, { contents: 'read' });
  assert.equal(wrangler(cleanup)?.with?.['command'], 'preview delete --name pr-${{ github.event.pull_request.number }}');
});

test("cleanup checks out the base branch's commit, which always exists, so it never runs the closed pull request's code", () => {
  const checkout = job('preview-cleanup').steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout?.with?.['ref'], '${{ github.event.pull_request.base.sha }}');
  assert.equal(checkout?.with?.['persist-credentials'], false);
});

test("a pull request from a fork gets a notice that it has no preview, since GitHub gives it no secrets", () => {
  const notice = job('check').steps.find((step) => /::notice::/.test(step.run ?? ''));
  assert.ok(notice, 'no notice step');
  assert.ok(notice.if?.includes('github.event.pull_request.head.repo.full_name != github.repository'), notice.if);
});

test("only main deploys to production, and every Cloudflare step uses the pinned wrangler-action with the project's secrets", () => {
  assert.match(job('deploy').if ?? '', /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  for (const name of ['deploy', 'preview', 'preview-cleanup']) {
    const step = wrangler(job(name));
    assert.match(step?.uses ?? '', /@[0-9a-f]{40}$/, name);
    assert.deepEqual([step?.with?.['apiToken'], step?.with?.['accountId']], ['${{ secrets.CLOUDFLARE_API_TOKEN }}', '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}'], name);
  }
});

test('no step reads text a pull request author controls, such as its title or branch name, into a command', () => {
  assert.doesNotMatch(text, /github\.event\.pull_request\.(title|body|head\.ref|head\.label)|github\.head_ref/);
});

/** What a run sees, for the few expressions the concurrency block uses. */
type Run = { readonly event_name: string; readonly ref: string; readonly number?: number };

/** Works out a `${{ }}` expression the way GitHub does, for the forms the concurrency block uses: names, `||`, `==` and strings. */
function evaluate(expression: string, run: Run): string | boolean {
  const value = (term: string): string | number | boolean | undefined => {
    const trimmed = term.trim();
    if (/^'.*'$/.test(trimmed)) return trimmed.slice(1, -1);
    if (trimmed === 'github.event_name') return run.event_name;
    if (trimmed === 'github.ref') return run.ref;
    if (trimmed === 'github.event.pull_request.number') return run.number;
    throw new Error(`the test can't read ${trimmed}`);
  };
  const one = (part: string): string | boolean => {
    const either = part.split('||');
    if (either.length > 1) return String(either.map((each) => value(each)).find((each) => each !== undefined && each !== '' && each !== false) ?? '');
    const [left, right] = part.split('==');
    if (right !== undefined) return value(left!) === value(right);
    return String(value(part) ?? '');
  };
  const whole = /^\$\{\{(.*)\}\}$/.exec(expression.trim());
  if (whole) return one(whole[1]!);
  return expression.replace(/\$\{\{(.*?)\}\}/g, (_, inner: string) => String(one(inner)));
}

const merge: readonly Run[] = [
  { event_name: 'push', ref: 'refs/heads/main' },
  // For a merged pull request, GitHub gives the base branch as the ref.
  { event_name: 'pull_request', ref: 'refs/heads/main', number: 7 },
];

test("a merge's deploy and the closed pull request's cleanup never share a concurrency group, so cleanup can't cancel the deploy", () => {
  const [push, closed] = merge.map((run) => evaluate(workflow.concurrency.group, run));
  assert.notEqual(push, closed);
});

test("a deploy to main that has started always finishes, and a pull request's newer push cancels its older preview run", () => {
  const cancels = (run: Run) => evaluate(String(workflow.concurrency['cancel-in-progress']), run);
  assert.equal(cancels({ event_name: 'push', ref: 'refs/heads/main' }), false);
  const opened = { event_name: 'pull_request', ref: 'refs/pull/7/merge', number: 7 };
  assert.equal(cancels(opened), true);
  assert.equal(evaluate(workflow.concurrency.group, opened), evaluate(workflow.concurrency.group, { ...opened, ref: 'refs/heads/main' }));
  assert.notEqual(evaluate(workflow.concurrency.group, opened), evaluate(workflow.concurrency.group, { ...opened, number: 8 }));
});
