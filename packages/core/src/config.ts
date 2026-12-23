import type { Path, Problem } from './problems.ts';
import { loops } from './plan.ts';
import { checkRouteTemplates, checkUpstreamTemplates } from './references.ts';
import { closest, listed } from './suggest.ts';
import {
  describe,
  duration,
  isMap,
  integer,
  json,
  list,
  literal,
  object,
  oneOf,
  optional,
  record,
  refine,
  scalar,
  string,
  withDefault,
  type Equal,
  type Schema,
  type Expect,
  type Infer,
  type Json,
  type JsonSchema,
} from './schema.ts';

/** A value from the platform's secrets, by name: never written in the config, never part of a text template. */
export type Secret = { readonly secret: string };

/** How stackpose signs in to an upstream. */
export type Auth =
  | { readonly type: 'none' }
  | { readonly type: 'forward'; readonly header: string }
  | { readonly type: 'api-key'; readonly in: 'header' | 'query'; readonly name: string; readonly value: Secret }
  | { readonly type: 'bearer'; readonly token: Secret }
  | {
      readonly type: 'oauth2-client-credentials';
      readonly tokenUrl: string;
      readonly clientId: Secret;
      readonly clientSecret: Secret;
      readonly scopes?: readonly string[];
      readonly audience?: string;
      /** How the client signs in to the token endpoint: HTTP Basic, or `client_id` and `client_secret` in the form. */
      readonly clientAuth: 'basic' | 'body';
    };

export type Upstream = {
  readonly baseUrl: string;
  readonly auth?: Auth;
  readonly headers?: { readonly [name: string]: string | Secret };
  /** Milliseconds. */
  readonly timeout?: number;
};

export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;

export type Method = (typeof methods)[number];

export const errorPolicies = ['fail', 'omit', 'default', 'partial'] as const;

export type ErrorPolicy = (typeof errorPolicies)[number];

export type Step = {
  readonly upstream: string;
  readonly path: string;
  readonly method: Method;
  readonly query?: { readonly [name: string]: string | number | boolean };
  readonly headers?: { readonly [name: string]: string | Secret };
  readonly body?: Json;
  readonly onError: ErrorPolicy;
  /** The step's value when it fails, with `onError: default`. */
  readonly default?: Json;
  /** Milliseconds. */
  readonly timeout?: number;
  /** Extra attempts after the first. */
  readonly retry: { readonly attempts: number };
};

export type Route = {
  readonly path: string;
  readonly method: Method;
  readonly steps: { readonly [name: string]: Step };
  readonly respond: Json;
  /** Milliseconds the whole request may take. */
  readonly timeout?: number;
};

export type Config = {
  readonly version: 1;
  /** Request headers templates may read, in lower case. */
  readonly forwardHeaders?: readonly string[];
  readonly upstreams: { readonly [name: string]: Upstream };
  readonly routes: readonly Route[];
};

export type ConfigResult = { readonly ok: true; readonly config: Config } | { readonly ok: false; readonly problems: readonly Problem[] };

const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const neverForwarded = ['connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-authorization', 'proxy-authenticate', 'host'];

/** Headers a config can't write: `fetch` and the platform set them, or they belong to one connection. */
const neverSent = [...neverForwarded, 'content-length'];

function checkSentHeader(name: string): Omit<Problem, 'path'> | undefined {
  if (!headerName.test(name)) return { message: 'is not a valid header name' };
  const lower = name.toLowerCase();
  if (lower === 'host') return { message: "can't be set", hint: "each upstream's host comes from its baseUrl" };
  if (lower === 'content-length') return { message: "can't be set", hint: 'it is worked out from the body' };
  if (neverSent.includes(lower)) return { message: "can't be set", hint: 'it belongs to one connection, so stackpose never sends it' };
  return undefined;
}

const secretName = /^[A-Z][A-Z0-9_]*$/;

const secretFields = object({
  secret: describe(
    refine(string(), { pattern: secretName.source }, (name) =>
      secretName.test(name) ? { value: name } : { message: 'is not a valid secret name', hint: 'write it in capitals, digits and _, as in ORDERS_TOKEN' },
    ),
    "The secret's name, as set with wrangler secret put.",
  ),
});

const secret: Schema<Secret> = {
  json: secretFields.json,
  read(value, path, problems) {
    if (isMap(value)) return secretFields.read(value, path, problems);
    problems.push({ path, message: 'must be { secret: NAME }', hint: 'secrets come from the platform, never from the config' });
    return undefined;
  },
};

/** A map that is only a secret, which JSON values may not hold. */
function looksLikeSecret(value: unknown): boolean {
  return isMap(value) && Object.keys(value).length === 1 && typeof value.secret === 'string';
}

/** Where a JSON value holds a `{ secret }`, which would send or answer it as plain JSON. */
function checkNoSecrets(value: unknown, at: Path, problems: Problem[]): void {
  if (looksLikeSecret(value)) {
    problems.push({ path: at, message: "can't hold a { secret }", hint: 'secrets go only in auth and headers, so they never reach a URL, a body or the app' });
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => checkNoSecrets(item, [...at, index], problems));
  } else if (isMap(value)) {
    for (const [key, item] of Object.entries(value)) checkNoSecrets(item, [...at, key], problems);
  }
}

const text = string({ suggestQuotes: true });

const headerValue: Schema<string | Secret> = {
  json: { anyOf: [text.json, secretFields.json] },
  read: (value, path, problems) => (isMap(value) ? secretFields.read(value, path, problems) : text.read(value, path, problems)),
};

const headers = describe(
  record(headerValue, {
    checkKey: checkSentHeader,
    keysJson: { pattern: headerName.source, not: { enum: neverSent } },
  }),
  'Headers to send. Values may use ${...} references, or be { secret: NAME }.',
);

const baseUrl = refine(string(), { pattern: '^[hH][tT][tT][pP][sS]?://[^?#]*$' }, (text) => {
  if (!URL.canParse(text)) return { message: 'must be a URL', hint: 'such as https://api.example.com/v1' };
  const url = new URL(text);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { message: 'must use http or https' };
  if (text.includes('?')) return { message: "can't have a query", hint: "put query values in each step's query" };
  if (text.includes('#')) return { message: "can't have a fragment" };
  if (url.username !== '' || url.password !== '') {
    return { message: "can't have a username or password", hint: 'send credentials in headers, from ${env.NAME}' };
  }
  return { value: url.href.replace(/\/+$/, '') };
});

const localHosts = ['localhost', '127.0.0.1', '[::1]'];

const tokenUrl = refine(string(), { pattern: '^[hH][tT][tT][pP][sS]?://[^?#]*$' }, (text) => {
  if (!URL.canParse(text)) return { message: 'must be a URL', hint: 'such as https://auth.example.com/oauth/token' };
  const url = new URL(text);
  const https = { message: 'must use https', hint: 'it carries the client secret; plain http is only for localhost' };
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHosts.includes(url.hostname))) return https;
  if (text.includes('?')) return { message: "can't have a query" };
  if (text.includes('#')) return { message: "can't have a fragment" };
  if (url.username !== '' || url.password !== '') return { message: "can't have a username or password", hint: 'use clientId and clientSecret' };
  return { value: url.href };
});

const scope = refine(string(), { pattern: '^[!#-\\[\\]-~]+$' }, (text) =>
  /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(text) ? { value: text } : { message: "can't hold spaces or quotes", hint: 'list each scope on its own' },
);

const nonEmpty = refine(string(), { minLength: 1 }, (text) => (text === '' ? { message: "can't be empty" } : { value: text }));

const forwardHeader = refine(string(), { pattern: headerName.source, not: { enum: neverForwarded } }, (name) => {
  if (!headerName.test(name)) return { message: 'is not a valid header name' };
  const lower = name.toLowerCase();
  if (lower === 'host') return { message: "can't be forwarded", hint: "each upstream's host comes from its baseUrl" };
  if (neverForwarded.includes(lower)) return { message: "can't be forwarded", hint: 'it belongs to one connection, so it is never forwarded' };
  return { value: lower };
});

const authShapes = {
  none: object({ type: literal('none') }),
  forward: object({ type: literal('forward'), header: describe(forwardHeader, "The app's request header to send on, to this upstream only.") }),
  'api-key': object(
    {
      type: literal('api-key'),
      in: describe(oneOf(['header', 'query'] as const), 'Where the key goes.'),
      name: describe(string(), 'The header or query name.'),
      value: describe(secret, 'The key.'),
    },
    {
      check(read, at, problems) {
        const problem = read.in === 'header' ? checkSentHeader(read.name) : read.name === '' ? { message: "can't be empty" } : undefined;
        if (problem !== undefined) problems.push({ path: [...at, 'name'], ...problem });
      },
    },
  ),
  bearer: object({ type: literal('bearer'), token: describe(secret, 'Sent as authorization: Bearer <token>.') }),
  'oauth2-client-credentials': object({
    type: literal('oauth2-client-credentials'),
    tokenUrl: describe(tokenUrl, 'Where the access token is asked for: https, or http on localhost.'),
    clientId: describe(secret, 'The client ID.'),
    clientSecret: describe(secret, 'The client secret.'),
    scopes: optional(describe(list(scope, 'scope'), 'The scopes to ask for.')),
    audience: optional(describe(nonEmpty, 'The API the token is for, for providers that need one.')),
    clientAuth: withDefault(describe(oneOf(['basic', 'body'] as const), 'How the client signs in: HTTP Basic, or in the form.'), 'basic'),
  }),
};

const authTypes = ['none', 'forward', 'api-key', 'bearer', 'oauth2-client-credentials'] as const;

const auth: Schema<Auth> = {
  json: { oneOf: Object.values(authShapes).map((shape) => shape.json) },
  read(value, path, problems) {
    if (!isMap(value)) {
      problems.push({ path, message: 'must be a map' });
      return undefined;
    }
    if (!Object.hasOwn(value, 'type')) {
      problems.push({ path: [...path, 'type'], message: 'is required' });
      return undefined;
    }
    const type = oneOf(authTypes).read(value.type, [...path, 'type'], problems);
    return type === undefined ? undefined : (authShapes[type].read(value, path, problems) as Auth | undefined);
  },
};

/** The header an upstream's auth sends, in lower case, if it sends one. */
export function authHeader(auth: Auth | undefined): string | undefined {
  if (auth?.type === 'forward') return auth.header;
  if (auth?.type === 'bearer' || auth?.type === 'oauth2-client-credentials') return 'authorization';
  if (auth?.type === 'api-key' && auth.in === 'header') return auth.name.toLowerCase();
  return undefined;
}

const upstream = (forwarded: readonly string[]) => object({
  baseUrl: describe(baseUrl, 'The URL each step\'s path is added to, with http or https and no query.'),
  auth: optional(describe(auth, 'How stackpose signs in to this upstream: none, forward, api-key, bearer or oauth2-client-credentials.')),
  headers: optional(headers),
  timeout: optional(describe(duration(), 'How long each attempt may take, unless a step says otherwise.')),
}, {
  check(read, at, problems) {
    const sent = authHeader(read.auth);
    for (const name of Object.keys(read.headers ?? {})) {
      if (name.toLowerCase() === sent) problems.push({ path: [...at, 'headers', name], message: "is sent by this upstream's auth", hint: 'remove it here, or remove auth' });
    }
    checkUpstreamTemplates(read.headers, forwarded, at, problems);
  },
});

const path = refine(string(), { pattern: '^/' }, (text) => (text.startsWith('/') ? { value: text } : { message: 'must start with "/"' }));

const parameterName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const parameterHint = 'use letters, digits and _, starting with a letter or _';

/** Why a route's path can't be matched, or undefined when it can. */
function routePathProblem(text: string): Omit<Problem, 'path'> | undefined {
  if (/[?#]/.test(text)) return { message: "can't hold ? or #", hint: 'templates read the query through ${request.query.name}' };
  if (text === '/__stackpose' || text.startsWith('/__stackpose/')) {
    return { message: 'is kept for stackpose', hint: 'stackpose answers paths under /__stackpose itself' };
  }
  if (text === '/') return undefined;
  const segments = text.slice(1).split('/');
  if (segments.at(-1) === '' && segments.slice(0, -1).every((segment) => segment !== '')) {
    return { message: 'can\'t end with "/"', hint: `a request with a trailing / still matches ${text.slice(0, -1)}` };
  }
  const seen = new Set<string>();
  for (const segment of segments) {
    if (segment === '') return { message: 'has an empty segment' };
    if (segment === '.' || segment === '..') return { message: 'has a "." or ".." segment' };
    if (!segment.startsWith(':')) {
      if (segment.includes(':')) {
        return { message: `mixes text and a parameter in "${segment}"`, hint: 'a parameter takes a whole segment, as in /users/:id' };
      }
      continue;
    }
    const name = segment.slice(1);
    if (name === '') return { message: 'has a parameter with no name', hint: parameterHint };
    if (!parameterName.test(name)) return { message: `has an invalid parameter "${segment}"`, hint: parameterHint };
    if (seen.has(name)) return { message: `repeats the parameter "${segment}"` };
    seen.add(name);
  }
  return undefined;
}

const routePath = refine(path, {}, (text) => routePathProblem(text) ?? { value: text });

/** A path's shape: its parameters' names don't matter when matching. */
function routeShape(text: string): string {
  return text.replace(/(^|\/):[^/]*/g, '$1:');
}

function writes(method: Method): boolean {
  return method !== 'GET' && method !== 'HEAD';
}

const stepName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const reservedStepNames = new Set(['request', 'env']);
/** Server-Timing gives the route's whole time under this name, so no step can have it. */
const routeTotal = 'total';

/** The most steps a route may have, so one request can't fan out without bound. */
const maxSteps = 20;

function checkStepName(name: string): Omit<Problem, 'path'> | undefined {
  if (!stepName.test(name)) return { message: 'is not a valid step name', hint: 'use letters, digits and _, starting with a letter or _' };
  if (reservedStepNames.has(name)) return { message: 'is a reserved name', hint: '${request} and ${env} mean the incoming request and the environment' };
  if (name === routeTotal) return { message: 'is kept for stackpose', hint: 'Server-Timing gives the route\'s whole time as "total"' };
  return undefined;
}

function upstreamName(declared: readonly string[]) {
  return refine(string(), {}, (name) => {
    // With no upstreams declared, that is the problem to report, not every step that names one.
    if (declared.length === 0 || declared.includes(name)) return { value: name };
    const suggestion = closest(name, declared);
    return { message: 'must name an upstream', hint: suggestion === undefined ? `expected one of ${declared.join(', ')}` : `did you mean "${suggestion}"?` };
  });
}

function step(declaredUpstreams: readonly string[]) {
  return object(
    {
      upstream: describe(upstreamName(declaredUpstreams), 'The name of an upstream to call.'),
      path: describe(path, "Added to the upstream's baseUrl. May use ${...} references."),
      method: withDefault(oneOf(methods), 'GET'),
      query: optional(describe(record(scalar()), 'Query values. Strings may use ${...} references.')),
      headers: optional(headers),
      body: optional(describe(json(), 'Sent as JSON. Not allowed with GET or HEAD.')),
      onError: withDefault(describe(oneOf(errorPolicies), 'What happens when the step fails: fail the route, omit the step, use default, or give null and report it as partial.'), 'fail'),
      default: optional(describe(json(), 'The step\'s value when it fails, with onError: default.')),
      timeout: optional(describe(duration(), 'How long each attempt may take.')),
      retry: withDefault(
        describe(object({ attempts: withDefault(integer(0, 5), 0) }), 'Extra attempts after the first, for GET and HEAD only.'),
        Object.freeze({ attempts: 0 }),
      ),
    },
    {
      check(read, at, problems) {
        if (read.body !== undefined) checkNoSecrets(read.body, [...at, 'body'], problems);
        if (read.default !== undefined) checkNoSecrets(read.default, [...at, 'default'], problems);
        if (read.body !== undefined && (read.method === 'GET' || read.method === 'HEAD')) {
          problems.push({ path: [...at, 'body'], message: `can't be sent with ${read.method}` });
        }
        if (read.onError === 'default' && read.default === undefined) {
          problems.push({ path: [...at, 'default'], message: 'is required with onError: default' });
        }
        if (read.onError !== 'default' && read.default !== undefined) {
          problems.push({ path: [...at, 'default'], message: 'only applies with onError: default' });
        }
        if (writes(read.method) && read.retry.attempts > 0) {
          problems.push({ path: [...at, 'retry'], message: `can't be used with ${read.method}`, hint: 'a write is never retried, so it never happens twice' });
        }
        if (writes(read.method) && read.onError !== 'fail') {
          problems.push({ path: [...at, 'onError'], message: `must be fail with ${read.method}`, hint: 'the app must hear when a write fails' });
        }
      },
      hints: {
        retries: (value) => `use "retry: { attempts: ${typeof value === 'number' ? value : 'n'} }"`,
        needs: () => 'steps run after the steps their ${...} references name, so needs is not used',
      },
    },
  );
}

function configSchema(declaredUpstreams: readonly string[], forwarded: readonly string[]) {
  const route = object(
    {
      path: describe(routePath, 'The path the app calls, such as /users/:id.'),
      method: withDefault(oneOf(methods), 'GET'),
      steps: describe(
        record(step(declaredUpstreams), {
          atLeastOne: 'step',
          atMost: { count: maxSteps, nouns: 'steps', within: 'a route' },
          checkKey: checkStepName,
          keysJson: { pattern: stepName.source, not: { enum: [...reservedStepNames, routeTotal] } },
        }),
        'The upstream calls, by name. A step runs after the steps its ${...} references name.',
      ),
      respond: describe(json(), 'The response, with $path references to the steps\' results.'),
      timeout: optional(describe(duration(), 'How long the whole request may take, 10s unless set.')),
    },
    {
      check(read, at, problems) {
        const writing = Object.entries(read.steps).filter(([, step]) => writes(step.method)).map(([name]) => name);
        if (writing.length > 1) {
          problems.push({ path: [...at, 'steps'], message: 'can have only one step that writes', hint: `${listed(writing)} use POST, PUT, PATCH or DELETE` });
        }
        checkNoSecrets(read.respond, [...at, 'respond'], problems);
        if (typeof read.respond === 'object' && read.respond !== null && Object.hasOwn(read.respond, '_errors')) {
          problems.push({ path: [...at, 'respond', '_errors'], message: 'is kept for stackpose', hint: 'a partial response lists its failed steps in _errors' });
        }
        checkRouteTemplates(read, forwarded, at, problems);
        for (const loop of loops(read)) {
          problems.push({ path: [...at, 'steps', loop[0] ?? ''], message: `reads itself: ${loop.join(' -> ')}`, hint: 'a step can only read steps that finish before it starts' });
        }
      },
    },
  );
  return object({
    version: describe(literal(1), 'The format version.'),
    upstreams: describe(record(upstream(forwarded), { atLeastOne: 'upstream' }), 'The APIs that steps call, by name.'),
    routes: describe(list(route, 'route'), 'The paths the app calls.'),
    forwardHeaders: optional(describe(list(forwardHeader, 'header'), 'Request headers that ${request.headers.name} may read. Others read nothing.')),
  }, {
    check(read, at, problems) {
      const first = new Map<string, number>();
      read.routes.forEach((route, index) => {
        const key = `${route.method} ${routeShape(route.path)}`;
        const earlier = first.get(key);
        if (earlier === undefined) first.set(key, index);
        else problems.push({ path: [...at, 'routes', index, 'path'], message: `matches the same requests as routes[${earlier}]`, hint: 'give one a different method or path' });
        for (const [name, step] of Object.entries(route.steps)) {
          const sent = authHeader(read.upstreams[step.upstream]?.auth);
          for (const header of Object.keys(step.headers ?? {})) {
            if (header.toLowerCase() !== sent) continue;
            problems.push({
              path: [...at, 'routes', index, 'steps', name, 'headers', header],
              message: "is sent by the upstream's auth",
              hint: `remove it here, or remove auth from upstreams.${step.upstream}`,
            });
          }
        }
      });
    },
  });
}

function field(input: unknown, key: string): unknown {
  return typeof input === 'object' && input !== null && Object.hasOwn(input, key) ? (input as Record<string, unknown>)[key] : undefined;
}

function declaredUpstreams(input: unknown): readonly string[] {
  const upstreams = field(input, 'upstreams');
  return typeof upstreams === 'object' && upstreams !== null && !Array.isArray(upstreams) ? Object.keys(upstreams) : [];
}

function declaredForwardHeaders(input: unknown): readonly string[] {
  const names = field(input, 'forwardHeaders');
  return Array.isArray(names) ? names.filter((name) => typeof name === 'string').map((name) => name.toLowerCase()) : [];
}

export function validateConfig(input: unknown): ConfigResult {
  const problems: Problem[] = [];
  const config = configSchema(declaredUpstreams(input), declaredForwardHeaders(input)).read(input, [], problems);
  return config === undefined || problems.length > 0 ? { ok: false, problems } : { ok: true, config };
}

export function jsonSchema(): JsonSchema {
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://stackpose.dev/schema/stackpose.schema.json',
    title: 'stackpose config',
    ...configSchema([], []).json,
    description: 'Editor hints for stackpose.yaml. stackpose validate decides: it also checks the rules between fields, such as each step naming a declared upstream.',
  };
}

// The types above are written out for readers; this fails to compile if they drift from what the description reads.
type ConfigTypeMatchesDescription = Expect<Equal<Infer<ReturnType<typeof configSchema>>, Config>>;
