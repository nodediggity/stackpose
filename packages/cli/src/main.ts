import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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
  const [, file = 'stackpose.yaml'] = args;
  const checked = await check(file, io);
  if (!checked.ok) return checked.code;
  io.stdout(`✓ ${file} is valid (${summary(checked.config)})\n`);
  return exit.ok;
}

type Checked = { readonly ok: true; readonly config: Config } | { readonly ok: false; readonly code: number };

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
  return { ok: true, config: result.config };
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
