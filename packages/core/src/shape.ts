import { readPath, resolve, type Rendered, type Values } from './render.ts';
import type { Json } from './schema.ts';
import { readReference } from './template.ts';

/** The current item inside a `$map`'s `to`, if there is one. */
type Item = { readonly value: unknown } | undefined;

/**
 * Builds a route's response from its `respond` value. A missing value is left out of a map and is null in a list,
 * and `$$` at the start of a string or key writes a literal `$`.
 */
export function shape(respond: Json, values: Values): Rendered<unknown> {
  const value = shapeNode(respond, values, undefined);
  return value === undefined ? { ok: false, error: 'respond has no value' } : { ok: true, value };
}

function shapeNode(node: Json, values: Values, item: Item): unknown {
  if (typeof node === 'string') return read(node, values, item);
  if (Array.isArray(node)) return node.map((entry) => shapeNode(entry, values, item) ?? null);
  if (typeof node === 'object' && node !== null) {
    const map = node as { readonly [key: string]: Json };
    if (Object.hasOwn(map, '$map')) {
      const source = shapeNode(map.$map ?? null, values, item);
      if (!Array.isArray(source)) return undefined;
      return source.map((each) => shapeNode(map.to ?? null, values, { value: each }) ?? null);
    }
    for (const [name, apply] of Object.entries(functions)) {
      if (Object.hasOwn(map, name)) return apply(shapeNode(map[name] ?? null, values, item), map);
    }
    const entries = Object.entries(map).map(([key, entry]) => [key.startsWith('$$') ? key.slice(1) : key, shapeNode(entry, values, item)] as const);
    return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  }
  return node;
}

type FunctionMap = { readonly [key: string]: Json };

/**
 * The shaping functions. Each gets its value already shaped, and the map it was written in for its other keys, and
 * returns undefined for input it can't handle.
 */
const functions: { readonly [name: string]: (input: unknown, map: FunctionMap) => unknown } = {
  $first: (input) => (Array.isArray(input) ? (input[0] ?? undefined) : undefined),
  $count: (input) => (Array.isArray(input) ? input.length : undefined),
  $number: (input) => {
    if (typeof input === 'number') return input;
    if (typeof input !== 'string' || !/^-?\d+(\.\d+)?$/.test(input.trim())) return undefined;
    const number = Number(input);
    return Number.isFinite(number) ? number : undefined;
  },
  $date: (input) => {
    const time = typeof input === 'number' ? (Number.isInteger(input) ? input : NaN) : typeof input === 'string' ? isoTime(input) : NaN;
    const date = new Date(time);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  },
  $filter: (input, map) => {
    if (!Array.isArray(input)) return undefined;
    const where = Object.entries((map.where ?? {}) as FunctionMap).map(([key, wanted]) => [readReference(key), wanted] as const);
    return input.filter((each) => where.every(([reference, wanted]) => reference !== undefined && readPath(each, [reference.root, ...reference.path]) === wanted));
  },
};

const isoDateTime =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.(?<fraction>\d+))?)?(?:Z|(?<sign>[+-])(?<offsetHour>\d{2}):(?<offsetMinute>\d{2}))$/;

/**
 * Reads an ISO 8601 date-time that has an offset or `Z`, as milliseconds since 1970, or NaN. Each field is checked,
 * so a date such as February 30 is refused rather than rolled into March, and fractions beyond milliseconds are cut.
 */
function isoTime(text: string): number {
  const parts = isoDateTime.exec(text)?.groups;
  if (!parts) return NaN;
  const field = (name: string): number => Number(parts[name] ?? 0);
  const [year, month, day, hour, minute, second] = ['year', 'month', 'day', 'hour', 'minute', 'second'].map(field) as [number, number, number, number, number, number];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) return NaN;
  if (field('offsetHour') > 23 || field('offsetMinute') > 59) return NaN;
  const offset = (parts.sign === '-' ? -1 : 1) * (field('offsetHour') * 60 + field('offsetMinute'));
  const milliseconds = Number((parts.fraction ?? '').slice(0, 3).padEnd(3, '0'));
  return Date.UTC(year, month - 1, day, hour, minute - offset, second, milliseconds);
}

function read(text: string, values: Values, item: Item): unknown {
  if (!text.startsWith('$')) return text;
  if (text.startsWith('$$')) return text.slice(1);
  if (text === '$') return item?.value ?? undefined;
  if (text.startsWith('$.')) {
    const reference = readReference(text.slice(2));
    return (reference && readPath(item?.value, [reference.root, ...reference.path])) ?? undefined;
  }
  const reference = readReference(text.slice(1));
  return (reference && resolve(reference, values)) ?? undefined;
}
