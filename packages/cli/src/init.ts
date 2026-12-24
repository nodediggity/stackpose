import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exit, type Io } from './io.ts';
import { version } from './version.ts';

// Shipped beside src/ and dist/.
const template = fileURLToPath(new URL('../templates/basic/', import.meta.url));

// npm leaves dot files out of a package, so the template names them without the dot.
const renamed: { readonly [name: string]: string } = { _gitignore: '.gitignore', _github: '.github', _npmrc: '.npmrc' };

// Only these hold the placeholders.
const filled = new Set(['package.json', 'wrangler.toml', '.github/workflows/deploy.yml']);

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
  const lines: string[] = [];
  const notes: string[] = [];
  for (const [from, file] of await templateFiles()) {
    let text = await readFile(join(template, from), 'utf8');
    if (filled.has(file)) text = text.replaceAll('__NAME__', name).replaceAll('__VERSION__', version);
    try {
      await mkdir(dirname(join(target, file)), { recursive: true });
      // `wx` fails when the file exists, so nothing is ever overwritten, even by a race.
      await writeFile(join(target, file), text, { flag: 'wx' }).catch((error: unknown) => {
        throw codeOf(error) === 'EEXIST' ? exists : error;
      });
      lines.push(`  created ${file}`);
    } catch (error) {
      if (error !== exists) {
        io.stderr(`✗ can't write ${join(dir, file)} (${codeOf(error)})\n`);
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
