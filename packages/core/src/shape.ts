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
    const entries = Object.entries(map).map(([key, entry]) => [key.startsWith('$$') ? key.slice(1) : key, shapeNode(entry, values, item)] as const);
    return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  }
  return node;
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
