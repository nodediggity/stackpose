import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { dev, nodeSystem, watchWith, type System } from '../src/dev.ts';
import type { Io } from '../src/io.ts';
import { folder, run, starter } from './helpers.ts';

const small = (path: string) => `version: 1
upstreams:
  api: { baseUrl: https://api.example.com }
routes:
  - path: ${path}
    steps: { user: { upstream: api, path: /me } }
    respond: $user
`;

/** A Wrangler that runs until told what to exit with, and a watcher the test fires. */
/** `wrangler: null` stands for a project without Wrangler installed. */
function fakeSystem(wrangler: string | null = '/project/node_modules/.bin/wrangler') {
  const started: { command: string; args: readonly string[]; cwd: string }[] = [];
  let onStart: () => void = () => {};
  const startedOnce = new Promise<void>((resolve) => (onStart = resolve));
  let exitWith: (code: number) => void = () => {};
  let changed: () => Promise<void> = async () => {};
  let watching: string | undefined;
  let unwatched = false;
  const system: System = {
    findWrangler: async () => wrangler ?? undefined,
    start: (command, args, cwd) => {
      started.push({ command, args, cwd });
      onStart();
      return { exited: new Promise<number>((resolve) => (exitWith = resolve)) };
    },
    watch: (file, onChange) => {
      watching = file;
      changed = onChange;
      return () => (unwatched = true);
    },
  };
  return {
    system,
    started,
    /** Resolves once wrangler has been started. */
    running: () => startedOnce,
    exit: (code: number) => exitWith(code),
    change: () => changed(),
    watching: () => watching,
    unwatched: () => unwatched,
  };
}

function capture(cwd: string) {
  const out = { stdout: '', stderr: '' };
  const io: Io = { cwd, stdout: (text) => (out.stdout += text), stderr: (text) => (out.stderr += text) };
  return { io, out };
}

test("dev builds, then runs the project's wrangler dev in the config's folder", async () => {
  const dir = await folder({ 'api/stackpose.yaml': small('/me') });
  const fake = fakeSystem();
  const { io, out } = capture(dir);
  const running = dev('api/stackpose.yaml', ['--port', '9000'], io, fake.system);
  await fake.running();
  assert.deepEqual(fake.started, [{ command: '/project/node_modules/.bin/wrangler', args: ['dev', '--port', '9000'], cwd: join(dir, 'api') }]);
  assert.equal(out.stdout, '✓ built api/stackpose.yaml -> api/.stackpose/config.json (1 route, 1 step, 1 upstream)\n');
  assert.equal(fake.watching(), join(dir, 'api/stackpose.yaml'));
  fake.exit(3);
  assert.equal(await running, 3);
  assert.equal(fake.unwatched(), true);
});

test('a saved change is rebuilt, and a save with problems keeps the last good build', async () => {
  const dir = await folder({ 'stackpose.yaml': small('/me') });
  const fake = fakeSystem();
  const { io, out } = capture(dir);
  const running = dev('stackpose.yaml', [], io, fake.system);
  await fake.running();
  const built = () => readFile(join(dir, '.stackpose/config.json'), 'utf8').then((text) => JSON.parse(text).routes[0].path);

  await writeFile(join(dir, 'stackpose.yaml'), small('/you'));
  await fake.change();
  assert.equal(await built(), '/you');

  out.stdout = '';
  await writeFile(join(dir, 'stackpose.yaml'), 'version: 2\n');
  await fake.change();
  assert.equal(await built(), '/you');
  assert.match(out.stderr, /^✗ stackpose\.yaml has 3 problems:\n/);
  assert.match(out.stderr, /\nthe last good build is still being served\n$/);
  assert.equal(out.stdout, '');
  assert.equal(fake.started.length, 1);

  fake.exit(0);
  assert.equal(await running, 0);
});

test("a config with problems at the start exits 1 and doesn't start wrangler", async () => {
  const dir = await folder({ 'stackpose.yaml': 'version: 2\n' });
  const fake = fakeSystem();
  const { io, out } = capture(dir);
  assert.equal(await dev('stackpose.yaml', [], io, fake.system), 1);
  assert.match(out.stderr, /^✗ stackpose\.yaml has 3 problems:\n/);
  assert.deepEqual(fake.started, []);
  assert.equal(fake.watching(), undefined);
});

test("without wrangler installed, dev exits 2 and says what to do", async () => {
  const dir = await folder({ 'stackpose.yaml': small('/me') });
  const fake = fakeSystem(null);
  const { io, out } = capture(dir);
  assert.equal(await dev('stackpose.yaml', [], io, fake.system), 2);
  assert.match(out.stderr, /✗ wrangler isn't installed for this project: run npm install\n$/);
  assert.deepEqual(fake.started, []);
});

test('dev takes a file, and passes what follows -- to wrangler', async () => {
  const missing = await run(['dev', 'nope.yaml', '--', '--port', '9000']);
  assert.equal(missing.stderr, '✗ nope.yaml not found\n');
  assert.equal(missing.code, 2);
  assert.match((await run(['dev', '--port', '9000'])).stderr, /^✗ unknown flag "--port"\n/);
  assert.match((await run(['dev', 'a.yaml', 'b.yaml'])).stderr, /^✗ unexpected argument "b\.yaml"\n/);
  assert.match((await run(['validate', '--', 'x'])).stderr, /^✗ unknown flag "--"\n/);
  // Help after -- is Wrangler's: dev goes on to check its file, which isn't there.
  assert.equal((await run(['dev', 'nope.yaml', '--', '--help'])).stderr, '✗ nope.yaml not found\n');
});

test('the real system finds wrangler in node_modules/.bin, here or above', async () => {
  const dir = await folder({ 'node_modules/.bin/wrangler': '', 'app/stackpose.yaml': '' });
  assert.equal(await nodeSystem.findWrangler(join(dir, 'app')), join(dir, 'node_modules/.bin/wrangler'));
  assert.equal(await nodeSystem.findWrangler(await folder()), undefined);
});

test('the real system starts a process and gives its exit code', async () => {
  const dir = await folder();
  const started = nodeSystem.start(process.execPath, ['-e', 'process.exit(3)'], dir);
  assert.equal(await started.exited, 3);
});

test('the real system sees a save, even by an editor that replaces the file', async (t) => {
  const dir = await folder({ 'stackpose.yaml': 'a' });
  let seen = false;
  const unwatch = nodeSystem.watch(join(dir, 'stackpose.yaml'), async () => {
    seen = true;
  });
  // Runs even when the test times out, so a watch that never fires can't keep the run alive.
  let stopped = false;
  t.after(() => {
    stopped = true;
    unwatch();
  });
  await writeFile(join(dir, 'other.txt'), 'not the config');
  // macOS can miss a change made just after a watch starts, so the editor saves again until one is seen.
  for (let save = 0; !seen && !stopped; save += 1) {
    await writeFile(join(dir, 'stackpose.yaml.tmp'), `b${save}`);
    await rename(join(dir, 'stackpose.yaml.tmp'), join(dir, 'stackpose.yaml'));
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
});

test('watching takes the folder, keeps to the config, and gives one call per burst', async () => {
  let folderWatched: string | undefined;
  let emit: (name: string | null) => void = () => {};
  let stopped = false;
  const pending: (() => void)[] = [];
  const cancelled: number[] = [];
  const watch = watchWith({
    folder: (folder, onEvent) => {
      folderWatched = folder;
      emit = onEvent;
      return () => (stopped = true);
    },
    later: (run) => {
      const id = pending.push(run) - 1;
      return () => cancelled.push(id);
    },
  });
  let calls = 0;
  const unwatch = watch('/project/api/stackpose.yaml', async () => {
    calls += 1;
  });
  assert.equal(folderWatched, '/project/api');

  emit('notes.txt');
  emit(null);
  assert.equal(pending.length, 0);

  emit('stackpose.yaml');
  emit('stackpose.yaml');
  assert.deepEqual(cancelled, [0]);
  pending[1]!();
  assert.equal(calls, 1);

  emit('stackpose.yaml');
  unwatch();
  assert.deepEqual(cancelled, [0, 2]);
  assert.equal(stopped, true);
});
