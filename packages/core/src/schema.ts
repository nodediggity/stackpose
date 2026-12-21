import type { Path, Problem } from './problems.ts';
import { closest } from './suggest.ts';

export type Schema<T> = {
  read(value: unknown, path: Path, problems: Problem[]): T | undefined;
};

export type Infer<S> = S extends Schema<infer T> ? T : never;

type Fields = Record<string, Schema<unknown>>;

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function object<F extends Fields>(fields: F): Schema<{ readonly [K in keyof F]: Infer<F[K]> }> {
  return {
    read(value, path, problems) {
      if (!isMap(value)) {
        problems.push({ path, message: 'must be a map' });
        return undefined;
      }
      const result: [string, unknown][] = [];
      let valid = true;
      const known = Object.keys(fields);
      for (const key of known) {
        if (Object.hasOwn(value, key)) continue;
        problems.push({ path: [...path, key], message: 'is required' });
        valid = false;
      }
      for (const [key, entry] of Object.entries(value)) {
        const schema = Object.hasOwn(fields, key) ? fields[key] : undefined;
        if (schema === undefined) {
          problems.push({ path: [...path, key], message: 'is not a known key', hint: unknownKeyHint(key, known, value) });
          valid = false;
          continue;
        }
        const read = schema.read(entry, [...path, key], problems);
        if (read === undefined) valid = false;
        else result.push([key, read]);
      }
      return valid ? (Object.freeze(Object.fromEntries(result)) as { readonly [K in keyof F]: Infer<F[K]> }) : undefined;
    },
  };
}

function unknownKeyHint(key: string, known: readonly string[], present: Record<string, unknown>): string {
  const suggestion = closest(key, known.filter((candidate) => !Object.hasOwn(present, candidate)));
  return suggestion === undefined ? `expected one of ${known.join(', ')}` : `did you mean "${suggestion}"?`;
}

export function literal<const T extends string | number | boolean>(expected: T): Schema<T> {
  return {
    read(value, path, problems) {
      if (value === expected) return expected;
      problems.push({ path, message: `must be ${JSON.stringify(expected)}` });
      return undefined;
    },
  };
}

export function record<T>(item: Schema<T>, noun: string): Schema<{ readonly [name: string]: T }> {
  return {
    read(value, path, problems) {
      if (!isMap(value)) {
        problems.push({ path, message: 'must be a map' });
        return undefined;
      }
      const entries = Object.entries(value);
      if (entries.length === 0) {
        problems.push({ path, message: `needs at least one ${noun}` });
        return undefined;
      }
      const result: [string, T][] = [];
      let valid = true;
      for (const [key, entry] of entries) {
        const read = item.read(entry, [...path, key], problems);
        if (read === undefined) valid = false;
        else result.push([key, read]);
      }
      return valid ? Object.freeze(Object.fromEntries(result)) : undefined;
    },
  };
}

export function list<T>(item: Schema<T>, noun: string): Schema<readonly T[]> {
  return {
    read(value, path, problems) {
      if (!Array.isArray(value)) {
        problems.push({ path, message: 'must be a list' });
        return undefined;
      }
      if (value.length === 0) {
        problems.push({ path, message: `needs at least one ${noun}` });
        return undefined;
      }
      const result: T[] = [];
      let valid = true;
      value.forEach((entry: unknown, index) => {
        const read = item.read(entry, [...path, index], problems);
        if (read === undefined) valid = false;
        else result.push(read);
      });
      return valid ? Object.freeze(result) : undefined;
    },
  };
}

export function json(): Schema<Json> {
  return {
    read(value, path, problems) {
      const copy = frozenJson(value);
      if (copy === undefined) problems.push({ path, message: 'must be JSON: text, numbers, true, false, null, lists and maps' });
      return copy;
    },
  };
}

function frozenJson(value: unknown): Json | undefined {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const items: Json[] = [];
    for (const item of value as unknown[]) {
      const copy = frozenJson(item);
      if (copy === undefined) return undefined;
      items.push(copy);
    }
    return Object.freeze(items);
  }
  if (isMap(value) && Object.getPrototypeOf(value) === Object.prototype) {
    const entries: [string, Json][] = [];
    for (const [key, item] of Object.entries(value)) {
      const copy = frozenJson(item);
      if (copy === undefined) return undefined;
      entries.push([key, copy]);
    }
    return Object.freeze(Object.fromEntries(entries));
  }
  return undefined;
}
