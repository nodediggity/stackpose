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
    const name = functionIn(map);
    if (name !== undefined) return functions[name](shapeNode(map[name] ?? null, values, item), map);
    const entries = Object.entries(map).map(([key, entry]) => [key.startsWith('$$') ? key.slice(1) : key, shapeNode(entry, values, item)] as const);
    return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  }
  return node;
}

type FunctionMap = { readonly [key: string]: Json };

/**
 * The longest text `$number`, `$minor` and `$date` read: 100 characters, far more than any amount or date-time. Their
 * text comes from upstreams, so a longer value is refused before any pattern runs over it.
 */
export const maxShapingText = 100;

/** Text short enough for a shaping function to read, or undefined. */
function shortText(input: unknown): string | undefined {
  return typeof input === 'string' && input.length <= maxShapingText ? input : undefined;
}

/**
 * The shaping functions. Each gets its value already shaped, and the map it was written in for its other keys, and
 * returns undefined for input it can't handle.
 */
const functions = {
  $first: (input: unknown) => (Array.isArray(input) ? (input[0] ?? undefined) : undefined),
  $count: (input: unknown) => (Array.isArray(input) ? input.length : undefined),
  $number: (input: unknown) => {
    if (typeof input === 'number') return input;
    const text = shortText(input);
    if (text === undefined || !/^-?\d+(\.\d+)?$/.test(text.trim())) return undefined;
    const number = Number(text);
    return Number.isFinite(number) ? number : undefined;
  },
  $minor: (input: unknown, map: FunctionMap) => {
    const places = Object.hasOwn(map, 'places') ? map.places : 2;
    if (typeof places !== 'number' || !Number.isInteger(places) || places < 0 || places > 4) return undefined;
    const text = typeof input === 'number' ? String(input) : shortText(input)?.trim();
    const money = text === undefined ? undefined : moneyParts(text);
    if (!money || money.fraction.length > places) return undefined;
    const minor = Number(`${money.whole}${money.fraction.padEnd(places, '0')}`);
    return Number.isSafeInteger(minor) ? money.sign * minor : undefined;
  },
  $date: (input: unknown) => {
    const text = shortText(input);
    const time = typeof input === 'number' ? (Number.isInteger(input) ? input : NaN) : text !== undefined ? isoTime(text) : NaN;
    const date = new Date(time);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  },
  $filter: (input: unknown, map: FunctionMap) => {
    if (!Array.isArray(input)) return undefined;
    const where = Object.entries((map.where ?? {}) as FunctionMap).map(([key, wanted]) => [readReference(key), wanted] as const);
    return input.filter((each) => where.every(([reference, wanted]) => reference !== undefined && readPath(each, [reference.root, ...reference.path]) === wanted));
  },
};

export type ShapingFunction = keyof typeof functions;

/** The shaping functions, in the order a map's keys are tried, and the other keys each one takes. */
export const shapingFunctions: { readonly [name in ShapingFunction]: readonly string[] } = {
  $first: [],
  $count: [],
  $filter: ['where'],
  $number: [],
  $minor: ['places'],
  $date: [],
};

/** The function a map in `respond` calls, if it has one of their keys. */
export function functionIn(map: FunctionMap): ShapingFunction | undefined {
  return (Object.keys(shapingFunctions) as ShapingFunction[]).find((name) => Object.hasOwn(map, name));
}

const currency = String.raw`(?:\p{Sc}|[A-Z]{3})`;
const moneyText = new RegExp(
  String.raw`^(?<before>-)?(?:(?<prefix>${currency}) ?)?(?<after>-)?(?<whole>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?<fraction>\d+))?(?: ?(?<suffix>${currency}))?$`,
  'u',
);

/**
 * Splits money text such as `-$1,234.50` or `12.34 EUR` into its sign and digits, with at most one currency sign or
 * code and `,` only between groups of three. The digits are kept as text, so nothing goes through floating point.
 */
function moneyParts(text: string): { sign: 1 | -1; whole: string; fraction: string } | undefined {
  const parts = moneyText.exec(text)?.groups;
  if (!parts || (parts.prefix && parts.suffix) || (parts.before && parts.after)) return undefined;
  return { sign: parts.before || parts.after ? -1 : 1, whole: (parts.whole ?? '').replaceAll(',', ''), fraction: parts.fraction ?? '' };
}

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
  const daysInMonth = new Date(utc(year, month, 0, 0, 0, 0, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) return NaN;
  if (field('offsetHour') > 23 || field('offsetMinute') > 59) return NaN;
  const offset = (parts.sign === '-' ? -1 : 1) * (field('offsetHour') * 60 + field('offsetMinute'));
  const milliseconds = Number((parts.fraction ?? '').slice(0, 3).padEnd(3, '0'));
  return utc(year, month - 1, day, hour, minute - offset, second, milliseconds);
}

const fourHundredYears = 146_097 * 86_400_000;

/**
 * Milliseconds since 1970 for a UTC date in any year. `Date.UTC` reads years 0 to 99 as 1900 to 1999, so the date is
 * worked out 2,000 years later and moved back: the calendar repeats every 400 years, leap days included.
 */
function utc(year: number, ...rest: [number, number, number, number, number, number]): number {
  return Date.UTC(year + 2000, ...rest) - 5 * fourHundredYears;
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
