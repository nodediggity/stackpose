import { closest } from '@stackpose/core';

export type Command =
  | { readonly kind: 'help' }
  | { readonly kind: 'version' }
  | { readonly kind: 'init'; readonly dir: string }
  | { readonly kind: 'dev'; readonly file: string; readonly wrangler: readonly string[] }
  | { readonly kind: 'validate'; readonly file: string }
  | { readonly kind: 'build'; readonly file: string; readonly out?: string }
  | { readonly kind: 'wrong'; readonly message: string };

const commands = ['init', 'validate', 'build', 'dev', 'help'] as const;
const flags: { readonly [command: string]: readonly string[] } = { init: [], validate: [], build: ['--out'], dev: [] };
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
  let out: string | undefined;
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
    if (value === undefined || value === '') return wrong('--out needs a path');
    if (out !== undefined) return wrong('--out is given twice');
    out = value;
  }
  if (files.length > 1) return unexpected(files[1]!);
  if (first === 'init') return { kind: 'init', dir: files[0] ?? '.' };
  const file = files[0] ?? defaultFile;
  if (first === 'validate') return { kind: 'validate', file };
  if (first === 'dev') return { kind: 'dev', file, wrangler };
  return out === undefined ? { kind: 'build', file } : { kind: 'build', file, out };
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
