import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { main } from '../src/main.ts';

const made: string[] = [];
after(() => Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true }))));

export type Ran = { readonly code: number; readonly stdout: string; readonly stderr: string; readonly dir: string };

/** A new folder holding `files`, removed when the test file finishes. */
export async function folder(files: { readonly [path: string]: string } = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'stackpose-cli-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

/** Runs the command in a new folder holding `files`, capturing its output. */
export async function run(args: readonly string[], files: { readonly [path: string]: string } = {}): Promise<Ran> {
  const dir = await folder(files);
  let stdout = '';
  let stderr = '';
  const code = await main(args, {
    cwd: dir,
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
  });
  return { code, stdout, stderr, dir };
}

export const starter = `version: 1
upstreams:
  placeholder:
    baseUrl: https://jsonplaceholder.typicode.com
    timeout: 3s
routes:
  - path: /users/:id/overview
    steps:
      user: { upstream: placeholder, path: "/users/\${request.params.id}" }
      posts: { upstream: placeholder, path: /posts, onError: omit }
      albums: { upstream: placeholder, path: /albums, onError: default, default: [] }
    respond:
      user: $user
      posts: $posts
      albums: $albums
`;
