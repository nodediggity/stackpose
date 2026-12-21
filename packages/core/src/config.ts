import type { Problem } from './problems.ts';
import { closest } from './suggest.ts';
import { duration, integer, json, list, literal, object, oneOf, optional, record, refine, scalar, string, withDefault, type Json } from './schema.ts';

export type Upstream = {
  readonly baseUrl: string;
  readonly headers?: { readonly [name: string]: string };
  /** Milliseconds. */
  readonly timeout?: number;
};

export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;

export type Method = (typeof methods)[number];

export const errorPolicies = ['fail', 'omit', 'default'] as const;

export type ErrorPolicy = (typeof errorPolicies)[number];

export type Step = {
  readonly upstream: string;
  readonly path: string;
  readonly method: Method;
  readonly query?: { readonly [name: string]: string | number | boolean };
  readonly headers?: { readonly [name: string]: string };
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
};

export type Config = {
  readonly version: 1;
  readonly upstreams: { readonly [name: string]: Upstream };
  readonly routes: readonly Route[];
};

export type ConfigResult = { readonly ok: true; readonly config: Config } | { readonly ok: false; readonly problems: readonly Problem[] };

const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const headers = record(string({ suggestQuotes: true }), {
  checkKey: (name) => (headerName.test(name) ? undefined : { message: 'is not a valid header name' }),
});

const baseUrl = refine(string(), (text) => {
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

const upstream = object({ baseUrl, headers: optional(headers), timeout: optional(duration()) });

const path = refine(string(), (text) => (text.startsWith('/') ? { value: text } : { message: 'must start with "/"' }));

function writes(method: Method): boolean {
  return method !== 'GET' && method !== 'HEAD';
}

function listed(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const stepName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const reservedStepNames = new Set(['request', 'env']);

function checkStepName(name: string): Omit<Problem, 'path'> | undefined {
  if (!stepName.test(name)) return { message: 'is not a valid step name', hint: 'use letters, digits and _, starting with a letter or _' };
  if (reservedStepNames.has(name)) return { message: 'is a reserved name', hint: '${request} and ${env} mean the incoming request and the environment' };
  return undefined;
}

function upstreamName(declared: readonly string[]) {
  return refine(string(), (name) => {
    // With no upstreams declared, that is the problem to report, not every step that names one.
    if (declared.length === 0 || declared.includes(name)) return { value: name };
    const suggestion = closest(name, declared);
    return { message: 'must name an upstream', hint: suggestion === undefined ? `expected one of ${declared.join(', ')}` : `did you mean "${suggestion}"?` };
  });
}

function step(declaredUpstreams: readonly string[]) {
  return object(
    {
      upstream: upstreamName(declaredUpstreams),
      path,
      method: withDefault(oneOf(methods), 'GET'),
      query: optional(record(scalar())),
      headers: optional(headers),
      body: optional(json()),
      onError: withDefault(oneOf(errorPolicies), 'fail'),
      default: optional(json()),
      timeout: optional(duration()),
      retry: withDefault(object({ attempts: withDefault(integer(0, 5), 0) }), Object.freeze({ attempts: 0 })),
    },
    {
      check(read, at, problems) {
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

function configSchema(declaredUpstreams: readonly string[]) {
  const route = object(
    {
      path,
      method: withDefault(oneOf(methods), 'GET'),
      steps: record(step(declaredUpstreams), { atLeastOne: 'step', checkKey: checkStepName }),
      respond: json(),
    },
    {
      check(read, at, problems) {
        const writing = Object.entries(read.steps).filter(([, step]) => writes(step.method)).map(([name]) => name);
        if (writing.length > 1) {
          problems.push({ path: [...at, 'steps'], message: 'can have only one step that writes', hint: `${listed(writing)} use POST, PUT, PATCH or DELETE` });
        }
      },
    },
  );
  return object({
    version: literal(1),
    upstreams: record(upstream, { atLeastOne: 'upstream' }),
    routes: list(route, 'route'),
  });
}

function declaredUpstreams(input: unknown): readonly string[] {
  if (typeof input !== 'object' || input === null || !Object.hasOwn(input, 'upstreams')) return [];
  const upstreams = (input as { upstreams: unknown }).upstreams;
  return typeof upstreams === 'object' && upstreams !== null && !Array.isArray(upstreams) ? Object.keys(upstreams) : [];
}

export function validateConfig(input: unknown): ConfigResult {
  const problems: Problem[] = [];
  const config = configSchema(declaredUpstreams(input)).read(input, [], problems);
  return config === undefined || problems.length > 0 ? { ok: false, problems } : { ok: true, config };
}
