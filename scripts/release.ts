// What the release workflow checks before it publishes, and the order it publishes in.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Each package's folder, every one after the packages it depends on. */
export const publishOrder: readonly string[] = ['packages/core', 'packages/cloudflare', 'packages/cli'];

/** Why `tag` can't be released from the repository at `root`: an empty list when it can. */
export function releaseProblems(tag: string, root: string): string[] {
  const match = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(tag);
  if (!match) return [`${tag} isn't a tag like v1.2.3`];
  const version = match[1]!;
  const problems: string[] = [];
  for (const folder of publishOrder) {
    const pkg = JSON.parse(readFileSync(join(root, folder, 'package.json'), 'utf8')) as { name: string; version: string };
    if (pkg.version !== version) problems.push(`${pkg.name} is ${pkg.version}, not ${version}`);
  }
  const notes = `release-notes/${version}.md`;
  if (!existsSync(join(root, notes))) problems.push(`${notes} is missing`);
  else if (readFileSync(join(root, notes), 'utf8').trim() === '') problems.push(`${notes} is empty`);
  return problems;
}

/** Whether this npm has `npm stage publish`, which first shipped in npm 11.15.0. */
export function npmCanStage(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.\d+/.exec(version);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 11 || (major === 11 && minor >= 15);
}
