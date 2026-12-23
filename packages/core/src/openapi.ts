import type { RouteSteps } from './config.ts';
import type { Path, Problem } from './problems.ts';
import { isMap, type Json, type JsonSchema } from './schema.ts';
import { functionIn } from './shape.ts';
import { readReference } from './template.ts';

/** A schema, and whether the value is always there: a key whose value is missing is left out of the answer. */
type Inferred = { readonly schema: JsonSchema; readonly always: boolean };

const anything: Inferred = { schema: {}, always: false };

/**
 * The schema of what a route's `respond` sends, worked out from `respond`, with its `example` filling in the types
 * `respond` can't know.
 */
export function responseSchema(route: RouteSteps): JsonSchema {
  const inferred = infer(route.respond, route).schema;
  return route.example === undefined ? inferred : fill(inferred, route.example);
}

/** Reports where a route's `example` differs from what `respond` is sure to send. */
export function checkExample(route: RouteSteps, at: Path, problems: Problem[]): void {
  if (route.example !== undefined) check(infer(route.respond, route).schema, route.example, at, problems);
}

function check(schema: JsonSchema, value: Json, at: Path, problems: Problem[]): void {
  const nullable = nullableOf(schema);
  if (nullable !== undefined) {
    if (value !== null) check(nullable, value, at, problems);
    return;
  }
  if (Object.hasOwn(schema, 'const') || schema.type === 'null') {
    const wanted = (schema.const ?? null) as Json;
    if (value !== wanted) problems.push({ path: at, message: `must be ${JSON.stringify(wanted)}, as respond always sends it` });
    return;
  }
  if (schema.type === 'object') {
    if (!isMap(value)) return void problems.push({ path: at, message: 'must be an object, as respond sends one' });
    const properties = schema.properties as { readonly [key: string]: JsonSchema };
    for (const key of (schema.required ?? []) as readonly string[]) {
      if (!Object.hasOwn(value, key)) problems.push({ path: at, message: `leaves out "${key}", which respond always sends` });
    }
    for (const [key, entry] of Object.entries(value as { readonly [key: string]: Json })) {
      const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
      if (property === undefined) {
        problems.push({ path: [...at, key], message: "isn't sent by respond", hint: `respond sends ${Object.keys(properties).join(', ')}` });
      } else {
        check(property, entry, [...at, key], problems);
      }
    }
    return;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return void problems.push({ path: at, message: 'must be a list, as respond sends one' });
    const places = schema.prefixItems as readonly JsonSchema[] | undefined;
    if (places !== undefined && places.length !== value.length) {
      return void problems.push({ path: at, message: `must have ${places.length} items, as respond sends ${places.length}` });
    }
    value.forEach((entry, index) => check(places?.[index] ?? (schema.items as JsonSchema), entry, [...at, index], problems));
    return;
  }
  if (schema.type === 'string' && typeof value !== 'string') problems.push({ path: at, message: 'must be text, as respond sends text' });
  if (schema.type === 'number' && typeof value !== 'number') problems.push({ path: at, message: 'must be a number, as respond sends one' });
  if (schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      problems.push({ path: at, message: 'must be a whole number, as respond sends one' });
    } else if (typeof schema.minimum === 'number' && value < schema.minimum) {
      problems.push({ path: at, message: `can't be below ${schema.minimum}, as respond never sends less` });
    }
  }
}

/** Gives each place the schema leaves open the type of the example's value there. */
function fill(schema: JsonSchema, value: Json | undefined): JsonSchema {
  if (value === undefined) return schema;
  if (Object.keys(schema).length === 0) return fromExample(value);
  const nullable = nullableOf(schema);
  if (nullable !== undefined) return value === null ? schema : { anyOf: [fill(nullable, value), { type: 'null' }] };
  if (schema.type === 'object' && isMap(value)) {
    const properties = schema.properties as { readonly [key: string]: JsonSchema };
    const filled = Object.fromEntries(Object.entries(properties).map(([key, property]) => [key, fill(property, (value as { readonly [key: string]: Json })[key])]));
    return { ...schema, properties: filled };
  }
  if (schema.type === 'array' && Array.isArray(value)) {
    const places = schema.prefixItems as readonly JsonSchema[] | undefined;
    if (places !== undefined) return { ...schema, prefixItems: places.map((place, index) => fill(place, value[index])) };
    return { ...schema, items: fill(schema.items as JsonSchema, value.find((entry) => entry !== null)) };
  }
  return schema;
}

/** The schema of an example's value. No key is required: the example shows one answer, not every answer. */
function fromExample(value: Json): JsonSchema {
  if (value === null) return { type: 'null' };
  if (typeof value === 'number') return { type: Number.isInteger(value) ? 'integer' : 'number' };
  if (typeof value !== 'object') return { type: typeof value };
  if (Array.isArray(value)) {
    const first = value.find((entry) => entry !== null);
    return { type: 'array', items: first === undefined ? {} : fromExample(first) };
  }
  return { type: 'object', properties: Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fromExample(entry)])) };
}

function nullableOf(schema: JsonSchema): JsonSchema | undefined {
  const options = schema.anyOf as readonly JsonSchema[] | undefined;
  return options?.length === 2 && options[1]?.type === 'null' ? options[0] : undefined;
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
  return nullableOf(schema) ?? schema;
}
