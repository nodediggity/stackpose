import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exit, type Io } from './io.ts';
import { version } from './version.ts';

// Shipped beside src/ and dist/.
const template = fileURLToPath(new URL('../templates/basic/', import.meta.url));

// npm leaves dot files out of a package, so the template names them without the dot.
const renamed: { readonly [name: string]: string } = { _gitignore: '.gitignore', _github: '.github', _npmrc: '.npmrc' };

// Only these hold the placeholders.
const workflowFile = '.github/workflows/deploy.yml';
const filled = new Set(['package.json', 'wrangler.toml', workflowFile]);

// Only a file that's already there is skipped: a folder in the way of one is an error.
const exists = Symbol('exists');

// What a file that was already there means for the project.
const skippedMeans: { readonly [file: string]: string } = {
  'package.json': 'add the scripts "validate", "build", "dev" and "deploy", and the dependencies, from a new project',
  'wrangler.toml': 'it needs main = "src/worker.ts"',
  '.npmrc': "add ignore-scripts=true, so no dependency runs a script when it's installed",
};

/**
 * Copies the starter project into `dir`, never overwriting a file that's
 * already there, and says what to do next.
 */
export async function init(dir: string, io: Io): Promise<number> {
  const target = resolve(io.cwd, dir);
  try {
    await mkdir(target, { recursive: true });
  } catch (error) {
    io.stderr(`✗ can't make a project in ${dir} (${codeOf(error)})\n`);
    return exit.failed;
  }

  const name = projectName(target);
  // GitHub reads workflows only at a repository's root, so a project in a folder of one gets its workflow there.
  const root = await repositoryRoot(target);
  const folder = root === undefined || root === target ? undefined : relative(root, target).split(sep).join('/');
  const lines: string[] = [];
  const notes: string[] = [];
  for (const [from, named] of await templateFiles()) {
    let text = await readFile(join(template, from), 'utf8');
    if (filled.has(named)) text = text.replaceAll('__NAME__', name).replaceAll('__VERSION__', version);
    let file = named;
    let path = join(target, file);
    if (named === workflowFile && root !== undefined && folder !== undefined) {
      const workflow = `.github/workflows/stackpose-${name}.yml`;
      text = forFolder(text, folder, name, workflow);
      path = join(root, workflow);
      file = relative(target, path).split(sep).join('/');
      notes.push(`The workflow is at the repository's root, where GitHub reads it, and runs for changes in ${folder}.\n`);
    }
    try {
      await mkdir(dirname(path), { recursive: true });
      // `wx` fails when the file exists, so nothing is ever overwritten, even by a race.
      await writeFile(path, text, { flag: 'wx' }).catch((error: unknown) => {
        throw codeOf(error) === 'EEXIST' ? exists : error;
      });
      lines.push(`  created ${file}`);
    } catch (error) {
      if (error !== exists) {
        io.stderr(`✗ can't write ${relative(io.cwd, path) || path} (${codeOf(error)})\n`);
        return exit.failed;
      }
      lines.push(`  skipped ${file} (already exists)`);
      const means = skippedMeans[file];
      if (means !== undefined) notes.push(`! ${file} was already there: ${means}\n`);
    }
  }

  const next = [
    ...(relative(io.cwd, target) === '' ? [] : [`  cd ${dir}`]),
    '  npm install            # and commit the lockfile: the workflow runs npm ci',
    '  npx stackpose validate',
    '  npm run dev            # serves on http://localhost:8787',
    '  curl localhost:8787/users/1/overview',
  ];
  io.stdout(
    [
      `✓ made a stackpose project in ${dir}`,
      ...lines,
      '',
      ...(notes.length > 0 ? [notes.join('').trimEnd(), ''] : []),
      'Next:',
      ...next,
      '',
      'To deploy from GitHub Actions, add the repository secrets CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.',
      'Set a secret that stackpose.yaml reads as ${env.NAME} with: npx wrangler secret put NAME',
      '',
    ].join('\n'),
  );
  return exit.ok;
}

/** The nearest folder at or above `dir` holding `.git`, a folder or, in a worktree, a file: the repository's root. */
async function repositoryRoot(dir: string): Promise<string | undefined> {
  for (let at = dir; ; at = dirname(at)) {
    if (await access(join(at, '.git')).then(() => true, () => false)) return at;
    if (dirname(at) === at) return undefined;
  }
}

/**
 * The starter workflow, for a project in `folder` of a repository: it runs there, only for changes to the folder or
 * itself, and its concurrency groups are the project's own, so two projects in one repository don't share them.
 */
export function forFolder(text: string, folder: string, name: string, workflow: string): string {
  const quoted = (value: string) => JSON.stringify(value);
  const paths = `    paths: [${quoted(`${folder}/**`)}, ${quoted(workflow)}]\n`;
  const edits: [string, string, 'one' | 'each'][] = [
    ['name: stackpose\n', `name: ${quoted(`stackpose (${folder})`)}\n`, 'one'],
    ['  push:\n    branches: [main]\n', `  push:\n    branches: [main]\n${paths}`, 'one'],
    ['    types: [opened, synchronize, reopened, closed]\n', `    types: [opened, synchronize, reopened, closed]\n${paths}`, 'one'],
    ['permissions:\n  contents: read\n\n', `permissions:\n  contents: read\n\ndefaults:\n  run:\n    working-directory: ${quoted(folder)}\n\n`, 'one'],
    ['  group: stackpose-', `  group: stackpose-${name}-`, 'one'],
    [`      - uses: nodediggity/stackpose/action@v${version}\n`, `      - uses: nodediggity/stackpose/action@v${version}\n        with:\n          working-directory: ${quoted(folder)}\n`, 'one'],
    ['          cache: npm\n', `          cache: npm\n          cache-dependency-path: ${quoted(`${folder}/package-lock.json`)}\n`, 'each'],
    ['          accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}\n', `          accountId: \${{ secrets.CLOUDFLARE_ACCOUNT_ID }}\n          workingDirectory: ${quoted(folder)}\n`, 'each'],
  ];
  for (const [from, to, how] of edits) {
    const count = text.split(from).length - 1;
    if (count === 0 || (how === 'one' && count > 1)) throw new Error(`the starter workflow changed: expected ${how === 'one' ? 'one' : 'some'} ${JSON.stringify(from)}`);
    // A function, so a folder named with $& or $1 is written as it is.
    text = text.replaceAll(from, () => to);
  }
  return text;
}

/** The folder's name in lower case, with each run of other characters, dashes included, as one dash. */
export function projectName(folder: string): string {
  const name = basename(folder)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return name === '' ? 'stackpose-bff' : name;
}

/** Each template file and the name it's written as, with `/`, in order of that name. */
async function templateFiles(): Promise<[from: string, to: string][]> {
  const entries = await readdir(template, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry): [string, string] => {
      const from = relative(template, join(entry.parentPath, entry.name)).split(sep).join('/');
      return [from, outputName(from)];
    })
    .sort(([, a], [, b]) => (a < b ? -1 : 1));
}

function outputName(file: string): string {
  const [first = '', ...rest] = file.split('/');
  return [renamed[first] ?? first, ...rest].join('/');
}

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? 'unknown error';
}
