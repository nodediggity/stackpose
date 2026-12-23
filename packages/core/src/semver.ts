/** An app version as three numbers: major, minor and patch. */
export type Version = readonly [number, number, number];

/** Versions from `from`, up to but not including `to`; `to` is null when there's no upper end. */
type Interval = { readonly from: Version; readonly to: Version | null };

/** The versions a range matches: a union of intervals. */
export type Range = readonly Interval[];

export type RangeRead = { readonly ok: true; readonly range: Range } | { readonly ok: false; readonly message: string; readonly hint: string };

const number = '0|[1-9][0-9]{0,8}|0[0-9]{1,8}';
const appVersion = new RegExp(`^(${number})(?:\\.(${number}))?(?:\\.(${number}))?(?:[-+][0-9A-Za-z.+-]+)?$`);

/**
 * Reads the version an app sends: 1 to 3 numbers, with zeros filled in. A `-pre` or `+build` suffix is ignored, so a
 * beta routes as the version it will ship as.
 */
export function parseAppVersion(text: string): Version | undefined {
  const match = appVersion.exec(text.trim());
  if (match === null) return undefined;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

const invalid: RangeRead = {
  ok: false,
  message: 'is not a valid range',
  hint: 'use comparators such as ">=4.2.0 <5", x-ranges such as "4.x", ^ or ~, joined by spaces or ||',
};

const all: Interval = { from: [0, 0, 0], to: null };
const none: Interval = { from: [0, 0, 0], to: [0, 0, 0] };

/** Reads a range in npm's syntax, without hyphen ranges. */
export function parseRange(text: string): RangeRead {
  if (text.trim() === '') return { ok: false, message: "can't be empty", hint: 'use "*" for every version' };
  if (/\s-\s/.test(text)) return { ok: false, message: "can't be a hyphen range", hint: 'write ">=1.2.3 <=2.0.0" instead' };
  const range: Interval[] = [];
  for (const set of text.split('||')) {
    const comparators = set.trim().replace(/(>=|<=|>|<|=|~|\^)\s+/g, '$1');
    if (comparators === '') return invalid;
    let interval = all;
    for (const token of comparators.split(/\s+/)) {
      const read = comparator(token);
      if (read === undefined) return invalid;
      interval = intersect(interval, read);
    }
    range.push(interval);
  }
  return { ok: true, range };
}

type Partial = { readonly major?: number; readonly minor?: number; readonly patch?: number };

const part = `(${number}|[xX*])`;
const partialVersion = new RegExp(`^${part}(?:\\.${part})?(?:\\.${part})?$`);

function partial(text: string): Partial | undefined {
  const match = partialVersion.exec(text);
  if (match === null) return undefined;
  const parts = [match[1], match[2], match[3]].map((each) => (each === undefined || /^[xX*]$/.test(each) ? undefined : Number(each)));
  // Once one part is a wildcard, the rest must be too: 4.x.1 means nothing.
  const first = parts.indexOf(undefined);
  if (first !== -1 && parts.slice(first).some((each) => each !== undefined)) return undefined;
  const [major, minor, patch] = parts;
  return { ...(major === undefined ? {} : { major }), ...(minor === undefined ? {} : { minor }), ...(patch === undefined ? {} : { patch }) };
}

const low = (p: Partial): Version => [p.major ?? 0, p.minor ?? 0, p.patch ?? 0];

/** The first version past every version `p` stands for, or null when it stands for all of them. */
function past(p: Partial): Version | null {
  if (p.major === undefined) return null;
  if (p.minor === undefined) return [p.major + 1, 0, 0];
  if (p.patch === undefined) return [p.major, p.minor + 1, 0];
  return [p.major, p.minor, p.patch + 1];
}

function comparator(token: string): Interval | undefined {
  const match = /^(>=|<=|>|<|=|~|\^)?(.*)$/.exec(token);
  const p = partial(match?.[2] ?? '');
  if (p === undefined) return undefined;
  const wild = p.major === undefined;
  switch (match?.[1]) {
    case '>=':
      return { from: low(p), to: null };
    case '>': {
      const from = past(p);
      return from === null ? none : { from, to: null };
    }
    case '<':
      return wild ? none : { from: [0, 0, 0], to: low(p) };
    case '<=':
      return { from: [0, 0, 0], to: past(p) };
    case '~':
      if (p.major === undefined) return all;
      return { from: low(p), to: p.minor === undefined ? [p.major + 1, 0, 0] : [p.major, p.minor + 1, 0] };
    case '^':
      return { from: low(p), to: caretTo(p) };
    default:
      return { from: low(p), to: past(p) };
  }
}

/** Where ^ stops: before the next change to the first number that isn't zero, as npm reads it. */
function caretTo(p: Partial): Version | null {
  if (p.major === undefined) return null;
  if (p.major > 0 || p.minor === undefined) return [p.major + 1, 0, 0];
  if (p.minor > 0 || p.patch === undefined) return [0, p.minor + 1, 0];
  return [0, 0, p.patch + 1];
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

const later = (a: Version, b: Version) => (compare(a, b) >= 0 ? a : b);

function intersect(a: Interval, b: Interval): Interval {
  const to = a.to === null ? b.to : b.to === null ? a.to : compare(a.to, b.to) <= 0 ? a.to : b.to;
  return { from: later(a.from, b.from), to };
}

const isEmpty = (interval: Interval) => interval.to !== null && compare(interval.from, interval.to) >= 0;

/** Whether the version is one the range matches. */
export function inRange(range: Range, version: Version): boolean {
  return range.some((interval) => compare(version, interval.from) >= 0 && (interval.to === null || compare(version, interval.to) < 0));
}

/** Whether no version matches the range. */
export function isEmptyRange(range: Range): boolean {
  return range.every(isEmpty);
}

/** Whether every version the range matches is matched by one of the earlier ranges. */
export function coveredBy(range: Range, earlier: readonly Range[]): boolean {
  const merged: Interval[] = [];
  for (const interval of earlier.flat().filter((each) => !isEmpty(each)).sort((a, b) => compare(a.from, b.from))) {
    const last = merged.at(-1);
    if (last !== undefined && (last.to === null || compare(interval.from, last.to) <= 0)) {
      merged[merged.length - 1] = { from: last.from, to: last.to === null || interval.to === null ? null : later(last.to, interval.to) };
    } else {
      merged.push(interval);
    }
  }
  return range.every((interval) => isEmpty(interval) || merged.some((each) => compare(each.from, interval.from) <= 0 && (each.to === null || (interval.to !== null && compare(interval.to, each.to) <= 0))));
}
