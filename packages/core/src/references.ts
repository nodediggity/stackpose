import type { Method, Route } from './config.ts';
import type { Path, Problem } from './problems.ts';
import type { Json } from './schema.ts';
import { closest, listed } from './suggest.ts';
import { parseTemplate, type Reference } from './template.ts';

/** What a template may read where it is written. A part left out can't be read there. */
type Place = {
  readonly steps?: readonly string[];
  readonly route?: { readonly path: string; readonly method: Method };
  readonly env: boolean;
  readonly forwarded: readonly string[];
};

type Found = Omit<Problem, 'path'> | undefined;

export function checkUpstreamTemplates(
  headers: { readonly [name: string]: string } | undefined,
  forwarded: readonly string[],
  at: Path,
  problems: Problem[],
): void {
  for (const [key, value] of Object.entries(headers ?? {})) {
    checkTemplate(value, [...at, 'headers', key], { env: true, forwarded }, problems);
  }
}

export function checkRouteTemplates(route: Route, forwarded: readonly string[], at: Path, problems: Problem[]): void {
  const outside: Place = { steps: Object.keys(route.steps), route, env: false, forwarded };
  const inHeaders: Place = { ...outside, env: true };
  for (const [name, step] of Object.entries(route.steps)) {
    const stepAt = [...at, 'steps', name];
    checkTemplate(step.path, [...stepAt, 'path'], outside, problems);
    checkDotSegments(step.path, [...stepAt, 'path'], problems);
    for (const [key, value] of Object.entries(step.query ?? {})) {
      if (typeof value === 'string') checkTemplate(value, [...stepAt, 'query', key], outside, problems);
    }
    for (const [key, value] of Object.entries(step.headers ?? {})) {
      checkTemplate(value, [...stepAt, 'headers', key], inHeaders, problems);
    }
    if (step.body !== undefined) checkJson(step.body, [...stepAt, 'body'], outside, problems);
  }
}

function checkDotSegments(text: string, at: Path, problems: Problem[]): void {
  const parsed = parseTemplate(text);
  if (!parsed.ok) return;
  // A reference's value is checked when it's rendered; here only the text written around it counts.
  const written = parsed.template.map((part) => (typeof part === 'string' ? part : '\0')).join('');
  const beforeQuery = written.split(/[?#]/, 1)[0] ?? '';
  const dots = beforeQuery.split('/').some((segment) => /^(\.|%2e){1,2}$/i.test(segment));
  if (dots) problems.push({ path: at, message: 'has a "." or ".." segment', hint: 'write the path the upstream should receive, such as /users/me' });
}

function checkJson(value: Json, at: Path, place: Place, problems: Problem[]): void {
  if (typeof value === 'string') checkTemplate(value, at, place, problems);
  else if (Array.isArray(value)) value.forEach((item, index) => checkJson(item, [...at, index], place, problems));
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) checkJson(item, [...at, key], place, problems);
  }
}

function checkTemplate(text: string, at: Path, place: Place, problems: Problem[]): void {
  const parsed = parseTemplate(text);
  if (!parsed.ok) {
    for (const problem of parsed.problems) problems.push({ ...problem, path: at });
    return;
  }
  for (const part of parsed.template) {
    if (typeof part === 'string') continue;
    const problem = checkReference(part, place);
    if (problem) problems.push({ path: at, ...problem });
  }
}

function checkReference(reference: Reference, place: Place): Found {
  if (reference.root === 'request') return checkRequest(reference, place);
  if (reference.root === 'env') return checkEnv(reference, place);
  return checkStep(reference, place);
}

const notInUpstream = (reference: Reference): Found => ({
  message: `\${${reference.text}} can't be read in an upstream's headers`,
  hint: "they apply to every route, so they read only env and request.headers; use a step's headers for the rest",
});

function checkStep(reference: Reference, place: Place): Found {
  if (place.steps === undefined) return notInUpstream(reference);
  if (place.steps.includes(reference.root)) return undefined;
  const suggestion = closest(reference.root, place.steps);
  return {
    message: `\${${reference.text}} refers to unknown step "${reference.root}"`,
    hint: suggestion === undefined ? `the steps in this route are ${listed(place.steps)}` : `did you mean "${suggestion}"?`,
  };
}

function checkEnv(reference: Reference, place: Place): Found {
  if (!place.env) {
    return { message: `\${${reference.text}} can only be read in headers`, hint: 'secrets go in headers, so they never appear in URLs, queries or bodies' };
  }
  if (!oneName(reference.path)) return { message: `\${${reference.text}} must name one variable`, hint: 'such as ${env.API_KEY}' };
  return undefined;
}

const named = {
  params: { what: 'route parameter', example: '${request.params.id}' },
  query: { what: 'query parameter', example: '${request.query.id}' },
  headers: { what: 'header', example: '${request.headers.authorization}' },
} as const;

function checkRequest(reference: Reference, place: Place): Found {
  const [part, ...rest] = reference.path;
  const parts = 'expected request.params, request.query, request.headers or request.body';
  if (part === undefined) return { message: `\${${reference.text}} must name a part of the request`, hint: parts };
  if (part === 'body') {
    if (place.route === undefined) return notInUpstream(reference);
    const { method } = place.route;
    if (method === 'GET' || method === 'HEAD') {
      return { message: `\${${reference.text}} can't be read in a ${method} route`, hint: `${method} requests have no body` };
    }
    return undefined;
  }
  if (part !== 'params' && part !== 'query' && part !== 'headers') {
    return { message: `\${${reference.text}} reads an unknown part of the request`, hint: parts };
  }
  if (!oneName(rest)) return { message: `\${${reference.text}} must name one ${named[part].what}`, hint: `such as ${named[part].example}` };
  if (part === 'headers') return checkHeader(reference, rest[0] as string, place.forwarded);
  if (place.route === undefined) return notInUpstream(reference);
  if (part === 'params') return checkParam(reference, rest[0] as string, place.route.path);
  return undefined;
}

function checkParam(reference: Reference, name: string, routePath: string): Found {
  const params = [...routePath.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1] as string);
  if (params.includes(name)) return undefined;
  return {
    message: `\${${reference.text}} needs :${name} in the route's path`,
    hint: params.length === 0 ? `the route's path, ${routePath}, has no parameters` : `the route's parameters are ${listed(params)}`,
  };
}

function checkHeader(reference: Reference, name: string, forwarded: readonly string[]): Found {
  const lower = name.toLowerCase();
  if (forwarded.includes(lower)) return undefined;
  return { message: `\${${reference.text}} reads a header not in forwardHeaders`, hint: `add "${lower}" to forwardHeaders` };
}

function oneName(path: readonly (string | number)[]): boolean {
  return path.length === 1 && typeof path[0] === 'string';
}
