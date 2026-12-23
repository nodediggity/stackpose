import type { RouteSteps } from './config.ts';
import type { Json, JsonSchema } from './schema.ts';
import { functionIn } from './shape.ts';
import { readReference } from './template.ts';

/** A schema, and whether the value is always there: a key whose value is missing is left out of the answer. */
type Inferred = { readonly schema: JsonSchema; readonly always: boolean };

const anything: Inferred = { schema: {}, always: false };

/** The schema of what a route's `respond` sends, worked out from `respond` alone. */
export function responseSchema(route: RouteSteps): JsonSchema {
  return infer(route.respond, route).schema;
}

function infer(node: Json, route: RouteSteps): Inferred {
  if (typeof node === 'string') return reference(node, route);
  if (Array.isArray(node)) {
    const places = node.map((entry) => orNull(infer(entry, route)));
    return { schema: { type: 'array', prefixItems: places, minItems: places.length, maxItems: places.length }, always: true };
  }
  if (typeof node === 'object' && node !== null) return map(node as { readonly [key: string]: Json }, route);
  return { schema: literal(node), always: true };
}

function map(node: { readonly [key: string]: Json }, route: RouteSteps): Inferred {
  if (Object.hasOwn(node, '$map')) {
    return { schema: { type: 'array', items: orNull(infer(node.to ?? null, route)) }, always: false };
  }
  const name = functionIn(node);
  if (name !== undefined) {
    const input = infer(node[name] ?? null, route).schema;
    const items = input.type === 'array' && input.items !== undefined ? (input.items as JsonSchema) : {};
    const schemas: { readonly [name: string]: JsonSchema } = {
      $first: withoutNull(items),
      $count: { type: 'integer', minimum: 0 },
      $filter: { type: 'array', items },
      $number: { type: 'number' },
      $minor: { type: 'integer' },
      $date: { type: 'string', format: 'date-time' },
    };
    return { schema: schemas[name]!, always: false };
  }
  const properties: { [key: string]: JsonSchema } = {};
  const required: string[] = [];
  for (const [written, entry] of Object.entries(node)) {
    const key = written.startsWith('$$') ? written.slice(1) : written;
    const inferred = infer(entry, route);
    properties[key] = inferred.schema;
    if (inferred.always) required.push(key);
  }
  required.sort();
  return { schema: required.length > 0 ? { type: 'object', properties, required } : { type: 'object', properties }, always: true };
}

function reference(text: string, route: RouteSteps): Inferred {
  if (!text.startsWith('$')) return { schema: literal(text), always: true };
  if (text.startsWith('$$')) return { schema: literal(text.slice(1)), always: true };
  // `$` and `$.x` read a $map's item, whose shape isn't known; validation keeps them inside $map.
  if (text === '$' || text.startsWith('$.')) return anything;
  const read = readReference(text.slice(1));
  if (read === undefined) return anything;
  if (read.root === 'request') {
    const [place, name, ...rest] = read.path;
    if (name === undefined || rest.length > 0) return anything;
    if (place === 'params') return { schema: { type: 'string' }, always: true };
    if (place === 'query') return { schema: { type: 'string' }, always: false };
    return anything;
  }
  const step = route.steps[read.root];
  if (step?.parse === 'text' && read.path.length === 0) return { schema: { type: 'string' }, always: step.onError === 'fail' };
  return anything;
}

function literal(value: string | number | boolean | null): JsonSchema {
  if (value === null) return { type: 'null' };
  if (typeof value === 'number') return { type: Number.isInteger(value) ? 'integer' : 'number', const: value };
  return { type: typeof value, const: value };
}

/** A place in a list holds null where its value is missing. */
function orNull(inferred: Inferred): JsonSchema {
  if (inferred.always || Object.keys(inferred.schema).length === 0) return inferred.schema;
  return { anyOf: [inferred.schema, { type: 'null' }] };
}

function withoutNull(schema: JsonSchema): JsonSchema {
  const options = schema.anyOf as readonly JsonSchema[] | undefined;
  return options?.length === 2 && options[1]?.type === 'null' ? options[0]! : schema;
}
