import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { help } from '../src/main.ts';
import { run, starter } from './helpers.ts';

const files = { 'stackpose.yaml': starter };

test('no arguments, help, -h and --help print the help and exit 0', async () => {
  for (const args of [[], ['help'], ['-h'], ['--help'], ['validate', '--help'], ['build', '-h']]) {
    const ran = await run(args, files);
    assert.equal(ran.stdout, help, args.join(' '));
    assert.equal(ran.stderr, '');
    assert.equal(ran.code, 0);
  }
});

test('the help lists the commands there are', () => {
  assert.match(help, /^stackpose - /);
  assert.match(help, /\n  stackpose validate \[file\] /);
  assert.match(help, /\n  stackpose build \[file\] \[--out <path>\] /);
  assert.match(help, /\n  stackpose --version /);
  assert.match(help, /\n  stackpose init \[folder\] /);
  assert.match(help, /\n  stackpose dev \[file\] \[-- <wrangler args>\]\n/);
  assert.doesNotMatch(help, /deploy/);
});

test('--version and -v print the CLI version', async () => {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  for (const flag of ['--version', '-v']) {
    const ran = await run([flag]);
    assert.equal(ran.stdout, `stackpose ${version}\n`);
    assert.equal(ran.code, 0);
  }
});

test('an unknown command exits 2, suggesting the one meant, then the help', async () => {
  const ran = await run(['valdate'], files);
  assert.equal(ran.stdout, '');
  assert.equal(ran.stderr, `✗ unknown command "valdate" (did you mean "validate"?)\n\n${help}`);
  assert.equal(ran.code, 2);
  assert.equal((await run(['deploy'], files)).stderr, `✗ unknown command "deploy"\n\n${help}`);
});

test('an unknown flag exits 2, suggesting the one meant', async () => {
  const ran = await run(['build', '--ouy', 'x.json'], files);
  assert.equal(ran.stderr, `✗ unknown flag "--ouy" (did you mean "--out"?)\n\n${help}`);
  assert.equal(ran.code, 2);
  assert.equal((await run(['validate', '--out', 'x.json'], files)).stderr, `✗ unknown flag "--out"\n\n${help}`);
  assert.equal((await run(['validate', '-x'], files)).stderr, `✗ unknown flag "-x"\n\n${help}`);
  assert.equal((await run(['--verbose'], files)).stderr, `✗ unknown flag "--verbose"\n\n${help}`);
});

test('an extra argument exits 2', async () => {
  const ran = await run(['validate', 'a.yaml', 'b.yaml'], files);
  assert.equal(ran.stderr, `✗ unexpected argument "b.yaml"\n\n${help}`);
  assert.equal(ran.code, 2);
});

test('help and --version take nothing after them', async () => {
  assert.equal((await run(['help', 'build'])).stderr, `✗ unexpected argument "build"\n\n${help}`);
  assert.equal((await run(['--version', 'x'])).stderr, `✗ unexpected argument "x"\n\n${help}`);
});

test('--out needs a path, once', async () => {
  for (const args of [['build', '--out'], ['build', '--out='], ['build', '--out', '-x']]) {
    const ran = await run(args, files);
    assert.equal(ran.stderr, `✗ --out needs a path\n\n${help}`, args.join(' '));
    assert.equal(ran.code, 2);
  }
  const twice = await run(['build', '--out', 'a.json', '--out=b.json'], files);
  assert.equal(twice.stderr, `✗ --out is given twice\n\n${help}`);
  assert.equal(twice.code, 2);
});

test('nothing is read or written when the arguments are wrong', async () => {
  const ran = await run(['build', 'missing.yaml', '--ouy', 'x.json']);
  assert.doesNotMatch(ran.stderr, /not found/);
  assert.equal(ran.code, 2);
});
