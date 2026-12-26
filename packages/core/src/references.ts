import type { Method, RouteSteps } from './config.ts';

/**
 * A route's steps, with the route's path and method, which templates can read. `claimsRefused`, when set, says how to
 * let the route read `request.claims`, which it can't: it checks no token.
 */
type Checked = RouteSteps & { readonly path: string; readonly method: Method; readonly claimsRefused?: string };
import type { Path, Problem } from './problems.ts';
import type { Json } from './schema.ts';
import { functionIn, shapingFunctions, type ShapingFunction } from './shape.ts';
import { closest, listed } from './suggest.ts';
import { parseTemplate, readReference, type Reference } from './template.ts';

/** What a template may read where it is written. A part left out can't be read there. */
type Place = {
  readonly steps?: readonly string[];
  /** The steps read as text, which have no fields. */
  readonly text?: readonly string[];
  readonly route?: { readonly path: string; readonly method: Method; readonly claimsRefused?: string };
  readonly env: boolean;
  readonly forwarded: readonly string[];
};

type Found = Omit<Problem, 'path'> | undefined;

export function checkUpstreamTemplates(
  headers: { readonly [name: string]: string | { readonly secret: string } } | undefined,
  forwarded: readonly string[],
  at: Path,
  problems: Problem[],
): void {
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (typeof value === 'string') checkTemplate(value, [...at, 'headers', key], { env: true, forwarded }, problems);
  }
}

export function checkRouteTemplates(route: Checked, forwarded: readonly string[], at: Path, problems: Problem[]): void {
  const outside: Place = { steps: Object.keys(route.steps), text: textSteps(route), route, env: false, forwarded };
  const inHeaders: Place = { ...outside, env: true };
  for (const [name, step] of Object.entries(route.steps)) {
    const stepAt = [...at, 'steps', name];
    checkTemplate(step.path, [...stepAt, 'path'], outside, problems);
    checkDotSegments(step.path, [...stepAt, 'path'], problems);
    for (const [key, value] of Object.entries(step.query ?? {})) {
      if (typeof value === 'string') checkTemplate(value, [...stepAt, 'query', key], outside, problems);
    }
    for (const [key, value] of Object.entries(step.headers ?? {})) {
      if (typeof value === 'string') checkTemplate(value, [...stepAt, 'headers', key], inHeaders, problems);
    }
    if (step.body !== undefined) checkJson(step.body, [...stepAt, 'body'], outside, problems);
  }
  checkRespond(route.respond, [...at, 'respond'], route, false, problems);
}

/**
 * The claims a route's steps and `respond` read, by their top-level name: each `${request.claims.*}` in a step's path,
 * query, headers or body, and each `$request.claims.*` in `respond`. A cache keeps a route's answer apart by their values.
 */
export function requestClaimsRead(route: RouteSteps): string[] {
  return requestRead(route, 'claims');
}

/** The request headers that `${request.headers.*}` reads in these values, at any depth, in lower case. */
export function requestHeadersRead(values: readonly unknown[]): string[] {
  const found: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      const parsed = parseTemplate(value);
      if (!parsed.ok) return;
      for (const part of parsed.template) {
        if (typeof part === 'string' || part.root !== 'request' || part.path[0] !== 'headers') continue;
        const name = part.path[1];
        if (typeof name === 'string') found.push(name.toLowerCase());
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach(visit);
  };
  values.forEach(visit);
  return found;
}

/**
 * The query parameters a route's steps and `respond` can read: each `${request.query.*}` in a step's path, query,
 * headers or body, and each `$request.query.*` in `respond`. Nothing else reads the query: upstream headers can't, and
 * a step's `default` is never rendered. A cache keeps a route's answer apart only by these, so a parameter no one reads
 * can't split or skip the cache.
 */
export function requestQueryRead(route: RouteSteps): string[] {
  return requestRead(route, 'query');
}

function requestRead(route: RouteSteps, part: 'query' | 'claims'): string[] {
  const found = new Set<string>();
  const add = (reference: Reference | undefined): void => {
    if (reference?.root === 'request' && reference.path[0] === part && typeof reference.path[1] === 'string') found.add(reference.path[1]);
  };
  const strings = (value: unknown, each: (text: string) => void): void => {
    if (typeof value === 'string') each(value);
    else if (Array.isArray(value)) value.forEach((item) => strings(item, each));
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach((item) => strings(item, each));
  };
  const template = (text: string): void => {
    const parsed = parseTemplate(text);
    if (parsed.ok) for (const part of parsed.template) if (typeof part !== 'string') add(part);
  };
  for (const step of Object.values(route.steps)) strings([step.path, step.query, step.headers, step.body], template);
  strings(route.respond, (text) => {
    if (text.startsWith('$') && !text.startsWith('$$') && !text.startsWith('$.')) add(readReference(text.slice(1)));
  });
  return [...found];
}

function textSteps(route: Checked): string[] {
  return Object.entries(route.steps).flatMap(([name, step]) => (step.parse === 'text' ? [name] : []));
}

const dollarKeys = 'keys starting with $ are kept for $map and the functions; write $$ for a literal $';
const knownDollarKeys = ['$map', ...Object.keys(shapingFunctions)];

function checkRespond(node: Json, at: Path, route: Checked, inItem: boolean, problems: Problem[]): void {
  if (typeof node === 'string') {
    const problem = checkRespondText(node, route, inItem);
    if (problem) problems.push({ path: at, ...problem });
  } else if (Array.isArray(node)) node.forEach((item, index) => checkRespond(item, [...at, index], route, inItem, problems));
  else if (typeof node === 'object' && node !== null) {
    const map = node as { readonly [key: string]: Json };
    if (Object.hasOwn(map, '$map')) return checkMap(map, at, route, inItem, problems);
    const name = functionIn(map);
    if (name !== undefined) return checkFunction(name, map, at, route, inItem, problems);
    for (const [key, item] of Object.entries(map)) {
      if (key.startsWith('$') && !key.startsWith('$$')) problems.push({ path: [...at, key], ...checkDollarKey(key) });
      checkRespond(item, [...at, key], route, inItem, problems);
    }
  }
}

function checkDollarKey(key: string): Omit<Problem, 'path'> {
  const suggestion = closest(key, knownDollarKeys);
  return { message: 'is not a known key', hint: suggestion === undefined ? dollarKeys : `did you mean "${suggestion}"?` };
}

type RespondMap = { readonly [key: string]: Json };

function checkFunction(name: ShapingFunction, map: RespondMap, at: Path, route: Checked, inItem: boolean, problems: Problem[]): void {
  const extra = shapingFunctions[name];
  for (const key of Object.keys(map)) {
    if (key === name || extra.includes(key)) continue;
    const suggestion = closest(key, extra);
    const takes = extra.length === 0 ? `${name} takes only ${name}` : `${name} takes ${name} and ${listed(extra)}`;
    problems.push({ path: [...at, key], message: 'is not a known key', hint: suggestion === undefined ? takes : `did you mean "${suggestion}"?` });
  }
  checkRespond(map[name] ?? null, [...at, name], route, inItem, problems);
  if (name === '$filter') checkWhere(map.where, [...at, 'where'], problems);
  if (name === '$minor' && Object.hasOwn(map, 'places')) {
    const places = map.places;
    if (typeof places !== 'number' || !Number.isInteger(places) || places < 0 || places > 4) {
      problems.push({ path: [...at, 'places'], message: 'must be a whole number from 0 to 4' });
    }
  }
}

function checkWhere(where: Json | undefined, at: Path, problems: Problem[]): void {
  const example = 'such as where: { read: false }';
  if (where === undefined) return void problems.push({ path: at, message: 'is required', hint: example });
  if (typeof where !== 'object' || where === null || Array.isArray(where)) return void problems.push({ path: at, message: 'must be a map', hint: example });
  const pairs = Object.entries(where);
  if (pairs.length === 0) return void problems.push({ path: at, message: 'needs at least one field', hint: example });
  for (const [key, value] of pairs) {
    if (readReference(key) === undefined) {
      problems.push({ path: [...at, key], message: 'is not a valid field path', hint: 'write names joined by dots, with [n] for a list item, as in author.verified' });
    } else if (typeof value === 'object' && value !== null) {
      problems.push({ path: [...at, key], message: 'must be a string, number, boolean or null' });
    } else if (typeof value === 'string' && value.startsWith('$')) {
      problems.push({ path: [...at, key], message: "can't read a $path", hint: 'where compares with values written as they are' });
    }
  }
}

function checkMap(map: RespondMap, at: Path, route: Checked, inItem: boolean, problems: Problem[]): void {
  for (const key of Object.keys(map)) {
    if (key !== '$map' && key !== 'to') problems.push({ path: [...at, key], message: 'is not a known key', hint: 'a $map takes only $map and to' });
  }
  const source = map.$map;
  if (typeof source !== 'string' || !source.startsWith('$') || source.startsWith('$$')) {
    problems.push({ path: [...at, '$map'], message: 'must be a $path', hint: 'such as $feed.items' });
  } else {
    const problem = checkRespondText(source, route, inItem);
    if (problem) problems.push({ path: [...at, '$map'], ...problem });
  }
  if (map.to === undefined) problems.push({ path: [...at, 'to'], message: 'is required', hint: 'to shapes each item, such as to: { id: $.id }' });
  else checkRespond(map.to, [...at, 'to'], route, true, problems);
}

function checkRespondText(text: string, route: Checked, inItem: boolean): Found {
  if (text.startsWith('$$')) return undefined;
  if (text.includes('${')) return { message: "can't use ${...}", hint: 'respond reads $paths such as $user.name; ${...} is for requests' };
  if (!text.startsWith('$')) return undefined;
  if (text === '$' || text.startsWith('$.')) {
    if (!inItem) return { message: `${text} can only be read inside a $map's to`, hint: '$ is the current item of a $map, read in its to' };
    return text === '$' || readReference(text.slice(2)) ? undefined : malformed(text);
  }
  const reference = readReference(text.slice(1));
  return reference ? checkRespondReference(reference, text, route) : malformed(text);
}

function malformed(text: string): Found {
  return { message: `${text} is not a valid reference`, hint: 'write names joined by dots, with [n] for a list item, as in $feed.items[0].id' };
}

function checkRespondReference(reference: Reference, shown: string, route: Checked): Found {
  if (reference.root === 'env') return { message: `${shown} can't be read in respond`, hint: 'the response goes to the app, so it never carries secrets' };
  if (reference.root !== 'request') return checkStep(reference, shown, { steps: Object.keys(route.steps), text: textSteps(route) }, `$${reference.root}`);
  const [part, ...rest] = reference.path;
  const parts = 'expected request.params or request.query';
  if (part === undefined) return { message: `${shown} must name a part of the request`, hint: parts };
  if (part === 'headers') return { message: `${shown} can't be read in respond`, hint: "the response goes to the app, so it never carries the caller's credentials" };
  if (part === 'body') return { message: `${shown} can't be read in respond`, hint: 'respond returns what the upstreams said, from the steps' };
  if (part === 'claims') return checkClaims(shown, rest, route.claimsRefused, '$request.claims.sub');
  if (part !== 'params' && part !== 'query') return { message: `${shown} reads an unknown part of the request`, hint: parts };
  if (!oneName(rest)) return { message: `${shown} must name one ${named[part].what}`, hint: `such as $${named[part].example.slice(2, -1)}` };
  return part === 'params' ? checkParam(shown, rest[0] as string, route.path) : undefined;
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
  const shown = `\${${reference.text}}`;
  if (reference.root === 'request') return checkRequest(reference, shown, place);
  if (reference.root === 'env') return checkEnv(reference, shown, place);
  return checkStep(reference, shown, place);
}

const notInUpstream = (shown: string): Found => ({
  message: `${shown} can't be read in an upstream's headers`,
  hint: "they apply to every route, so they read only env and request.headers; use a step's headers for the rest",
});

function checkStep(reference: Reference, shown: string, place: Pick<Place, 'steps' | 'text'>, whole = `\${${reference.root}}`): Found {
  if (place.steps === undefined) return notInUpstream(shown);
  if (place.steps.includes(reference.root)) {
    if (reference.path.length === 0 || !place.text?.includes(reference.root)) return undefined;
    return { message: `${shown} reads a field of ${reference.root}, which is read as text`, hint: `read the whole step as ${whole}, or remove parse: text` };
  }
  const suggestion = closest(reference.root, place.steps);
  return {
    message: `${shown} refers to unknown step "${reference.root}"`,
    hint: suggestion === undefined ? `the steps in this route are ${listed(place.steps)}` : `did you mean "${suggestion}"?`,
  };
}

function checkEnv(reference: Reference, shown: string, place: Place): Found {
  if (!place.env) {
    return { message: `${shown} can only be read in headers`, hint: 'secrets go in headers, so they never appear in URLs, queries or bodies' };
  }
  if (!oneName(reference.path)) return { message: `${shown} must name one variable`, hint: 'such as ${env.API_KEY}' };
  return undefined;
}

const named = {
  params: { what: 'route parameter', example: '${request.params.id}' },
  query: { what: 'query parameter', example: '${request.query.id}' },
  headers: { what: 'header', example: '${request.headers.authorization}' },
} as const;

function checkRequest(reference: Reference, shown: string, place: Place): Found {
  const [part, ...rest] = reference.path;
  const parts = 'expected request.params, request.query, request.headers or request.body';
  if (part === undefined) return { message: `${shown} must name a part of the request`, hint: parts };
  if (part === 'body') {
    if (place.route === undefined) return notInUpstream(shown);
    const { method } = place.route;
    if (method === 'GET' || method === 'HEAD') {
      return { message: `${shown} can't be read in a ${method} route`, hint: `${method} requests have no body` };
    }
    return undefined;
  }
  if (part === 'claims') return place.route === undefined ? notInUpstream(shown) : checkClaims(shown, rest, place.route.claimsRefused, '${request.claims.sub}');
  if (part !== 'params' && part !== 'query' && part !== 'headers') {
    return { message: `${shown} reads an unknown part of the request`, hint: parts };
  }
  if (!oneName(rest)) return { message: `${shown} must name one ${named[part].what}`, hint: `such as ${named[part].example}` };
  if (part === 'headers') return checkHeader(shown, rest[0] as string, place.forwarded);
  if (place.route === undefined) return notInUpstream(shown);
  if (part === 'params') return checkParam(shown, rest[0] as string, place.route.path);
  return undefined;
}

/** A claim of the app's token: any path under `request.claims`, on a route that checks a token. */
function checkClaims(shown: string, path: readonly (string | number)[], refused: string | undefined, example: string): Found {
  if (path.length === 0 || typeof path[0] !== 'string') return { message: `${shown} must name a claim`, hint: `such as ${example}` };
  if (refused !== undefined) return { message: `${shown} needs the route to check a token`, hint: refused };
  return undefined;
}

function checkParam(shown: string, name: string, routePath: string): Found {
  const params = [...routePath.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1] as string);
  if (params.includes(name)) return undefined;
  return {
    message: `${shown} needs :${name} in the route's path`,
    hint: params.length === 0 ? `the route's path, ${routePath}, has no parameters` : `the route's parameters are ${listed(params)}`,
  };
}

function checkHeader(shown: string, name: string, forwarded: readonly string[]): Found {
  const lower = name.toLowerCase();
  if (forwarded.includes(lower)) return undefined;
  return { message: `${shown} reads a header not in forwardHeaders`, hint: `add "${lower}" to forwardHeaders` };
}

function oneName(path: readonly (string | number)[]): boolean {
  return path.length === 1 && typeof path[0] === 'string';
}
