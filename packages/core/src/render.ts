import type { Json } from './schema.ts';
import { parseTemplate, type Reference, type Template } from './template.ts';

/** What references read: `request` (with header names in lower case), `env`, and each finished step's result by name. */
export type Values = { readonly [root: string]: unknown };

export type Rendered<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/** Renders text for a query or header value. A whole-string reference with no value gives undefined. */
export function renderText(text: string, values: Values): Rendered<string | undefined> {
  const template = parsed(text);
  if (!template.ok) return template;
  const whole = wholeReference(template.value);
  if (whole) {
    const value = resolve(whole, values);
    return { ok: true, value: missing(value) ? undefined : asText(value) };
  }
  return joined(template.value, values);
}

/** Renders a body. A whole-string reference keeps its value's type; a missing one is left out of a map and is null in a list. */
export function renderJson(body: Json, values: Values): Rendered<unknown> {
  try {
    return { ok: true, value: renderNode(body, values) };
  } catch (error) {
    if (error instanceof RenderError) return { ok: false, error: error.message };
    throw error;
  }
}

/**
 * Renders a step's path. Every value is encoded so it stays within one segment, a missing value is an error,
 * and so is a value that makes a "." or ".." segment, which would move the call out of its place.
 */
export function renderPath(text: string, values: Values): Rendered<string> {
  const template = parsed(text);
  if (!template.ok) return template;
  let path = '';
  const filled: { readonly start: number; readonly end: number; readonly text: string }[] = [];
  for (const part of template.value) {
    if (typeof part === 'string') {
      path += part;
      continue;
    }
    const value = resolve(part, values);
    if (missing(value)) return { ok: false, error: `no value for \${${part.text}}` };
    const text = encode(asText(value));
    if (text === undefined) return { ok: false, error: `\${${part.text}} can't be put in a URL` };
    const start = path.length;
    path += text;
    filled.push({ start, end: path.length, text: part.text });
  }
  const queryAt = path.search(/[?#]/);
  let start = 0;
  for (const segment of (queryAt === -1 ? path : path.slice(0, queryAt)).split('/')) {
    const end = start + segment.length;
    if (/^(\.|%2e){1,2}$/i.test(segment)) {
      const culprit = filled.find((value) => value.start >= start && value.end <= end);
      const error = culprit ? `\${${culprit.text}} makes a "." or ".." segment in the path` : 'the path has a "." or ".." segment';
      return { ok: false, error };
    }
    start = end + 1;
  }
  return { ok: true, value: path };
}

/**
 * The first reference in a step's path whose value holds a `/` or `\`, as written in the path, or undefined. Those
 * are encoded into one segment when sent, but an upstream that decodes `%2F` or `%5C` before routing would read them
 * as separators again, so an upstream with `pathSlashes: refuse` fails the step instead.
 */
export function slashInPath(text: string, values: Values): string | undefined {
  const template = parsed(text);
  if (!template.ok) return undefined;
  for (const part of template.value) {
    if (typeof part === 'string') continue;
    const value = resolve(part, values);
    if (!missing(value) && /[/\\]/.test(asText(value))) return part.text;
  }
  return undefined;
}

/** encodeURIComponent throws on a lone surrogate, which JSON can carry. */
function encode(text: string): string | undefined {
  try {
    return encodeURIComponent(text);
  } catch {
    return undefined;
  }
}

class RenderError extends Error {}

function renderNode(node: Json, values: Values): unknown {
  if (typeof node === 'string') {
    const template = parsed(node);
    if (!template.ok) throw new RenderError(template.error);
    const whole = wholeReference(template.value);
    if (whole) {
      const value = resolve(whole, values);
      return missing(value) ? undefined : value;
    }
    const text = joined(template.value, values);
    if (!text.ok) throw new RenderError(text.error);
    return text.value;
  }
  if (Array.isArray(node)) return node.map((item) => renderNode(item, values) ?? null);
  if (typeof node === 'object' && node !== null) {
    const entries = Object.entries(node).map(([key, item]) => [key, renderNode(item, values)] as const);
    return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  }
  return node;
}

function parsed(text: string): Rendered<Template> {
  const result = parseTemplate(text);
  return result.ok ? { ok: true, value: result.template } : { ok: false, error: result.problems.map((problem) => problem.message).join('; ') };
}

function wholeReference(template: Template): Reference | undefined {
  const [only] = template;
  return template.length === 1 && typeof only === 'object' ? only : undefined;
}

function joined(template: Template, values: Values): Rendered<string> {
  let text = '';
  for (const part of template) {
    if (typeof part === 'string') {
      text += part;
      continue;
    }
    const value = resolve(part, values);
    if (missing(value)) return { ok: false, error: `no value for \${${part.text}}` };
    text += asText(value);
  }
  return { ok: true, value: text };
}

function missing(value: unknown): value is null | undefined {
  return value === undefined || value === null;
}

function asText(value: unknown): string {
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export function resolve(reference: Reference, values: Values): unknown {
  const path = reference.root === 'request' && reference.path[0] === 'headers' && typeof reference.path[1] === 'string'
    ? ['headers', reference.path[1].toLowerCase(), ...reference.path.slice(2)]
    : reference.path;
  return readPath(Object.hasOwn(values, reference.root) ? values[reference.root] : undefined, path);
}

/** A name written as a plain number, such as `0` or `12` but not `01` or `-1`. */
const plainNumber = /^(?:0|[1-9]\d*)$/;

/**
 * Follows a path through own map keys and list indexes; anything else gives undefined. `[n]` reads
 * only a list. A name that's a plain number, as in `tags.0`, reads a map's key or a list's item.
 */
export function readPath(start: unknown, path: readonly (string | number)[]): unknown {
  let value = start;
  for (const written of path) {
    const segment = Array.isArray(value) && typeof written === 'string' && plainNumber.test(written) ? Number(written) : written;
    if (typeof segment === 'number' ? !Array.isArray(value) : typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    if (!Object.hasOwn(value as object, segment)) return undefined;
    value = (value as Record<string | number, unknown>)[segment];
  }
  return value;
}
