import type { Config, Route, RouteSteps } from './config.ts';
import type { Path, Problem } from './problems.ts';
import { failureStatus } from './response.ts';
import { isMap, type Json, type JsonSchema } from './schema.ts';
import { inRange, parseAppVersion, parseRange, type Version } from './semver.ts';
import { functionIn } from './shape.ts';
import { parseTemplate, readReference, type Reference } from './template.ts';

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

/** What `openApi` writes: only the versions that answer `appVersion`, when it's given. */
export type OpenApiOptions = { readonly appVersion?: string };

export type OpenApiResult = { readonly ok: true; readonly document: JsonSchema } | { readonly ok: false; readonly message: string };

/** The OpenAPI 3.1 document for the routes a config serves. */
export function openApi(config: Config, options: OpenApiOptions = {}): OpenApiResult {
  let appVersion: Version | undefined;
  if (options.appVersion !== undefined) {
    appVersion = parseAppVersion(options.appVersion);
    if (appVersion === undefined) return { ok: false, message: `"${options.appVersion}" isn't an app version, such as 4.2.0` };
  }
  const schemes: { [name: string]: JsonSchema } = {};
  if (config.tokens !== undefined) {
    const header = (config.tokens.header ?? 'authorization').toLowerCase();
    schemes.bearerAuth = header === 'authorization' ? { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } : { type: 'apiKey', in: 'header', name: header, description: 'Bearer, followed by the token' };
  }
  const paths: { [path: string]: { [method: string]: JsonSchema } } = {};
  // Ids are given in the config's order, before any route is left out, so a route keeps its id for every app version.
  const used = new Set<string>();
  const ids = config.routes.map((route) => {
    const base = operationId(route);
    let id = base;
    for (let count = 2; used.has(id); count++) id = `${base}${count}`;
    used.add(id);
    return id;
  });
  for (const [index, route] of config.routes.entries()) {
    const operation = operationFor(config, route, ids[index]!, appVersion, schemes);
    if (operation === undefined) continue;
    const path = route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    paths[path] = { ...paths[path], [route.method.toLowerCase()]: operation };
  }
  const sortedPaths = Object.fromEntries(
    Object.keys(paths)
      .sort()
      .map((path) => [path, Object.fromEntries(Object.entries(paths[path]!).sort(([a], [b]) => (a < b ? -1 : 1)))]),
  );
  const errorContent = { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } };
  const components: { [part: string]: JsonSchema } = {
    schemas: { Error: errorSchema() },
    responses: {
      Error: { description: 'Something went wrong; the code says what.', content: errorContent },
      ...(config.tokens === undefined ? {} : { InvalidToken: { description: "The request's token is missing or isn't valid.", content: errorContent } }),
    },
  };
  if (Object.keys(schemes).length > 0) components.securitySchemes = Object.fromEntries(Object.entries(schemes).sort(([a], [b]) => (a < b ? -1 : 1)));
  const info = config.openapi;
  return {
    ok: true,
    document: {
      openapi: '3.1.0',
      info: { title: info?.title ?? 'stackpose', version: info?.version ?? '0.0.0' },
      ...(info?.servers ? { servers: info.servers.map((url) => ({ url })) } : {}),
      ...(config.tokens === undefined ? {} : { security: [{ bearerAuth: [] }] }),
      paths: sortedPaths,
      components,
    },
  };
}

function operationFor(config: Config, route: Route, id: string, appVersion: Version | undefined, schemes: { [name: string]: JsonSchema }): JsonSchema | undefined {
  let sets: readonly (RouteSteps & { readonly range?: string })[] = route.versions ?? [route];
  if (route.versions !== undefined && appVersion !== undefined) {
    const answering = route.versions.find((version) => {
      const parsed = parseRange(version.range);
      return parsed.ok && inRange(parsed.range, appVersion);
    });
    if (answering === undefined) return undefined;
    sets = [answering];
  }

  // What the route reads from the request, and the auth its upstreams take from the app.
  const query = new Set<string>();
  const headers = new Set<string>();
  let body = false;
  const security = new Set<string>();
  const authHeaders = new Set<string>();
  // The app's token is its own scheme, so forwarding the header it comes in isn't listed again.
  const tokenHeader = config.tokens === undefined ? undefined : (config.tokens.header ?? 'authorization').toLowerCase();
  for (const set of sets) {
    const called = new Set(Object.values(set.steps).map((step) => step.upstream));
    const upstreams = [...called].map((name) => config.upstreams[name]!);
    const read = requestRead([...Object.values(set.steps).map((step) => [step.path, step.query ?? {}, step.headers ?? {}, step.body ?? null]), ...upstreams.map((upstream) => upstream.headers ?? {})], set.respond);
    read.query.forEach((name) => query.add(name));
    read.headers.forEach((name) => headers.add(name));
    body ||= read.body;
    for (const upstream of upstreams) {
      if (upstream.auth?.type !== 'forward') continue;
      const header = upstream.auth.header.toLowerCase();
      authHeaders.add(header);
      if (header === tokenHeader) continue;
      const scheme = header === 'authorization' ? 'bearer' : header;
      schemes[scheme] = header === 'authorization' ? { type: 'http', scheme: 'bearer' } : { type: 'apiKey', in: 'header', name: header };
      security.add(scheme);
    }
  }
  if (tokenHeader !== undefined) authHeaders.add(tokenHeader);
  const token = tokenHeader === undefined ? 'none' : (route.token ?? 'required');
  const forwarded = Object.fromEntries([...security].sort().map((name) => [name, []]));
  // Without tokens, a route's forwarded auth is its security. With them, the document's is the app's token, and a route
  // says only where it differs: an optional token, no token, or forwarded headers as well.
  const requirements =
    tokenHeader === undefined
      ? security.size > 0 ? [forwarded] : undefined
      : token === 'required'
        ? security.size > 0 ? [{ bearerAuth: [], ...forwarded }] : undefined
        : token === 'optional'
          ? [{ bearerAuth: [], ...forwarded }, forwarded]
          : security.size > 0 ? [forwarded] : [];
  // The auth headers are the security scheme's, and the version header is its own parameter.
  const versionHeader = config.versionHeader ?? 'x-app-version';
  for (const name of [...authHeaders, versionHeader]) headers.delete(name);

  const parameters: JsonSchema[] = [
    ...[...route.path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => ({ name: match[1], in: 'path', required: true, schema: { type: 'string' } })),
    ...[...query].sort().map((name) => ({ name, in: 'query', required: false, schema: { type: 'string' } })),
  ];
  if (route.versions !== undefined) parameters.push({ name: versionHeader, in: 'header', required: config.missingVersion !== 'default', schema: { type: 'string' } });
  parameters.push(...[...headers].sort().map((name) => ({ name, in: 'header', required: false, schema: { type: 'string' } })));

  const partial = sets.some((set) => Object.values(set.steps).some((step) => step.onError === 'partial'));
  const schemas = sets.map((set) => withErrors(responseSchema(set), partial));
  const content: { [key: string]: unknown } = {};
  if (route.versions !== undefined && sets.length > 1) {
    content.schema = { oneOf: sets.map((set, index) => ({ title: set.range, ...schemas[index] })) };
    const examples = sets.filter((set) => set.example !== undefined).map((set) => [set.range, { value: set.example }]);
    if (examples.length > 0) content.examples = Object.fromEntries(examples);
  } else {
    content.schema = schemas[0];
    if (sets[0]!.example !== undefined) content.example = sets[0]!.example;
  }
  const answer: { [key: string]: unknown } = { description: 'The answer.' };
  if (partial) answer.headers = { 'x-stackpose-partial': { description: 'true when a step failed and the answer leaves it out.', schema: { type: 'string', const: 'true' } } };
  answer.content = { 'application/json': content };

  return {
    operationId: id,
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(body ? { requestBody: { required: true, content: { 'application/json': { schema: {} } } } } : {}),
    responses: {
      '200': answer,
      ...(token === 'none' ? {} : { '401': { $ref: '#/components/responses/InvalidToken' } }),
      '4XX': { $ref: '#/components/responses/Error' },
      '5XX': { $ref: '#/components/responses/Error' },
    },
    ...(requirements === undefined ? {} : { security: requirements }),
  };
}

/** The query values and headers a route's templates and `respond` read, and whether they read the body. */
function requestRead(values: readonly unknown[], respond: Json): { query: Set<string>; headers: Set<string>; body: boolean } {
  const found = { query: new Set<string>(), headers: new Set<string>(), body: false };
  const note = (reference: Reference | undefined): void => {
    if (reference === undefined || reference.root !== 'request') return;
    const [place, name] = reference.path;
    if (place === 'body') found.body = true;
    if (typeof name !== 'string') return;
    if (place === 'query') found.query.add(name);
    if (place === 'headers') found.headers.add(name.toLowerCase());
  };
  const visit = (value: unknown, inRespond: boolean): void => {
    if (typeof value === 'string') {
      if (inRespond) {
        if (value.startsWith('$') && !value.startsWith('$$') && !value.startsWith('$.')) note(readReference(value.slice(1)));
        return;
      }
      const parsed = parseTemplate(value);
      if (parsed.ok) parsed.template.forEach((part) => typeof part !== 'string' && note(part));
    } else if (Array.isArray(value)) value.forEach((entry) => visit(entry, inRespond));
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach((entry) => visit(entry, inRespond));
  };
  values.forEach((value) => visit(value, false));
  visit(respond, true);
  return found;
}

function withErrors(schema: JsonSchema, partial: boolean): JsonSchema {
  if (!partial || schema.type !== 'object') return schema;
  const listed = {
    type: 'array',
    description: 'The steps that failed, when the answer is partial.',
    items: {
      type: 'object',
      properties: { step: { type: 'string' }, code: { type: 'string', enum: stepCodes() }, status: { type: 'integer' } },
      required: ['step', 'code'],
    },
  };
  return { ...schema, properties: { ...(schema.properties as object), _errors: listed } };
}

function stepCodes(): string[] {
  return Object.keys(failureStatus).filter((code) => code !== 'cancelled' && code !== 'budget_exceeded' && code !== 'empty_response');
}

const routeCodes = ['not_found', 'method_not_allowed', 'invalid_request', 'invalid_json', 'request_too_large', 'invalid_app_version', 'unsupported_app_version', 'internal'];

function errorSchema(): JsonSchema {
  const codes = [...routeCodes, ...Object.keys(failureStatus).filter((code) => code !== 'cancelled')];
  return {
    type: 'object',
    properties: {
      error: {
        type: 'object',
        properties: {
          code: { type: 'string', enum: codes },
          message: { type: 'string' },
          step: { type: 'string', description: 'The step that failed, when one did.' },
          status: { type: 'integer', description: "The upstream's status, when it answered." },
        },
        required: ['code', 'message'],
      },
    },
    required: ['error'],
  };
}

/** An id such as `getUsersByIdOverview`, from the method and the path's words. */
function operationId(route: Route): string {
  const words = route.path
    .split('/')
    .filter((segment) => segment !== '')
    .flatMap((segment) => (segment.startsWith(':') ? ['By', capital(segment.slice(1))] : segment.split(/[^A-Za-z0-9]+/).filter(Boolean).map(capital)));
  return route.method.toLowerCase() + (words.length > 0 ? words.join('') : 'Root');
}

function capital(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
