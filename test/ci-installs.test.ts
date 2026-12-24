import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');

// Every file that installs packages in CI: ours, the Action's, and the starter's.
const files = [
  ...readdirSync(join(root, '.github', 'workflows')).map((file) => `.github/workflows/${file}`),
  'action/action.yml',
  'packages/cli/templates/basic/_github/workflows/deploy.yml',
];

type Step = { run?: string };
type Document = { jobs?: Record<string, { steps?: Step[] }>; runs?: { steps?: Step[] } };

/** Each command a file's steps run that installs packages with npm. */
function installs(file: string): string[] {
  const document = parse(readFileSync(join(root, file), 'utf8')) as Document;
  const steps = [...Object.values(document.jobs ?? {}).flatMap((job) => job.steps ?? []), ...(document.runs?.steps ?? [])];
  return steps.flatMap((step) => (step.run ?? '').split('\n')).filter((line) => /\bnpm (ci|install|i)\b/.test(line));
}

test('CI, the Action and the starter install packages in at least one place each', () => {
  for (const file of ['.github/workflows/ci.yml', '.github/workflows/release.yml', 'action/action.yml', 'packages/cli/templates/basic/_github/workflows/deploy.yml']) {
    assert.ok(installs(file).length > 0, file);
  }
});

test('every install in CI blocks install scripts, whatever the project or npm version', () => {
  for (const file of files) {
    for (const line of installs(file)) assert.match(line, /--ignore-scripts(\s|$)/, `${file}: ${line.trim()}`);
  }
});
