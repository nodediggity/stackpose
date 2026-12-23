import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { formatPath, openApi, stepSets, validateConfig, type Config } from '@stackpose/core';
import { exit, type Io } from './io.ts';
import { parseYaml, type Position } from './yaml.ts';

/** Checks a config, printing its summary or its problems. */
export async function validateFile(file: string, io: Io): Promise<number> {
  const checked = await check(file, io);
  if (!checked.ok) return checked.code;
  io.stdout(`✓ ${file} is valid (${summary(checked.config)})\n`);
  return exit.ok;
}

/** What to build: the config, where its JSON goes, and where the OpenAPI document goes, for which app version. */
export type BuildRequest = { readonly file: string; readonly out?: string; readonly openapi?: string; readonly appVersion?: string };

/** Checks a config and, when it has no problems, writes it as JSON, and the OpenAPI document when asked. */
export async function buildFile(request: BuildRequest, io: Io): Promise<number> {
  const { file, out } = request;
  const target = out === undefined ? resolve(io.cwd, dirname(file), '.stackpose', 'config.json') : resolve(io.cwd, out);
  if (target === resolve(io.cwd, file)) {
    io.stderr(`✗ --out would overwrite ${file}, the config it's built from\n`);
    return exit.failed;
  }
  const document = request.openapi === undefined ? undefined : resolve(io.cwd, request.openapi);
  if (document === resolve(io.cwd, file)) {
    io.stderr(`✗ --openapi would overwrite ${file}, the config it's built from\n`);
    return exit.failed;
  }
  if (document === target) {
    io.stderr(`✗ --openapi would overwrite ${relative(io.cwd, target)}, the build\n`);
    return exit.failed;
  }
  const checked = await check(file, io);
  if (!checked.ok) return checked.code;
  if (!(await writeWhole(target, checked.value, io))) return exit.failed;
  io.stdout(`✓ built ${file} -> ${relative(io.cwd, target)} (${summary(checked.config)})\n`);
  if (document === undefined) return exit.ok;

  const made = openApi(checked.config, request.appVersion === undefined ? {} : { appVersion: request.appVersion });
  if (!made.ok) {
    io.stderr(`✗ ${made.message}\n`);
    return exit.failed;
  }
  if (!(await writeWhole(document, made.document, io))) return exit.failed;
  const paths = Object.values(made.document.paths as { readonly [path: string]: object });
  const operations = paths.reduce((total, methods) => total + Object.keys(methods).length, 0);
  const forVersion = request.appVersion === undefined ? '' : ` for app version ${request.appVersion}`;
  io.stdout(`✓ wrote the OpenAPI document${forVersion} -> ${relative(io.cwd, document)} (${count(operations, 'operation')})\n`);
  return exit.ok;
}

/**
 * Writes a value as JSON to `target`, making its folders. The JSON goes to a temporary file first, so a failed write
 * never leaves half a file. The config is written as written, for the Worker to bundle.
 */
async function writeWhole(target: string, value: unknown, io: Io): Promise<boolean> {
  const temporary = join(dirname(target), `.stackpose-${randomUUID()}.tmp`);
  try {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
    await rename(temporary, target);
    return true;
  } catch (error) {
    // Cleaning up can fail for the same reason the write did, as when the folder is a file.
    await rm(temporary, { force: true }).catch(() => undefined);
    io.stderr(`✗ can't write ${relative(io.cwd, target)} (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})\n`);
    return false;
  }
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
  const steps = config.routes.reduce((total, route) => total + stepSets(route).reduce((sum, set) => sum + Object.keys(set.steps.steps).length, 0), 0);
  return [
    count(config.routes.length, 'route'),
    count(steps, 'step'),
    count(Object.keys(config.upstreams).length, 'upstream'),
  ].join(', ');
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}
