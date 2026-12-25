import type { Auth, Config, Method, Step } from './config.ts';
import { renderJson, renderPath, renderText, slashInPath, type Values } from './render.ts';

/** What a step sends: header names are in lower case, and the body is JSON text. */
export type StepRequest = {
  readonly method: Method;
  readonly url: string;
  readonly headers: { readonly [name: string]: string };
  readonly body?: string;
};

/** Why a step's request couldn't be built: a value it needs is missing, or can't be sent. */
export type BuildError = { readonly code: 'missing_value' | 'invalid_value'; readonly message: string };

export type Built = { readonly ok: true; readonly value: StepRequest } | { readonly ok: false; readonly error: BuildError };

/** Line breaks and NUL, which no header value can hold. */
const unsendable = /[\r\n\0]/;

/** A secret's value, from the platform's text bindings. Only its name is ever put in an error. */
export function secretOf(name: string, values: Values): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  const env = values.env;
  const value = typeof env === 'object' && env !== null && Object.hasOwn(env, name) ? (env as Record<string, unknown>)[name] : undefined;
  return typeof value === 'string' ? { ok: true, value } : { ok: false, error: `the secret ${name} isn't set` };
}

/** The app's request headers that `forward` auth sends on, by lower-case name. Templates never read these. */
export type Credentials = { readonly [name: string]: string };

/** Where an upstream's auth puts its value, or undefined when it sends nothing for this request. */
function authValue(auth: Auth | undefined, values: Values, credentials: Credentials, token: string | undefined):
  | { readonly ok: true; readonly value?: { readonly in: 'header' | 'query'; readonly name: string; readonly text: string } }
  | { readonly ok: false; readonly error: string } {
  if (auth === undefined || auth.type === 'none') return { ok: true };
  if (auth.type === 'oauth2-client-credentials') {
    return token === undefined ? { ok: false, error: 'no access token was fetched' } : { ok: true, value: { in: 'header', name: 'authorization', text: `Bearer ${token}` } };
  }
  if (auth.type === 'forward') {
    const text = Object.hasOwn(credentials, auth.header) ? credentials[auth.header] : undefined;
    return text === undefined ? { ok: true } : { ok: true, value: { in: 'header', name: auth.header, text } };
  }
  const secret = secretOf(auth.type === 'bearer' ? auth.token.secret : auth.value.secret, values);
  if (!secret.ok) return secret;
  if (auth.type === 'bearer') return { ok: true, value: { in: 'header', name: 'authorization', text: `Bearer ${secret.value}` } };
  return { ok: true, value: { in: auth.in, name: auth.in === 'header' ? auth.name.toLowerCase() : auth.name, text: secret.value } };
}

/**
 * Builds the request a step sends, from a validated config, the values its templates read, the headers auth forwards
 * and, for an upstream that signs in with OAuth2, the access token fetched for it.
 */
export function stepRequest(config: Config, step: Step, values: Values, credentials: Credentials = {}, token?: string): Built {
  const upstream = config.upstreams[step.upstream];
  if (upstream === undefined) return { ok: false, error: { code: 'missing_value', message: `unknown upstream "${step.upstream}"` } };

  if (upstream.pathSlashes === 'refuse') {
    const culprit = slashInPath(step.path, values);
    if (culprit !== undefined) return failed('path', `\${${culprit}} holds a / or \\, which this upstream refuses in a path`, 'invalid_value');
  }
  const path = renderPath(step.path, values);
  if (!path.ok) return failed('path', path.error);
  const url = new URL(upstream.baseUrl + path.value);
  for (const [key, value] of Object.entries(step.query ?? {})) {
    const text = typeof value === 'string' ? renderText(value, values) : { ok: true as const, value: String(value) };
    if (!text.ok) return failed(`query.${key}`, text.error);
    if (text.value !== undefined) url.searchParams.append(key, text.value);
  }

  const auth = authValue(upstream.auth, values, credentials, token);
  if (!auth.ok) return failed('auth', auth.error);
  if (auth.value?.in === 'header' && unsendable.test(auth.value.text)) {
    return failed('auth', "the value has a line break or NUL, which a header can't hold", 'invalid_value');
  }
  if (auth.value?.in === 'query') url.searchParams.set(auth.value.name, auth.value.text);

  const headers: { [name: string]: string } = { accept: step.parse === 'text' ? '*/*' : 'application/json' };
  for (const [where, written] of [['upstream headers', upstream.headers], ['headers', step.headers]] as const) {
    for (const [name, value] of Object.entries(written ?? {})) {
      const text = typeof value === 'string' ? renderText(value, values) : secretOf(value.secret, values);
      if (!text.ok) return failed(`${where}.${name}`, text.error);
      if (text.value !== undefined && unsendable.test(text.value)) {
        return failed(`${where}.${name}`, "the value has a line break or NUL, which a header can't hold", 'invalid_value');
      }
      if (text.value !== undefined) headers[name.toLowerCase()] = text.value;
    }
  }

  if (auth.value?.in === 'header') headers[auth.value.name] = auth.value.text;

  const body = step.body === undefined ? { ok: true as const, value: undefined } : renderJson(step.body, values);
  if (!body.ok) return failed('body', body.error);
  if (body.value === undefined) return { ok: true, value: { method: step.method, url: url.href, headers } };
  headers['content-type'] ??= 'application/json';
  return { ok: true, value: { method: step.method, url: url.href, headers, body: JSON.stringify(body.value) } };
}

function failed(where: string, error: string, code: BuildError['code'] = 'missing_value'): Built {
  return { ok: false, error: { code, message: `${where}: ${error}` } };
}
