// Makes a starter project from the packed packages, the way a user would get
// it, and runs it on the real Workers runtime under `stackpose dev`.
//
//   npm run build && node scripts/check-starter.ts
//
// The starter's upstream is pointed at a fake on 127.0.0.1, so the check
// doesn't depend on jsonplaceholder. Wrangler comes from npm on each run.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const packages = ['core', 'cloudflare', 'cli'];
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function step(text: string): void {
  console.log(`\n▸ ${text}`);
}

function sh(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

/** The fake upstream: the three jsonplaceholder paths the starter route calls. */
async function fakeUpstream(): Promise<{ server: Server; url: string; calls: string[] }> {
  const calls: string[] = [];
  const bodies: { readonly [path: string]: unknown } = {
    '/users/1': { id: 1, name: 'Leanne', email: 'l@x.io', company: { name: 'Romaguera' } },
    '/posts': [{ id: 1, userId: 1, title: 'p1', body: 'long' }],
    '/albums': [{ id: 7, userId: 1, title: 'a1' }],
  };
  const server = createServer((request, response) => {
    const { pathname, search } = new URL(request.url ?? '/', 'http://upstream');
    calls.push(pathname + search);
    const body = bodies[pathname];
    response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body ?? {}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

/** A free port on 127.0.0.1 for Wrangler. */
async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

/** Asks until `check` passes, for a process that takes a while to be ready. */
async function eventually<T>(what: string, check: () => Promise<T>, seconds: number): Promise<T> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw new Error(`gave up after ${seconds} s waiting until ${what}`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

const work = await mkdtemp(join(tmpdir(), 'stackpose-starter-'));
const upstream = await fakeUpstream();
let devProcess: ReturnType<typeof spawn> | undefined;
try {
  step('packing @stackpose/core, @stackpose/cloudflare and @stackpose/cli');
  sh(npm, ['pack', '--silent', ...packages.flatMap((name) => ['-w', `@stackpose/${name}`]), '--pack-destination', work], root);
  const tarballs = Object.fromEntries(
    (await readdir(work)).filter((file) => file.endsWith('.tgz')).map((file) => [`@stackpose/${file.split('-')[1]}`, `file:${join(work, file)}`]),
  );
  assert.deepEqual(Object.keys(tarballs).sort(), packages.map((name) => `@stackpose/${name}`).sort());

  step('stackpose init app');
  const app = join(work, 'app');
  sh(process.execPath, [join(root, 'packages/cli/dist/bin.js'), 'init', 'app'], work);

  // The packages aren't on npm yet: install the tarballs, here and for each other.
  const pkg = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
  for (const field of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(pkg[field])) if (name in tarballs) pkg[field][name] = tarballs[name];
  }
  pkg.overrides = tarballs;
  await writeFile(join(app, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  const config = join(app, 'stackpose.yaml');
  await writeFile(config, (await readFile(config, 'utf8')).replace('https://jsonplaceholder.typicode.com', upstream.url));

  step('npm install');
  sh(npm, ['install', '--no-audit', '--no-fund'], app);

  step('stackpose validate, stackpose build, wrangler deploy --dry-run');
  console.log(sh(npm, ['exec', '--', 'stackpose', 'validate'], app).trim());
  console.log(sh(npm, ['exec', '--', 'stackpose', 'build'], app).trim());
  sh(npm, ['exec', '--', 'wrangler', 'deploy', '--dry-run', '--outdir', 'dist'], app);

  step('stackpose dev, on workerd');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  devProcess = spawn(process.execPath, [join(app, 'node_modules/@stackpose/cli/dist/bin.js'), 'dev', '--', '--ip', '127.0.0.1', '--port', String(port)], {
    cwd: app,
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: true,
  });

  const health = await eventually('the health check answered', async () => {
    const response = await fetch(`${base}/__stackpose/health`);
    assert.equal(response.status, 200);
    return response;
  }, 90);
  console.log(`health: ${health.status}`);

  const overview = await fetch(`${base}/users/1/overview`);
  assert.equal(overview.status, 200);
  assert.match(overview.headers.get('server-timing') ?? '', /^user;dur=\d+(\.\d+)?, posts;dur=/);
  assert.deepEqual(await overview.json(), {
    user: { id: 1, name: 'Leanne', email: 'l@x.io', company: 'Romaguera' },
    latestPosts: [{ id: 1, title: 'p1' }],
    albums: [{ title: 'a1' }],
  });
  assert.deepEqual([...upstream.calls].sort(), ['/albums?userId=1', '/posts?userId=1&_limit=3', '/users/1']);
  console.log('overview: 200, shaped, with Server-Timing');

  const missing = await fetch(`${base}/nope`);
  assert.equal(missing.status, 404);
  assert.equal(((await missing.json()) as { error: { code: string } }).error.code, 'not_found');
  console.log('unknown path: 404 not_found');

  step('a saved change is served without a restart');
  await writeFile(config, (await readFile(config, 'utf8')).replace('  - path: /users/:id/overview', '  - path: /people/:id/overview'));
  await eventually('the changed route answered', async () => {
    const response = await fetch(`${base}/people/1/overview`);
    assert.equal(response.status, 200);
  }, 60);
  console.log('changed route: 200');

  console.log('\n✓ the starter project works on workerd');
} finally {
  if (devProcess?.pid !== undefined) {
    // stackpose dev and the Wrangler it started share a process group.
    try {
      process.kill(-devProcess.pid, 'SIGINT');
    } catch {}
    await Promise.race([once(devProcess, 'exit'), new Promise((resolve) => setTimeout(resolve, 10_000))]);
    try {
      process.kill(-devProcess.pid, 'SIGKILL');
    } catch {}
  }
  upstream.server.close();
  await rm(work, { recursive: true, force: true });
}
