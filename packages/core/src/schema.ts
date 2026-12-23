import type { Path, Problem } from './problems.ts';
import { closest } from './suggest.ts';

export type JsonSchema = { readonly [keyword: string]: unknown };

export type Schema<T> = {
  read(value: unknown, path: Path, problems: Problem[]): T | undefined;
  /** The same rules, as far as JSON Schema can say them, for editors. */
  readonly json: JsonSchema;
};

export type Infer<S> = S extends Schema<infer T> ? T : never;

/** True only when A and B are the same type, readonly and optional markers included. */
export type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export type Expect<T extends true> = T;

export type Optional<T> = Schema<T> & { readonly optional: true };

export type Defaulted<T> = Schema<T> & { readonly fallback: T };

type Fields = Record<string, Schema<unknown>>;

type LeftOut<S> = S extends Optional<unknown> ? (S extends Defaulted<unknown> ? false : true) : false;

type Flatten<T> = { [K in keyof T]: T[K] } & {};

type ObjectOf<F extends Fields> = Flatten<
  {
    readonly [K in keyof F as LeftOut<F[K]> extends true ? never : K]: Infer<F[K]>;
  } & {
    readonly [K in keyof F as LeftOut<F[K]> extends true ? K : never]?: Infer<F[K]>;
  }
>;

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ObjectOptions<T> = {
  /** Checks rules between fields, once every field has been read. */
  readonly check?: (value: T, path: Path, problems: Problem[]) => void;
  /** Hints for unknown keys that people are likely to write, given the value written. */
  readonly hints?: { readonly [key: string]: (value: unknown) => string };
};

export function object<F extends Fields>(fields: F, options: ObjectOptions<ObjectOf<F>> = {}): Schema<ObjectOf<F>> {
  const required = Object.entries(fields).filter(([, schema]) => !isOptional(schema)).map(([key]) => key);
  return {
    json: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(fields).map(([key, schema]) => [key, schema.json])),
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    },
    read(value, path, problems) {
      if (!isMap(value)) {
        problems.push({ path, message: 'must be a map' });
        return undefined;
      }
      const result: [string, unknown][] = [];
      let valid = true;
      const known = Object.keys(fields);
      for (const key of known) {
        const schema = fields[key];
        if (Object.hasOwn(value, key)) continue;
        if (schema !== undefined && 'fallback' in schema) result.push([key, schema.fallback]);
        else if (!isOptional(schema)) {
          problems.push({ path: [...path, key], message: 'is required' });
          valid = false;
        }
      }
      for (const [key, entry] of Object.entries(value)) {
        const schema = Object.hasOwn(fields, key) ? fields[key] : undefined;
        if (schema === undefined) {
          const hint = Object.hasOwn(options.hints ?? {}, key) ? options.hints?.[key]?.(entry) : undefined;
          problems.push({ path: [...path, key], message: 'is not a known key', hint: hint ?? unknownKeyHint(key, known, value) });
          valid = false;
          continue;
        }
        const read = schema.read(entry, [...path, key], problems);
        if (read === undefined) valid = false;
        else result.push([key, read]);
      }
      if (!valid) return undefined;
      const read = Object.freeze(Object.fromEntries(result)) as ObjectOf<F>;
      const before = problems.length;
      options.check?.(read, path, problems);
      return problems.length === before ? read : undefined;
    },
  };
}

export function optional<T>(schema: Schema<T>): Optional<T> {
  return { ...schema, optional: true };
}

/** A field that may be left out, and then has the given value. */
export function withDefault<T>(schema: Schema<T>, fallback: T): Defaulted<T> & Optional<T> {
  return { ...schema, json: { ...schema.json, default: fallback }, optional: true, fallback };
}

export function describe<S extends Schema<unknown>>(schema: S, description: string): S {
  return { ...schema, json: { description, ...schema.json } };
}

function isOptional(schema: Schema<unknown> | undefined): boolean {
  return schema !== undefined && 'optional' in schema;
}

function unknownKeyHint(key: string, known: readonly string[], present: Record<string, unknown>): string {
  const suggestion = closest(key, known.filter((candidate) => !Object.hasOwn(present, candidate)));
  return suggestion === undefined ? `expected one of ${known.join(', ')}` : `did you mean "${suggestion}"?`;
}

export function oneOf<const T extends string>(choices: readonly T[]): Schema<T> {
  const message = `must be one of ${choices.join(', ')}`;
  return {
    json: { enum: choices },
    read(value, path, problems) {
      if (choices.includes(value as T)) return value as T;
      const suggestion = typeof value === 'string' ? closest(value, choices) : undefined;
      problems.push(suggestion === undefined ? { path, message } : { path, message, hint: `did you mean "${suggestion}"?` });
      return undefined;
    },
  };
}

export function literal<const T extends string | number | boolean>(expected: T): Schema<T> {
  return {
    json: { const: expected },
    read(value, path, problems) {
      if (value === expected) return expected;
      problems.push({ path, message: `must be ${JSON.stringify(expected)}` });
      return undefined;
    },
  };
}

type RecordOptions = {
  /** Names what the map holds, when it needs at least one. */
  readonly atLeastOne?: string;
  /** The most entries the map may have, with what it holds in the plural and where the rule applies. */
  readonly atMost?: { readonly count: number; readonly nouns: string; readonly within: string };
  /** Returns a problem for a key that isn't allowed. */
  readonly checkKey?: (key: string) => Omit<Problem, 'path'> | undefined;
  /** The keys allowed, as JSON Schema, which `checkKey` checks. */
  readonly keysJson?: JsonSchema;
};

export function record<T>(item: Schema<T>, options: RecordOptions = {}): Schema<{ readonly [name: string]: T }> {
  return {
    json: {
      type: 'object',
      additionalProperties: item.json,
      ...(options.atLeastOne === undefined ? {} : { minProperties: 1 }),
      ...(options.atMost === undefined ? {} : { maxProperties: options.atMost.count }),
      ...(options.keysJson === undefined ? {} : { propertyNames: { type: 'string', ...options.keysJson } }),
    },
    read(value, path, problems) {
      if (!isMap(value)) {
        problems.push({ path, message: 'must be a map' });
        return undefined;
      }
      const entries = Object.entries(value);
      if (entries.length === 0 && options.atLeastOne !== undefined) {
        problems.push({ path, message: `needs at least one ${options.atLeastOne}` });
        return undefined;
      }
      const result: [string, T][] = [];
      let valid = true;
      const { atMost } = options;
      if (atMost !== undefined && entries.length > atMost.count) {
        problems.push({ path, message: `has ${entries.length} ${atMost.nouns}`, hint: `${atMost.within} can have at most ${atMost.count}` });
      }
      for (const [key, entry] of entries) {
        const keyProblem = options.checkKey?.(key);
        if (keyProblem !== undefined) {
          problems.push({ path: [...path, key], ...keyProblem });
          valid = false;
          continue;
        }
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
    json: { type: 'array', items: item.json, minItems: 1 },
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

/** With `suggestQuotes`, a number or boolean gets a hint to quote it, for values YAML reads as numbers, such as 2. */
export function string(options: { readonly suggestQuotes?: boolean } = {}): Schema<string> {
  return {
    json: { type: 'string' },
    read(value, path, problems) {
      if (typeof value === 'string') return value;
      const quotable = options.suggestQuotes === true && (typeof value === 'number' || typeof value === 'boolean');
      problems.push(quotable ? { path, message: 'must be a string', hint: `put it in quotes: "${String(value)}"` } : { path, message: 'must be a string' });
      return undefined;
    },
  };
}

/** Reads a string, then checks or changes it, returning a problem or the new value. `json` says what it can of the check. */
export function refine<T>(
  schema: Schema<string>,
  json: JsonSchema,
  refinement: (value: string) => { readonly value: T } | Omit<Problem, 'path'>,
): Schema<T> {
  return {
    json: { ...schema.json, ...json },
    read(value, path, problems) {
      const text = schema.read(value, path, problems);
      if (text === undefined) return undefined;
      const refined = refinement(text);
      if ('value' in refined) return refined.value;
      problems.push({ path, ...refined });
      return undefined;
    },
  };
}

const durationUnits = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const durationText = /^(\d+)(?:\.(\d+))?(ms|s|m|h|d)$/;

/** A positive whole number of milliseconds, written as a number of milliseconds or as text such as "1.5s". */
export function duration(): Schema<number> {
  return {
    json: {
      anyOf: [
        { type: 'integer', minimum: 1, description: 'Milliseconds.' },
        { type: 'string', pattern: durationText.source, description: 'Such as "800ms", "2s", "1.5s", "1m", "1h" or "1d".' },
      ],
    },
    read(value, path, problems) {
      const milliseconds = typeof value === 'number' ? value : typeof value === 'string' ? durationFromText(value) : undefined;
      if (milliseconds !== undefined && Number.isSafeInteger(milliseconds) && milliseconds >= 1) return milliseconds;
      problems.push({ path, message: 'must be a duration of at least 1ms', hint: 'try "800ms" or "2s"' });
      return undefined;
    },
  };
}

function durationFromText(text: string): number | undefined {
  const match = durationText.exec(text);
  if (match === null) return undefined;
  const [, whole = '', fraction = '', unit = 'ms'] = match;
  const factor = durationUnits[unit as keyof typeof durationUnits];
  const scale = 10 ** fraction.length;
  const fractionMilliseconds = Number(fraction || '0') * factor;
  if (fractionMilliseconds % scale !== 0) return undefined;
  return Number(whole) * factor + fractionMilliseconds / scale;
}

export function integer(minimum: number, maximum: number): Schema<number> {
  return {
    json: { type: 'integer', minimum, maximum },
    read(value, path, problems) {
      if (Number.isInteger(value) && (value as number) >= minimum && (value as number) <= maximum) return value as number;
      problems.push({ path, message: `must be a whole number from ${minimum} to ${maximum}` });
      return undefined;
    },
  };
}

export function scalar(): Schema<string | number | boolean> {
  return {
    json: { type: ['string', 'number', 'boolean'] },
    read(value, path, problems) {
      if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
      problems.push({ path, message: 'must be a string, a number, true or false' });
      return undefined;
    },
  };
}

export function json(): Schema<Json> {
  return {
    json: {},
    read(value, path, problems) {
      const copy = frozenJson(value);
      if (copy === undefined) problems.push({ path, message: 'must be JSON: text, numbers, true, false, null, lists and maps' });
      return copy;
    },
  };
}

function frozenJson(value: unknown, inside: ReadonlySet<object> = new Set()): Json | undefined {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'object' || inside.has(value)) return undefined;
  const within = new Set(inside).add(value);
  if (Array.isArray(value)) {
    const items: Json[] = [];
    for (const item of value as unknown[]) {
      const copy = frozenJson(item, within);
      if (copy === undefined) return undefined;
      items.push(copy);
    }
    return Object.freeze(items);
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const entries: [string, Json][] = [];
  for (const [key, item] of Object.entries(value)) {
    const copy = frozenJson(item, within);
    if (copy === undefined) return undefined;
    entries.push([key, copy]);
  }
  return Object.freeze(Object.fromEntries(entries));
}
