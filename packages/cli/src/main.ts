import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { formatPath, validateConfig, type Config } from '@stackpose/core';
import { parseYaml, type Position } from './yaml.ts';

/** Where a command reads and writes: the tests pass their own. */
export type Io = {
  readonly cwd: string;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
};

/** Exit codes: the config is valid or built; it has problems; the command couldn't run. */
export const exit = { ok: 0, problems: 1, failed: 2 } as const;

export async function main(args: readonly string[], io: Io): Promise<number> {
  const [command, ...rest] = args;
  const options = rest.flatMap((arg) => (arg.startsWith('--out=') ? ['--out', arg.slice('--out='.length)] : [arg]));
  const at = options.indexOf('--out');
  const out = at === -1 ? undefined : options[at + 1];
  const [file = 'stackpose.yaml'] = at === -1 ? options : [...options.slice(0, at), ...options.slice(at + 2)];

  const checked = await check(file, io);
  if (!checked.ok) return checked.code;
  if (command === 'build') return build(file, out, checked, io);
  io.stdout(`✓ ${file} is valid (${summary(checked.config)})\n`);
  return exit.ok;
}

/**
 * Writes the config as written, as JSON, for the Worker to bundle: beside the
 * config by default, or to `out`, relative to the working folder. The JSON
 * goes to a temporary file first, so a failed build never leaves half a file.
 */
async function build(file: string, out: string | undefined, checked: Valid, io: Io): Promise<number> {
  const target = out === undefined ? resolve(io.cwd, dirname(file), '.stackpose', 'config.json') : resolve(io.cwd, out);
  const shown = relative(io.cwd, target);
  const temporary = join(dirname(target), `.config-${randomUUID()}.tmp`);
  try {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(temporary, `${JSON.stringify(checked.value, null, 2)}\n`);
    await rename(temporary, target);
  } catch (error) {
    // Cleaning up can fail for the same reason the write did, as when the folder is a file.
    await rm(temporary, { force: true }).catch(() => undefined);
    io.stderr(`✗ can't write ${shown} (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})\n`);
    return exit.failed;
  }
  io.stdout(`✓ built ${file} -> ${shown} (${summary(checked.config)})\n`);
  return exit.ok;
}

type Valid = { readonly ok: true; readonly config: Config; readonly value: unknown };
type Checked = Valid | { readonly ok: false; readonly code: number };

/** Reads and validates a config, reporting what's wrong to standard error. */
async function check(file: string, io: Io): Promise<Checked> {
  let text: string;
  try {
    text = await readFile(resolve(io.cwd, file), 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    io.stderr(code === 'ENOENT' ? `✗ ${file} not found\n` : `✗ ${file} can't be read (${code ?? 'unknown error'})\n`);
    return { ok: false, code: exit.failed };
  }

  const parsed = parseYaml(text);
  if (!parsed.ok) {
    report(file, parsed.problems, io);
    return { ok: false, code: exit.problems };
  }
  const result = validateConfig(parsed.value);
  if (!result.ok) {
    const problems = result.problems.map((problem) => {
      const where = problem.path.length === 0 ? 'the config' : formatPath(problem.path);
      const hint = problem.hint === undefined ? '' : ` (${problem.hint})`;
      return { position: parsed.locate(problem.path), message: `${where}: ${problem.message}${hint}` };
    });
    report(file, problems, io);
    return { ok: false, code: exit.problems };
  }
  return { ok: true, config: result.config, value: parsed.value };
}

function report(file: string, problems: readonly { readonly position: Position; readonly message: string }[], io: Io): void {
  const lines = [...problems]
    .sort((a, b) => a.position.line - b.position.line || a.position.column - b.position.column)
    .map(({ position, message }) => `  ${file}:${position.line}:${position.column}  ${message}\n`);
  io.stderr(`✗ ${file} has ${count(problems.length, 'problem')}:\n${lines.join('')}`);
}

function summary(config: Config): string {
  const steps = config.routes.reduce((total, route) => total + Object.keys(route.steps).length, 0);
  return [
    count(config.routes.length, 'route'),
    count(steps, 'step'),
    count(Object.keys(config.upstreams).length, 'upstream'),
  ].join(', ');
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}
