import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectName } from '../src/init.ts';
import { folder, run } from './helpers.ts';

const version = (JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const template = new URL('../templates/basic/', import.meta.url);
const made = [
  '.github/workflows/deploy.yml',
  '.gitignore',
  '.npmrc',
  'package.json',
  'src/worker.ts',
  'stackpose.yaml',
  'tsconfig.json',
  'wrangler.toml',
];

async function filesIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

test('init makes a project in a new folder, naming it after the folder', async () => {
  const ran = await run(['init', 'My BFF']);
  const dir = join(ran.dir, 'My BFF');
  assert.deepEqual(await filesIn(dir), made);
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'my-bff');
  assert.deepEqual(pkg.dependencies, { '@stackpose/cloudflare': version, '@stackpose/core': version });
  assert.deepEqual(pkg.devDependencies, { stackpose: version, wrangler: pkg.devDependencies.wrangler });
  assert.match(await readFile(join(dir, 'wrangler.toml'), 'utf8'), /^name = "my-bff"\n/);
  assert.equal(ran.code, 0);
  assert.equal(ran.stderr, '');
});

test('the files are the template, with only the name and versions filled in', async () => {
  const ran = await run(['init', 'api']);
  for (const [from, to] of [['stackpose.yaml', 'stackpose.yaml'], ['_gitignore', '.gitignore'], ['src/worker.ts', 'src/worker.ts']]) {
    assert.equal(await readFile(join(ran.dir, 'api', to!), 'utf8'), await readFile(new URL(from!, template), 'utf8'), to);
  }
  const pkg = await readFile(join(ran.dir, 'api/package.json'), 'utf8');
  assert.doesNotMatch(pkg, /__NAME__|__VERSION__/);
});

test("init's project runs no dependency's install script, on any npm version", async () => {
  const ran = await run(['init', 'api']);
  assert.equal(await readFile(join(ran.dir, 'api/.npmrc'), 'utf8'), [
    '# No dependency runs a script of its own when it is installed. Scripts you run by name,',
    '# such as npm run dev, still run. To run one package\'s, after reading it:',
    '#   npm rebuild <package> --ignore-scripts=false',
    'ignore-scripts=true',
    '',
  ].join('\n'));
});

test('init lists what it made and says what to do next', async () => {
  const ran = await run(['init', 'api']);
  assert.equal(
    ran.stdout,
    [
      '✓ made a stackpose project in api',
      ...made.map((file) => `  created ${file}`),
      '',
      'Next:',
      '  cd api',
      '  npm install            # and commit the lockfile: the workflow runs npm ci',
      '  npx stackpose validate',
      '  npm run dev            # serves on http://localhost:8787',
      '  curl localhost:8787/users/1/overview',
      '',
      'To deploy from GitHub Actions, add the repository secrets CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.',
      'Set a secret that stackpose.yaml reads as ${env.NAME} with: npx wrangler secret put NAME',
      '',
    ].join('\n'),
  );
});

test('init with no folder makes the project here, named after this folder', async () => {
  const ran = await run(['init']);
  assert.deepEqual(await filesIn(ran.dir), made);
  assert.doesNotMatch(ran.stdout, /  cd /);
  assert.match(ran.stdout, /^✓ made a stackpose project in \.\n/);
  const name = JSON.parse(await readFile(join(ran.dir, 'package.json'), 'utf8')).name;
  assert.equal(name, projectName(ran.dir));
});

test('init never overwrites, and says what each skipped file means', async () => {
  const ran = await run(['init', 'api'], {
    'api/package.json': '{"name": "mine"}\n',
    'api/wrangler.toml': 'name = "mine"\n',
    'api/stackpose.yaml': 'version: 1\n',
    'api/.npmrc': 'save-exact=true\n',
  });
  assert.equal(await readFile(join(ran.dir, 'api/package.json'), 'utf8'), '{"name": "mine"}\n');
  assert.equal(await readFile(join(ran.dir, 'api/stackpose.yaml'), 'utf8'), 'version: 1\n');
  assert.deepEqual(await filesIn(join(ran.dir, 'api')), made);
  const lines = ran.stdout.split('\n');
  assert.ok(lines.includes('  skipped package.json (already exists)'));
  assert.ok(lines.includes('  skipped stackpose.yaml (already exists)'));
  assert.ok(lines.includes('  created src/worker.ts'));
  assert.match(ran.stdout, /\n! package\.json was already there: add the scripts "validate", "build", "dev" and "deploy", and the dependencies, from a new project\n/);
  assert.match(ran.stdout, /\n! wrangler\.toml was already there: it needs main = "src\/worker\.ts"\n/);
  assert.match(ran.stdout, /\n! \.npmrc was already there: add ignore-scripts=true, so no dependency runs a script when it's installed\n/);
  assert.equal(ran.code, 0);
});

test("a folder that can't be made exits 2", async () => {
  const ran = await run(['init', 'taken'], { taken: 'a file' });
  assert.match(ran.stderr, /^✗ can't make a project in taken \(E[A-Z]+\)\n$/);
  assert.equal(ran.code, 2);
});

test('the project name: lower case, other characters as dashes, never empty', () => {
  assert.equal(projectName('/work/My BFF'), 'my-bff');
  assert.equal(projectName('/work/__api.v2__'), 'api-v2');
  assert.equal(projectName('/work/café-app'), 'caf-app');
  assert.equal(projectName('/work/a--b'), 'a-b');
  assert.equal(projectName('/work/---'), 'stackpose-bff');
  assert.equal(projectName('/'), 'stackpose-bff');
});

test('init takes one folder and no flags', async () => {
  assert.match((await run(['init', 'a', 'b'])).stderr, /^✗ unexpected argument "b"\n/);
  assert.match((await run(['init', '--out', 'x'])).stderr, /^✗ unknown flag "--out"\n/);
});

test("a file in the way of a folder, or a folder that can't be written, exits 2", async () => {
  const blocked = await run(['init', 'api'], { 'api/src': 'a file' });
  assert.match(blocked.stderr, /^✗ can't write api\/src\/worker\.ts \(E[A-Z]+\)\n$/);
  assert.equal(blocked.code, 2);

  const dir = await folder();
  // The folders inside stay writable, so the first file the locked folder refuses is .gitignore.
  await mkdir(join(dir, 'locked/.github/workflows'), { recursive: true });
  await chmod(join(dir, 'locked'), 0o555);
  try {
    const locked = await run(['init', join(dir, 'locked')]);
    assert.match(locked.stderr, /^✗ can't write .*locked\/\.gitignore \(EACCES\)\n$/);
    assert.equal(locked.code, 2);
  } finally {
    await chmod(join(dir, 'locked'), 0o755);
  }
});

test("the workflow checks with the Action released with the CLI, and deploys only from main", async () => {
  const ran = await run(['init', 'api']);
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  const workflow = await readFile(join(ran.dir, 'api/.github/workflows/deploy.yml'), 'utf8');
  const written = await readFile(new URL('_github/workflows/deploy.yml', template), 'utf8');
  assert.equal(workflow, written.replaceAll('__VERSION__', version));
  assert.equal(workflow.match(/uses: nodediggity\/stackpose\/action@[^\s]+/g)?.join(), `uses: nodediggity/stackpose/action@v${version}`);
  assert.doesNotMatch(workflow, /__NAME__|__VERSION__/);
  assert.doesNotMatch(workflow, /npx stackpose validate|wrangler deploy --dry-run/);
  assert.match(workflow, /cloudflare\/wrangler-action@[0-9a-f]{40} # v4\.1\.3/);
});
