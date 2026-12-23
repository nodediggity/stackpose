import { closest, parseAppVersion } from '@stackpose/core';

export type Command =
  | { readonly kind: 'help' }
  | { readonly kind: 'version' }
  | { readonly kind: 'init'; readonly dir: string }
  | { readonly kind: 'dev'; readonly file: string; readonly wrangler: readonly string[] }
  | { readonly kind: 'validate'; readonly file: string }
  | { readonly kind: 'build'; readonly file: string; readonly out?: string; readonly openapi?: string; readonly appVersion?: string }
  | { readonly kind: 'wrong'; readonly message: string };

const commands = ['init', 'validate', 'build', 'dev', 'help'] as const;
const flags: { readonly [command: string]: readonly string[] } = { init: [], validate: [], build: ['--out', '--openapi', '--app-version'], dev: [] };
/** What each flag's value is, for its error. */
const values: { readonly [flag: string]: string } = { '--out': 'a path', '--openapi': 'a path', '--app-version': 'a version' };
const defaultFile = 'stackpose.yaml';

/** Reads the command line, refusing anything it doesn't know. */
export function parseArguments(args: readonly string[]): Command {
  // What follows `--` belongs to Wrangler, help included.
  const ours = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  if (ours.some((arg) => arg === '-h' || arg === '--help')) return { kind: 'help' };
  const [first, ...rest] = args;
  if (first === undefined || first === 'help') return rest.length === 0 ? { kind: 'help' } : unexpected(rest[0]!);
  if (first === '--version' || first === '-v') return rest.length === 0 ? { kind: 'version' } : unexpected(rest[0]!);
  if (first.startsWith('-')) return unknownFlag(first, []);
  if (first !== 'init' && first !== 'validate' && first !== 'build' && first !== 'dev') {
    return wrong(`unknown command "${first}"`, closest(first, commands));
  }

  const known = flags[first]!;
  const files: string[] = [];
  const given: { [flag: string]: string } = {};
  let wrangler: readonly string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--' && first === 'dev') {
      wrangler = rest.slice(i + 1);
      break;
    }
    if (!arg.startsWith('-')) {
      files.push(arg);
      continue;
    }
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    if (!known.includes(flag)) return unknownFlag(flag, known);
    const value = inline ?? (rest[i + 1]?.startsWith('-') ? undefined : rest[++i]);
    if (value === undefined || value === '') return wrong(`${flag} needs ${values[flag]}`);
    if (given[flag] !== undefined) return wrong(`${flag} is given twice`);
    given[flag] = value;
  }
  if (files.length > 1) return unexpected(files[1]!);
  if (first === 'init') return { kind: 'init', dir: files[0] ?? '.' };
  const file = files[0] ?? defaultFile;
  if (first === 'validate') return { kind: 'validate', file };
  if (first === 'dev') return { kind: 'dev', file, wrangler };
  const { '--out': out, '--openapi': openapi, '--app-version': appVersion } = given;
  if (appVersion !== undefined && openapi === undefined) return wrong('--app-version needs --openapi');
  if (appVersion !== undefined && parseAppVersion(appVersion) === undefined) return wrong(`--app-version "${appVersion}" isn't an app version, such as 4.2.0`);
  return { kind: 'build', file, ...(out === undefined ? {} : { out }), ...(openapi === undefined ? {} : { openapi }), ...(appVersion === undefined ? {} : { appVersion }) };
}

function unknownFlag(flag: string, known: readonly string[]): Command {
  return wrong(`unknown flag "${flag}"`, closest(flag, known));
}

function unexpected(arg: string): Command {
  return wrong(`unexpected argument "${arg}"`);
}

function wrong(message: string, suggestion?: string): Command {
  return { kind: 'wrong', message: suggestion === undefined ? message : `${message} (did you mean "${suggestion}"?)` };
}
