import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createWorker } from '@stackpose/cloudflare';
import { starter } from '../../core/test/fixtures.ts';
import { parseYaml } from '../src/yaml.ts';

const template = new URL('../templates/basic/', import.meta.url);

async function templateConfig(): Promise<unknown> {
  const parsed = parseYaml(await readFile(new URL('stackpose.yaml', template), 'utf8'));
  assert.ok(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.problems));
  return parsed.value;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test("the template's config is the core's starter fixture", async () => {
  assert.deepEqual(await templateConfig(), starter);
});

test('the starter route calls three upstreams and answers with what the screen shows', async () => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    const { pathname, search } = new URL(url);
    calls.push(pathname + search);
    if (pathname === '/users/1') return json({ id: 1, name: 'Leanne', email: 'l@x.io', company: { name: 'Romaguera' }, address: { big: 'blob' } });
    if (pathname === '/posts') return json([{ id: 1, userId: 1, title: 'p1', body: 'long' }, { id: 2, userId: 1, title: 'p2', body: 'long' }]);
    if (pathname === '/albums') return json([{ id: 7, userId: 1, title: 'a1' }]);
    return json({}, 404);
  };
  const worker = createWorker(await templateConfig(), { fetch, log: null });
  const response = await worker.fetch(new Request('https://bff.test/users/1/overview'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    user: { id: 1, name: 'Leanne', email: 'l@x.io', company: 'Romaguera' },
    latestPosts: [{ id: 1, title: 'p1' }, { id: 2, title: 'p2' }],
    albums: [{ title: 'a1' }],
  });
  assert.deepEqual(calls.sort(), ['/albums?userId=1', '/posts?userId=1&_limit=3', '/users/1']);
});

test('in the starter route, failing posts are left out and failing albums become []', async () => {
  const fetch = async (url: string) =>
    new URL(url).pathname === '/users/1' ? json({ id: 1, name: 'L', email: 'e', company: { name: 'C' } }) : json({}, 500);
  const worker = createWorker(await templateConfig(), { fetch, log: null });
  const response = await worker.fetch(new Request('https://bff.test/users/1/overview'));
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal('latestPosts' in body, false);
  assert.deepEqual(body.albums, []);
});

test("the template's files are all there, with npm's dot files renamed", async () => {
  const files = ['stackpose.yaml', 'package.json', 'wrangler.toml', 'tsconfig.json', 'src/worker.ts', '_gitignore', '_npmrc', '_github/workflows/deploy.yml'];
  for (const file of files) assert.ok((await readFile(new URL(file, template), 'utf8')).length > 0, file);
});

test("the template's wrangler.toml has the previews block that wrangler preview refuses to run without", async () => {
  const wrangler = await readFile(new URL('wrangler.toml', template), 'utf8');
  assert.match(wrangler, /^\[previews(\.[a-z_]+)?\]$/m);
});

test('the package ships the template', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { files: string[] };
  assert.deepEqual(pkg.files, ['dist', 'templates']);
});
