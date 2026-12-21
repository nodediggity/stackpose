import type { Problem } from './problems.ts';
import { duration, json, list, literal, object, oneOf, optional, record, refine, string, withDefault, type Json } from './schema.ts';

export type Upstream = {
  readonly baseUrl: string;
  readonly headers?: { readonly [name: string]: string };
  /** Milliseconds. */
  readonly timeout?: number;
};

export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;

export type Method = (typeof methods)[number];

export type Route = {
  readonly path: string;
  readonly method: Method;
  readonly steps: { readonly [name: string]: Json };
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
  checkKey: (name) => (headerName.test(name) ? undefined : 'is not a valid header name'),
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

const route = object({
  path,
  method: withDefault(oneOf(methods), 'GET'),
  steps: record(json(), { atLeastOne: 'step' }),
  respond: json(),
});

const configSchema = object({
  version: literal(1),
  upstreams: record(upstream, { atLeastOne: 'upstream' }),
  routes: list(route, 'route'),
});

export function validateConfig(input: unknown): ConfigResult {
  const problems: Problem[] = [];
  const config = configSchema.read(input, [], problems);
  return config === undefined || problems.length > 0 ? { ok: false, problems } : { ok: true, config };
}
