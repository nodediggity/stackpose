import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..', '..', '..');
const text = readFileSync(join(root, 'action', 'action.yml'), 'utf8');
const action = parse(text);
const steps: Record<string, any>[] = action.runs.steps;

test('the Action is a composite that checks a project and never deploys', () => {
  assert.equal(action.runs.using, 'composite');
  assert.match(action.name, /stackpose/);
  const scripts = steps.map((step) => step.run ?? '').join('\n');
  assert.match(scripts, /npm ci/);
  assert.match(scripts, /stackpose validate/);
  assert.match(scripts, /stackpose build/);
  assert.match(scripts, /wrangler deploy --dry-run/);
  assert.doesNotMatch(scripts.replace(/wrangler deploy --dry-run/g, ''), /wrangler deploy|wrangler publish|CLOUDFLARE_API_TOKEN/);
});

test('its inputs are optional, with defaults, and its outputs come from its steps', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(action.inputs as Record<string, any>).map(([name, input]) => [name, [input.required ?? false, input.default]])),
    { 'working-directory': [false, '.'], config: [false, 'stackpose.yaml'], 'node-version': [false, '22'], openapi: [false, ''] },
  );
  for (const input of Object.values(action.inputs as Record<string, any>)) assert.ok(input.description, 'each input is described');
  assert.deepEqual(Object.keys(action.outputs), ['config-json', 'openapi']);
  const ids = new Set(steps.map((step) => step.id).filter(Boolean));
  for (const output of Object.values(action.outputs as Record<string, any>)) {
    assert.ok(output.description);
    const [, id] = /^\$\{\{ steps\.([a-z-]+)\.outputs\.[a-z-]+ \}\}$/.exec(output.value) ?? [];
    assert.ok(id !== undefined && ids.has(id), output.value);
  }
});

test('no script reads an expression: inputs reach the shell only through env', () => {
  for (const step of steps) {
    if (step.run === undefined) continue;
    assert.doesNotMatch(step.run, /\$\{\{/, step.name);
    assert.equal(step.shell, 'bash', step.name);
  }
});

test("every script runs in the project's folder", () => {
  for (const step of steps.filter((step) => step.run !== undefined)) {
    assert.equal(step['working-directory'], '${{ inputs.working-directory }}', step.name);
  }
});

test('every action it uses is pinned by SHA with its version, as our CI pins it', () => {
  const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
  const uses = text.split('\n').filter((line) => /^\s*- uses:|^\s*uses:/.test(line));
  assert.ok(uses.length > 0);
  for (const line of uses) {
    const match = /uses: ([\w./-]+)@([0-9a-f]{40}) # v\d+\.\d+\.\d+$/.exec(line);
    assert.ok(match, line);
    assert.ok(ci.includes(`${match[1]}@${match[2]}`), `${match[1]} is pinned to the SHA ci.yml uses`);
  }
});

test("problems are matched on validate's output and the matcher is removed after", () => {
  const validate = steps.find((step) => /stackpose validate/.test(step.run ?? ''));
  assert.ok(validate);
  assert.match(validate.run, /::add-matcher::\$MATCHER/);
  assert.match(validate.run, /::remove-matcher owner=stackpose::/);
  assert.equal(validate.env.MATCHER, '${{ github.action_path }}/stackpose-problems.json');
});

test('our CI runs the Action from the checkout, on a valid project and on one with a problem', () => {
  const ci = parse(readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8'));
  const job = ci.jobs.action;
  assert.ok(job, 'ci.yml has an action job');
  const uses: Record<string, any>[] = job.steps.filter((step: Record<string, any>) => step.uses === './action');
  assert.equal(uses.length, 2);
  const [good, broken] = uses;
  assert.equal(good!['continue-on-error'], undefined);
  assert.equal(good!.with.openapi, 'openapi.json');
  assert.equal(broken!['continue-on-error'], true);
  // setup-node only caches from a lockfile inside the repository, as a real project's is.
  for (const run of uses) assert.match(run.with['working-directory'], /^[\w-]+(\/[\w-]+)*$/, 'a folder inside the checkout');
  const checks = job.steps.map((step: Record<string, any>) => `${JSON.stringify(step.env ?? {})} ${step.run ?? ''}`).join('\n');
  assert.match(checks, new RegExp(`steps\\.${good!.id}\\.outputs\\.config-json`));
  assert.match(checks, new RegExp(`steps\\.${good!.id}\\.outputs\\.openapi`));
  assert.match(checks, new RegExp(`steps\\.${broken!.id}\\.outcome`));
  assert.ok(ci.jobs.test.needs.includes('action'), 'the required test job waits for it');
  assert.match(JSON.stringify(ci.jobs.test.steps), /needs\.action\.result/);
});
