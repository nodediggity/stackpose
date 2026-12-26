import { formatPath, type Path, type Problem } from './problems.ts';
import { loops } from './plan.ts';
import { checkExample } from './openapi.ts';
import { checkRouteTemplates, checkUpstreamTemplates, requestClaimsRead, requestHeadersRead } from './references.ts';
import { coveredBy, inRange, isEmptyRange, parseAppVersion, parseRange, type Range } from './semver.ts';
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
  /**
   * What happens to a `/` or `\` in a value put into a step's path: `encode` (the default) sends it as `%2F` or
   * `%5C`, in the one segment; `refuse` fails the step, for an upstream that decodes them before routing.
   */
  readonly pathSlashes?: 'encode' | 'refuse';
};

export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;

export type Method = (typeof methods)[number];

export const errorPolicies = ['fail', 'omit', 'default', 'partial'] as const;

export type ErrorPolicy = (typeof errorPolicies)[number];

/** How a step reads its upstream's answer. */
export const parseModes = ['json', 'text'] as const;

export type ParseMode = (typeof parseModes)[number];

export type Step = {
  readonly upstream: string;
  readonly path: string;
  readonly method: Method;
  readonly query?: { readonly [name: string]: string | number | boolean };
  readonly headers?: { readonly [name: string]: string | Secret };
  readonly body?: Json;
  /** How the answer is read: as JSON, or as text. */
  readonly parse: ParseMode;
  readonly onError: ErrorPolicy;
  /** The step's value when it fails, with `onError: default`. */
  readonly default?: Json;
  /** Milliseconds. */
  readonly timeout?: number;
  /** Extra attempts after the first. */
  readonly retry: { readonly attempts: number };
};

/** What a route runs: its steps, and the response shaped from them. */
export type RouteSteps = {
  readonly steps: { readonly [name: string]: Step };
  readonly respond: Json;
  /** An answer this gives, which fills in the types `respond` can't know in the OpenAPI document. */
  readonly example?: Json;
};

/** One way a route answers, for the app versions its range matches. */
export type RouteVersion = RouteSteps & { readonly range: string };

/** Where a route keeps its answers: the platform's cache (on Workers, the Cache API, per data centre), or KV, shared by all. */
export type CacheStore = 'cache' | 'kv';

/** How long a route keeps its answer, and the request headers whose values split what it keeps. */
export type RouteCache = {
  /** Milliseconds. */
  readonly ttl: number;
  /** Milliseconds past `ttl` that an answer may still be served while a fresh one loads. */
  readonly stale?: number;
  /** Where answers are kept: the platform's cache unless `kv`. */
  readonly store?: CacheStore;
  /** Header names, in lower case. */
  readonly vary?: readonly string[];
};

/** Whether a route checks the app's token: `required` unless set, once the config has `tokens`. */
export type RouteToken = 'required' | 'optional' | 'none';

/** The public-key algorithms a token may be signed with. */
export type TokenAlgorithm = 'RS256' | 'PS256' | 'ES256' | 'EdDSA';

/** Whose tokens routes accept: the issuer, the audience, and where the issuer publishes its keys. */
export type Tokens = {
  /** Matched exactly against a token's `iss`. */
  readonly issuer: string;
  /** Matched exactly against a token's `aud`, or one of its items. */
  readonly audience: string;
  /** The issuer's JSON Web Key Set. */
  readonly jwks: string;
  /** All four unless set. */
  readonly algorithms?: readonly TokenAlgorithm[];
  /** The header the token comes in, as `Bearer <token>`, in lower case: `authorization` unless set. */
  readonly header?: string;
  /** Milliseconds of clock difference allowed for `exp`, `nbf` and `iat`: 60 seconds unless set. */
  readonly leeway?: number;
};

type RouteBase = {
  readonly path: string;
  readonly method: Method;
  readonly token?: RouteToken;
  /** Milliseconds the whole request may take. */
  readonly timeout?: number;
  readonly cache?: RouteCache;
};

/** A route runs its steps, or, with `versions`, the steps of the first version whose range matches the app's version. */
export type Route = RouteBase & (
  | (RouteSteps & { readonly versions?: undefined })
  | { readonly versions: readonly RouteVersion[]; readonly steps?: undefined; readonly respond?: undefined }
);

/** Each set of steps a route has, with where it is in the route: the route's own, or each version's. */
export function stepSets(route: Route): readonly { readonly at: Path; readonly steps: RouteSteps }[] {
  return route.versions === undefined ? [{ at: [], steps: route }] : route.versions.map((version, index) => ({ at: ['versions', index], steps: version }));
}

export type Config = {
  readonly version: 1;
  /** Request headers templates may read, in lower case. */
  readonly forwardHeaders?: readonly string[];
  /** The header the app sends its version in, in lower case: `x-app-version` unless set. */
  readonly versionHeader?: string;
  /** What a versioned route does when the version header is missing or isn't a version: `reject` unless set. */
  readonly missingVersion?: 'reject' | 'default';
  /** The version used when it's missing, with `missingVersion: default`. */
  readonly defaultVersion?: string;
  /** What the OpenAPI document says about the API as a whole. */
  readonly openapi?: OpenApiInfo;
  /** Whose tokens routes accept. With it, every route checks the app's token unless it says otherwise. */
  readonly tokens?: Tokens;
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

/** The OpenAPI document's title and version, and the URLs the API is served at. */
export type OpenApiInfo = { readonly title?: string; readonly version?: string; readonly servers?: readonly string[] };

const serverUrl = refine(string(), { pattern: '^[hH][tT][tT][pP][sS]?://' }, (text) => {
  if (!URL.canParse(text)) return { message: 'must be a URL', hint: 'such as https://bff.example.com' };
  const { protocol } = new URL(text);
  return protocol === 'http:' || protocol === 'https:' ? { value: text } : { message: 'must use http or https' };
});
function openApiInfo() {
  return object({
    title: optional(describe(nonEmpty, 'The API\'s name, stackpose unless set.')),
    version: optional(describe(nonEmpty, 'The API\'s version, 0.0.0 unless set.')),
    servers: optional(describe(list(serverUrl, 'server'), 'The URLs the API is served at.')),
  });
}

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

const range = refine(string({ suggestQuotes: true }), {}, (text) => {
  const read = parseRange(text);
  return read.ok ? { value: text } : { message: read.message, hint: read.hint };
});

const appVersion = refine(string({ suggestQuotes: true }), {}, (text) =>
  parseAppVersion(text) === undefined ? { message: 'is not a version', hint: 'write 1 to 3 numbers, such as 4.2.0' } : { value: text },
);

const nonEmpty = refine(string(), { minLength: 1 }, (text) => (text === '' ? { message: "can't be empty" } : { value: text }));

const forwardHeader = refine(string(), { pattern: headerName.source, not: { enum: neverForwarded } }, (name) => {
  if (!headerName.test(name)) return { message: 'is not a valid header name' };
  const lower = name.toLowerCase();
  if (lower === 'host') return { message: "can't be forwarded", hint: "each upstream's host comes from its baseUrl" };
  if (neverForwarded.includes(lower)) return { message: "can't be forwarded", hint: 'it belongs to one connection, so it is never forwarded' };
  return { value: lower };
});

const jwksUrl = refine(string(), { pattern: '^[hH][tT][tT][pP][sS]?://[^#]*$' }, (text) => {
  if (!URL.canParse(text)) return { message: 'must be a URL', hint: 'such as https://auth.example.com/.well-known/jwks.json' };
  const url = new URL(text);
  const https = { message: 'must use https', hint: 'the keys decide whose tokens are accepted; plain http is only for localhost' };
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHosts.includes(url.hostname))) return https;
  if (text.includes('#')) return { message: "can't have a fragment" };
  if (url.username !== '' || url.password !== '') return { message: "can't have a username or password" };
  return { value: url.href };
});

const tokenAlgorithms = ['RS256', 'PS256', 'ES256', 'EdDSA'] as const;

/** Five minutes: the most clock difference a token's times may be allowed. */
const maxLeeway = 300_000;

const tokensSchema = object(
  {
    issuer: describe(nonEmpty, "Matched exactly against each token's iss, such as https://auth.example.com/."),
    audience: describe(nonEmpty, "Matched exactly against each token's aud, or one of its items."),
    jwks: describe(jwksUrl, "The issuer's JSON Web Key Set: https, or http on localhost."),
    algorithms: optional(describe(list(oneOf(tokenAlgorithms), 'algorithm'), 'The public-key algorithms tokens may be signed with: all four unless set.')),
    header: optional(describe(forwardHeader, 'The header the token comes in, as "Bearer <token>": authorization unless set.')),
    leeway: optional(describe(duration(), 'Clock difference allowed for exp, nbf and iat, at most 5m: 60s unless set.')),
  },
  {
    check(read, at, problems) {
      if (read.leeway !== undefined && read.leeway > maxLeeway) problems.push({ path: [...at, 'leeway'], message: 'must be at most 5m' });
    },
  },
);

/** A day: the longest a route may keep its answer. */
const maxTtl = 86_400_000;

/** A week: the longest an answer past its ttl may still be served while it refreshes. */
const maxStale = 7 * maxTtl;

const routeCache = object(
  {
    ttl: describe(duration(), 'How long an answer is kept, from 1s to 1d.'),
    stale: optional(describe(duration(), 'How long past ttl an answer may still be served while a fresh one loads, from 1s to 7d.')),
    store: optional(describe(oneOf(['cache', 'kv'] as const), 'Where answers are kept: the Cache API, per data centre, unless kv, shared by all.')),
    vary: optional(describe(list(forwardHeader, 'header'), 'Request headers whose values split what is kept, such as accept-language.')),
  },
  {
    check(read, at, problems) {
      if (read.ttl < 1000 || read.ttl > maxTtl) problems.push({ path: [...at, 'ttl'], message: 'must be from 1s to 1d' });
      if (read.stale !== undefined && (read.stale < 1000 || read.stale > maxStale)) problems.push({ path: [...at, 'stale'], message: 'must be from 1s to 7d' });
    },
  },
);

/**
 * The app's request headers that reach an upstream on any of a route's steps, in lower case and in the
 * order first met: each header an upstream's `auth: forward` sends, and each `${request.headers.*}` read in an
 * upstream's headers or a step's path, query or headers. A body isn't read: a step with one writes, and a
 * route with a write step can't be cached. A cached route must vary on all of them.
 */
function appHeadersSent(route: Route, upstreams: { readonly [name: string]: Upstream }): string[] {
  const found = new Set<string>();
  for (const set of stepSets(route)) {
    for (const step of Object.values(set.steps.steps)) {
      const upstream = upstreams[step.upstream];
      if (upstream?.auth?.type === 'forward') found.add(upstream.auth.header);
      const texts = [
        ...Object.values(upstream?.headers ?? {}),
        step.path,
        ...Object.values(step.query ?? {}),
        ...Object.values(step.headers ?? {}),
      ];
      for (const header of requestHeadersRead(texts)) found.add(header);
    }
  }
  return [...found];
}

/** The app's headers that `auth: forward` sends to an upstream on any of a route's steps: users' tokens. */
function tokensForwarded(route: Route, upstreams: { readonly [name: string]: Upstream }): string[] {
  const found = new Set<string>();
  for (const set of stepSets(route)) {
    for (const step of Object.values(set.steps.steps)) {
      const auth = upstreams[step.upstream]?.auth;
      if (auth?.type === 'forward') found.add(auth.header);
    }
  }
  return [...found];
}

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
  pathSlashes: optional(describe(oneOf(['encode', 'refuse'] as const), 'A / or \\ in a value put into a path: encode (the default) sends it as %2F or %5C; refuse fails the step, for an upstream that decodes them before routing.')),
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
      parse: withDefault(describe(oneOf(parseModes), "How the answer is read: json (whatever its content type) or text."), 'json'),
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

function stepsSchema(declaredUpstreams: readonly string[]) {
  return describe(
    record(step(declaredUpstreams), {
      atLeastOne: 'step',
      atMost: { count: maxSteps, nouns: 'steps', within: 'a route' },
      checkKey: checkStepName,
      keysJson: { pattern: stepName.source, not: { enum: [...reservedStepNames, routeTotal] } },
    }),
    'The upstream calls, by name. A step runs after the steps its ${...} references name.',
  );
}

const respondSchema = describe(json(), 'The response, with $path references to the steps\' results.');
const exampleSchema = describe(json(), 'An answer this gives, which fills in the types respond can\'t know in the OpenAPI document.');

/** A shared block: steps and respond that versions take with `extends`, checked here on their own. */
function sharedBlock(declaredUpstreams: readonly string[]) {
  return object(
    { steps: optional(stepsSchema(declaredUpstreams)), respond: optional(respondSchema), example: optional(exampleSchema) },
    { hints: { extends: () => "a shared block can't extend another: copy what it needs" } },
  );
}

function configSchema(declaredUpstreams: readonly string[], forwarded: readonly string[], hasTokens: boolean) {
  const steps = stepsSchema(declaredUpstreams);
  const respond = respondSchema;
  const example = exampleSchema;
  const versionFields = object(
    {
      range: describe(range, 'The app versions this answers, in npm\'s syntax, such as ">=4.2.0" or "4.x || 5.x".'),
      steps,
      respond,
      example: optional(example),
    },
    { hints: { token: () => "token belongs to the route: anyone can send any app version, so a version can't skip the check" } },
  );
  // validateConfig merges `extends` in before this reads a version, so only its JSON Schema knows of it.
  const version: typeof versionFields = {
    ...versionFields,
    json: {
      ...versionFields.json,
      properties: { ...(versionFields.json.properties as JsonSchema), extends: { type: 'string', description: 'A shared block whose steps, respond and example this takes, replacing steps by name with its own.' } },
      required: ['range'],
      anyOf: [{ required: ['steps', 'respond'], properties: { steps: true, respond: true } }, { required: ['extends'], properties: { extends: true } }],
    },
  };
  const fields = object({
    path: describe(routePath, 'The path the app calls, such as /users/:id.'),
    method: withDefault(oneOf(methods), 'GET'),
    steps: optional(steps),
    respond: optional(respond),
    example: optional(example),
    versions: optional(describe(list(version, 'version'), 'Ways to answer, by app version: the first whose range matches answers.')),
    timeout: optional(describe(duration(), 'How long the whole request may take, 10s unless set.')),
    cache: optional(describe(routeCache, 'Keeps a full answer for ttl, split by the vary headers. GET routes only.')),
    token: optional(describe(oneOf(['required', 'optional', 'none'] as const), "Whether the app's token is checked, with tokens: required unless set.")),
  }, { hints: { extends: () => "only a version can extend a shared block: put the route's steps in versions" } });
  const bodyKeys = ['steps', 'respond'] as const;
  const route: Schema<Route> = {
    json: {
      ...fields.json,
      // A property whose schema is false can't be there.
      oneOf: [
        { required: [...bodyKeys], properties: { steps: true, respond: true, versions: false } },
        { required: ['versions'], properties: { versions: true, steps: false, respond: false, example: false } },
      ],
    },
    read(value, at, problems) {
      const before = problems.length;
      const read = fields.read(value, at, problems);
      if (isMap(value)) {
        for (const key of bodyKeys) {
          if (Object.hasOwn(value, 'versions') && Object.hasOwn(value, key)) {
            problems.push({ path: [...at, key], message: "can't be used with versions", hint: 'put steps and respond in each version' });
          } else if (!Object.hasOwn(value, 'versions') && !Object.hasOwn(value, key)) {
            problems.push({ path: [...at, key], message: 'is required' });
          }
        }
        if (Object.hasOwn(value, 'versions') && Object.hasOwn(value, 'example')) {
          problems.push({ path: [...at, 'example'], message: "can't be used with versions", hint: 'put example in each version' });
        }
      }
      if (read === undefined || problems.length > before) return undefined;
      const checked = read as unknown as Route;
      checkRoute(checked, at, problems);
      return problems.length === before ? checked : undefined;
    },
  };
  function checkRoute(read: Route, at: Path, problems: Problem[]): void {
    if (read.token !== undefined && !hasTokens) problems.push({ path: [...at, 'token'], message: 'only applies with tokens', hint: 'add tokens to say whose tokens to accept' });
    const token = hasTokens ? (read.token ?? 'required') : 'none';
    const claimsRefused = !hasTokens ? 'add tokens to say whose tokens to accept' : token === 'none' ? 'remove token: none' : undefined;
    if (read.cache !== undefined && token === 'optional' && stepSets(read).some((set) => requestClaimsRead(set.steps).length > 0)) {
      problems.push({ path: [...at, 'cache'], message: "can't be used on a route whose token is optional when it reads claims", hint: 'make its token required, or stop reading request.claims' });
    }
    if (read.cache !== undefined && read.method !== 'GET') {
      problems.push({ path: [...at, 'cache'], message: `can't be used with ${read.method}`, hint: 'only GET answers are cached' });
    }
    if (read.cache !== undefined && read.method === 'GET') {
      const writing = stepSets(read).flatMap((set) => Object.entries(set.steps.steps).filter(([, step]) => writes(step.method)));
      const [name, step] = writing[0] ?? [];
      if (name !== undefined && step !== undefined) {
        problems.push({ path: [...at, 'cache'], message: "can't be used with a step that writes", hint: `${name} uses ${step.method}, and a kept answer would skip it` });
      }
    }
    for (const set of stepSets(read)) {
      const where = [...at, ...set.at];
      const writing = Object.entries(set.steps.steps).filter(([, step]) => writes(step.method)).map(([name]) => name);
      if (writing.length > 1) {
        problems.push({ path: [...where, 'steps'], message: 'can have only one step that writes', hint: `${listed(writing)} use POST, PUT, PATCH or DELETE` });
      }
      checkNoSecrets(set.steps.respond, [...where, 'respond'], problems);
      checkExample(set.steps, [...where, 'example'], problems);
      const shaped = set.steps.respond;
      if (typeof shaped === 'object' && shaped !== null && Object.hasOwn(shaped, '_errors')) {
        problems.push({ path: [...where, 'respond', '_errors'], message: 'is kept for stackpose', hint: 'a partial response lists its failed steps in _errors' });
      }
      checkRouteTemplates({ path: read.path, method: read.method, ...set.steps, ...(claimsRefused === undefined ? {} : { claimsRefused }) }, forwarded, where, problems);
      for (const loop of loops(set.steps)) {
        problems.push({ path: [...where, 'steps', loop[0] ?? ''], message: `reads itself: ${loop.join(' -> ')}`, hint: 'a step can only read steps that finish before it starts' });
      }
    }
    const earlier: Range[] = [];
    read.versions?.forEach((version, index) => {
      const parsed = parseRange(version.range);
      if (!parsed.ok) return;
      const where = [...at, 'versions', index, 'range'];
      if (isEmptyRange(parsed.range)) problems.push({ path: where, message: 'matches no version', hint: 'check that its lower end is below its upper end' });
      else if (coveredBy(parsed.range, earlier)) {
        problems.push({ path: where, message: 'is never used: earlier ranges match every version it does', hint: 'move it above the ranges that cover it, or remove it' });
      }
      earlier.push(parsed.range);
    });
  }
  return object({
    version: describe(literal(1), 'The format version.'),
    upstreams: describe(record(upstream(forwarded), { atLeastOne: 'upstream' }), 'The APIs that steps call, by name.'),
    routes: describe(list(route, 'route'), 'The paths the app calls.'),
    forwardHeaders: optional(describe(list(forwardHeader, 'header'), 'Request headers that ${request.headers.name} may read. Others read nothing.')),
    versionHeader: optional(describe(forwardHeader, 'The header the app sends its version in, x-app-version unless set.')),
    missingVersion: optional(describe(oneOf(['reject', 'default'] as const), 'When the version header is missing or isn\'t a version: reject with 400, or use defaultVersion. reject unless set.')),
    defaultVersion: optional(describe(appVersion, 'The version used when the header is missing, with missingVersion: default.')),
    openapi: optional(describe(openApiInfo(), 'What stackpose build --openapi says about the API as a whole.')),
    tokens: optional(describe(tokensSchema, "Whose tokens routes accept. With it, every route checks the app's token unless it says token: optional or none.")),
  }, {
    check(read, at, problems) {
      if (read.missingVersion === 'default' && read.defaultVersion === undefined) {
        problems.push({ path: [...at, 'defaultVersion'], message: 'is required with missingVersion: default' });
      }
      if (read.missingVersion !== 'default' && read.defaultVersion !== undefined) {
        problems.push({ path: [...at, 'defaultVersion'], message: 'only applies with missingVersion: default' });
      }
      const fallback = read.missingVersion === 'default' && read.defaultVersion !== undefined ? parseAppVersion(read.defaultVersion) : undefined;
      const first = new Map<string, number>();
      read.routes.forEach((route, index) => {
        const key = `${route.method} ${routeShape(route.path)}`;
        const earlier = first.get(key);
        if (earlier === undefined) first.set(key, index);
        else problems.push({ path: [...at, 'routes', index, 'path'], message: `matches the same requests as routes[${earlier}]`, hint: 'give one a different method or path' });
        if (fallback !== undefined && route.versions !== undefined) {
          const served = route.versions.some((version) => {
            const parsed = parseRange(version.range);
            return parsed.ok && inRange(parsed.range, fallback);
          });
          if (!served) {
            problems.push({ path: [...at, 'routes', index, 'versions'], message: `has no range for defaultVersion ${read.defaultVersion}`, hint: 'add a range that matches it, or change defaultVersion' });
          }
        }
        if (route.cache?.store === 'kv') {
          for (const header of tokensForwarded(route, read.upstreams)) {
            problems.push({
              path: [...at, 'routes', index, 'cache', 'store'],
              message: `can't be kv: ${header}, a user's token, reaches an upstream`,
              hint: "a user's answers in KV can be read in the Cloudflare dashboard: keep them in the Cache API, the default",
            });
          }
        }
        if (route.cache !== undefined) {
          const varied = route.cache.vary ?? [];
          for (const header of appHeadersSent(route, read.upstreams)) {
            if (varied.includes(header)) continue;
            problems.push({
              path: [...at, 'routes', index, 'cache'],
              message: `can cache one user's answer for another: ${header} reaches an upstream`,
              hint: `add "${header}" to vary`,
            });
          }
        }
        for (const set of stepSets(route)) {
          for (const [name, step] of Object.entries(set.steps.steps)) {
            const sent = authHeader(read.upstreams[step.upstream]?.auth);
            for (const header of Object.keys(step.headers ?? {})) {
              if (header.toLowerCase() !== sent) continue;
              problems.push({
                path: [...at, 'routes', index, ...set.at, 'steps', name, 'headers', header],
                message: "is sent by the upstream's auth",
                hint: `remove it here, or remove auth from upstreams.${step.upstream}`,
              });
            }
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

/** What a version took from the block it extends, for placing problems found once the two are merged. */
type Inherited = {
  readonly block: string;
  /** The block's steps the version didn't replace. */
  readonly steps: ReadonlySet<string>;
  readonly respond: boolean;
  readonly example: boolean;
  /** Which of steps, respond and example the version writes itself. */
  readonly own: { readonly [key in 'steps' | 'respond' | 'example']: boolean };
  /** Its extends is wrong, or its block has problems: those are reported, and nothing more about the merge. */
  readonly quiet: boolean;
};

/**
 * Merges each version's `extends` into it, shallow, by step name (design decision #17), and takes `shared` and `extends`
 * out, so the rest of validation, and everything after it, sees versions as if written out. Each block is checked on its
 * own, so a problem in one is reported once, at the block.
 */
function resolveShared(input: unknown, declared: readonly string[]): { readonly input: unknown; readonly problems: Problem[]; readonly inherited: Map<string, Inherited> } {
  const problems: Problem[] = [];
  const inherited = new Map<string, Inherited>();
  if (!isMap(input)) return { input, problems, inherited };
  const blocks = new Map<string, { readonly [key: string]: unknown }>();
  const broken = new Set<string>();
  const names: string[] = [];
  const shared = input.shared;
  if (Object.hasOwn(input, 'shared')) {
    if (!isMap(shared)) problems.push({ path: ['shared'], message: 'must be a map' });
    else {
      const schema = sharedBlock(declared);
      for (const [name, block] of Object.entries(shared)) {
        names.push(name);
        const at = ['shared', name];
        const before = problems.length;
        if (!isMap(block)) problems.push({ path: at, message: 'must be a map' });
        else if (!Object.hasOwn(block, 'steps') && !Object.hasOwn(block, 'respond')) problems.push({ path: at, message: 'needs steps or respond' });
        else {
          schema.read(block, at, problems);
          blocks.set(name, block);
        }
        if (problems.length > before) broken.add(name);
      }
    }
  }
  const used = new Set<string>();
  // A version whose extends names no block may have meant an unused one: its problem says which, so that one is enough.
  let unresolved = false;
  const routes = Array.isArray(input.routes)
    ? input.routes.map((route: unknown, r: number) => {
        if (!isMap(route) || !Array.isArray(route.versions)) return route;
        const versions = route.versions.map((version: unknown, v: number) => {
          if (!isMap(version) || !Object.hasOwn(version, 'extends')) return version;
          const { extends: name, ...merged } = version as { [key: string]: unknown };
          const at = ['routes', r, 'versions', v, 'extends'];
          const own = { steps: Object.hasOwn(merged, 'steps'), respond: Object.hasOwn(merged, 'respond'), example: Object.hasOwn(merged, 'example') };
          const note = (block: string, steps: ReadonlySet<string>, respond: boolean, example: boolean, quiet: boolean) =>
            inherited.set(`${r}/${v}`, { block, steps, respond, example, own, quiet });
          if (typeof name !== 'string') {
            problems.push({ path: at, message: 'must be a string' });
            unresolved = true;
            note('', new Set(), false, false, true);
            return merged;
          }
          if (!names.includes(name)) {
            const suggestion = closest(name, names);
            const hint = names.length === 0 ? 'add it under shared' : suggestion === undefined ? `expected one of ${names.join(', ')}` : `did you mean "${suggestion}"?`;
            problems.push({ path: at, message: 'must name a shared block', hint });
            unresolved = true;
            note(name, new Set(), false, false, true);
            return merged;
          }
          used.add(name);
          const block = blocks.get(name) ?? {};
          const taken = new Set<string>();
          if (isMap(block.steps)) {
            const mine = isMap(merged.steps) ? merged.steps : undefined;
            for (const step of Object.keys(block.steps)) if (mine === undefined || !Object.hasOwn(mine, step)) taken.add(step);
            if (!own.steps) merged.steps = block.steps;
            else if (mine !== undefined) merged.steps = { ...block.steps, ...mine };
          }
          const respond = !own.respond && Object.hasOwn(block, 'respond');
          if (respond) merged.respond = block.respond;
          const example = !own.example && Object.hasOwn(block, 'example');
          if (example) merged.example = block.example;
          note(name, taken, respond, example, broken.has(name));
          return merged;
        });
        return { ...route, versions };
      })
    : input.routes;
  for (const name of unresolved ? [] : names) {
    if (!used.has(name)) problems.push({ path: ['shared', name], message: "isn't used by any version", hint: `remove it, or add extends: ${name} to a version` });
  }
  const { shared: _, ...rest } = input;
  return { input: { ...rest, ...(Object.hasOwn(input, 'routes') ? { routes } : {}) }, problems, inherited };
}

/**
 * Where a problem found in a merged version belongs. One in what the version took from its block, or in a part the
 * version doesn't write, has no place of its own in the config, so it goes to the version's `extends`, naming where in
 * the block it comes from.
 */
function placed(problem: Problem, inherited: ReadonlyMap<string, Inherited>): Problem[] {
  const [routes, r, versions, v, ...suffix] = problem.path;
  if (routes !== 'routes' || typeof r !== 'number' || versions !== 'versions' || typeof v !== 'number') return [problem];
  const info = inherited.get(`${r}/${v}`);
  if (info === undefined) return [problem];
  const [key, name] = suffix;
  const fromBlock = (key === 'steps' && suffix.length >= 2 && info.steps.has(String(name))) || (key === 'respond' && info.respond) || (key === 'example' && info.example);
  const unwritten = suffix.length === 1 && (key === 'steps' || key === 'respond' || key === 'example') && !info.own[key];
  if (!fromBlock && !unwritten) return [problem];
  if (info.quiet) return [];
  const at = ['routes', r, 'versions', v, 'extends'];
  if (unwritten && !fromBlock && problem.message === 'is required') {
    return [{ path: at, message: `${String(key)} is required`, hint: `shared.${info.block} has no ${String(key)}, so the version needs its own` }];
  }
  const where = fromBlock ? formatPath(['shared', info.block, ...suffix]) : formatPath(suffix);
  return [{ path: at, message: `${where}: ${problem.message}`, ...(problem.hint === undefined ? {} : { hint: problem.hint }) }];
}

export function validateConfig(input: unknown): ConfigResult {
  const declared = declaredUpstreams(input);
  const resolved = resolveShared(input, declared);
  const found: Problem[] = [];
  const config = configSchema(declared, declaredForwardHeaders(input), isMap(input) && Object.hasOwn(input, 'tokens')).read(resolved.input, [], found);
  const problems = [...found.flatMap((problem) => placed(problem, resolved.inherited)), ...resolved.problems];
  return config === undefined || problems.length > 0 ? { ok: false, problems } : { ok: true, config };
}

export function jsonSchema(): JsonSchema {
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: 'https://stackpose.com/schema/stackpose.schema.json',
    title: 'stackpose config',
    ...withShared(configSchema([], [], true).json),
    description: 'Editor hints for stackpose.yaml. stackpose validate decides: it also checks the rules between fields, such as each step naming a declared upstream.',
  };
}

/** The top level's JSON Schema, with `shared`, which validateConfig takes out before the schema reads the config. */
function withShared(top: JsonSchema): JsonSchema {
  const properties = (top as { readonly properties?: { readonly [key: string]: JsonSchema } }).properties ?? {};
  const blocks = describe(record(sharedBlock([])), 'Steps and respond that versions take with extends, by name.');
  return { ...top, properties: { ...properties, shared: blocks.json } };
}

// The types above are written out for readers; this fails to compile if they drift from what the description reads.
type ConfigTypeMatchesDescription = Expect<Equal<Infer<ReturnType<typeof configSchema>>, Config>>;
