import { resolve, type Rendered, type Values } from './render.ts';
import type { Json } from './schema.ts';
import { readReference } from './template.ts';

/**
 * Builds a route's response from its `respond` value. A missing value is left out of a map and is null in a list,
 * and `$$` at the start of a string or key writes a literal `$`.
 */
export function shape(respond: Json, values: Values): Rendered<unknown> {
  const value = shapeNode(respond, values);
  return value === undefined ? { ok: false, error: 'respond has no value' } : { ok: true, value };
}

function shapeNode(node: Json, values: Values): unknown {
  if (typeof node === 'string') {
    if (!node.startsWith('$')) return node;
    if (node.startsWith('$$')) return node.slice(1);
    const reference = readReference(node.slice(1));
    const value = reference && resolve(reference, values);
    return value ?? undefined;
  }
  if (Array.isArray(node)) return node.map((item) => shapeNode(item, values) ?? null);
  if (typeof node === 'object' && node !== null) {
    const entries = Object.entries(node).map(([key, item]) => [key.startsWith('$$') ? key.slice(1) : key, shapeNode(item, values)] as const);
    return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  }
  return node;
}
