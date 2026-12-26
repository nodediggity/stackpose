import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import * as core from '@stackpose/core';
import { help } from 'stackpose';

const root = join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const folders = ['core', 'cloudflare', 'cli'];
const readmes = ['README.md', 'action/README.md', ...folders.map((folder) => `packages/${folder}/README.md`)];
const name = (folder: string) => (JSON.parse(read(`packages/${folder}/package.json`)) as { name: string }).name;

/** Every link target in a Markdown file, from `[text](target)`. */
const links = (markdown: string) => [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!);

test('no README says stackpose is unpublished or unfinished', () => {
  for (const file of readmes) assert.doesNotMatch(read(file), /not (yet )?published|published to npm yet|being built|not usable/i, file);
});

for (const folder of folders) {
  test(`${folder}'s README, its page on npm, is titled with its package name and links only to full addresses`, () => {
    const readme = read(`packages/${folder}/README.md`);
    assert.equal(readme.split('\n')[0], `# ${name(folder)}`);
    for (const target of links(readme)) assert.match(target, /^(https:\/\/|#)/, `${folder}: ${target}`);
  });
}

test('the root README starts a project with the real CLI, and the starter has the scripts it names', () => {
  const readme = read('README.md');
  assert.ok(readme.includes(`npx ${name('cli')} init my-app`), 'init');
  const scripts = (JSON.parse(read('packages/cli/templates/basic/package.json')) as { scripts: Record<string, string> }).scripts;
  for (const script of ['dev', 'deploy']) {
    assert.ok(readme.includes(`npm run ${script}`), script);
    assert.ok(script in scripts, `the starter has no ${script} script`);
  }
});

test("the CLI's README covers every command its help lists", () => {
  const commands = [...help.matchAll(/^ {2}stackpose ([a-z]+)/gm)].map((match) => match[1]!);
  assert.ok(commands.length >= 5, commands.join(' '));
  const readme = read('packages/cli/README.md');
  for (const command of commands) assert.ok(readme.includes(`stackpose ${command}`), command);
});

test("the engine's README imports only what the engine exports", () => {
  const readme = read('packages/core/README.md');
  const imported = [...readme.matchAll(/import \{([^}]+)\} from '@stackpose\/core'/g)].flatMap((match) =>
    match[1]!.split(',').map((part) => part.trim().replace(/^type /, '')).filter(Boolean),
  );
  assert.ok(imported.length > 0, 'no import from @stackpose/core');
  for (const id of imported) assert.ok(id in core || /^[A-Z]/.test(id), id);
});

test("the deploying page explains blocked install scripts, with the one-package command the starter's .npmrc gives", () => {
  const guide = read('docs/deploying.md');
  const section = guide.split(/^## /m).find((part) => part.startsWith('Install scripts\n'));
  assert.ok(section, 'no "Install scripts" section');
  const npmrc = read('packages/cli/templates/basic/_npmrc');
  const command = /npm rebuild <package> --ignore-scripts=false/.exec(npmrc)?.[0];
  assert.ok(command, 'the starter has no rebuild command');
  assert.ok(section.includes(command.replace('<package>', 'esbuild')) || section.includes(command), 'the command');
  for (const words of ['ignore-scripts=true', '--ignore-scripts', 'npm run dev']) assert.ok(section.includes(words), words);
});

test("the CLI's README says init writes the .npmrc that blocks install scripts", () => {
  assert.match(read('packages/cli/README.md'), /`init`[^\n]*`\.npmrc`|`\.npmrc`[^\n]*install scripts/);
});

test('the releasing guide explains approving staged packages, in the order the workflow stages them, and the npm-approved job', () => {
  const guide = read('docs/development/releasing.md');
  const workflow = read('.github/workflows/release.yml');
  for (const words of ['npm stage list', 'npm stage approve', 'npm stage reject', 'npm-approved', 'stage publish', '11.15.0']) assert.ok(guide.includes(words), words);
  const order = /for folder in ([^;]+); do/.exec(workflow)![1]!.split(' ').map((folder) => JSON.parse(read(`${folder}/package.json`)).name as string);
  const positions = order.map((name) => guide.indexOf(`\`${name}\``));
  for (const [index, position] of positions.entries()) assert.ok(position >= 0, order[index]);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, `the guide lists ${order.join(', ')} in that order`);
  assert.doesNotMatch(guide, /publishes `@stackpose\/core`/, 'the workflow no longer publishes');
});

test('the deploying page explains previews: what each pull request gets, their secrets and upstreams, forks, Access and cleanup', () => {
  const section = read('docs/deploying.md').split(/^## /m).find((part) => part.startsWith('Previews\n'));
  assert.ok(section, 'no "Previews" section');
  for (const words of ['pr-<number>', 'View deployment', 'wrangler preview delete', 'production', 'secrets', 'fork', 'pull_request_target', 'Cloudflare Access', 'baseUrl', '[previews]', 'wrangler preview base-config secret put']) assert.ok(section.includes(words), words);
  assert.match(read('docs/command-line.md'), /`\.github\/workflows\/deploy\.yml` \| [^|]*previews? [^|]*\|/);
});
