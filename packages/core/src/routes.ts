import { methods, type Method, type Route } from './config.ts';

/** What a request's method and path find among a config's routes. */
export type RouteMatch =
  | { readonly kind: 'route'; readonly route: Route; readonly params: { readonly [name: string]: string } }
  | { readonly kind: 'method_not_allowed'; readonly allow: readonly Method[] }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'invalid_path' };

export type RouteTable = { match(method: string, pathname: string): RouteMatch };

type Compiled = {
  readonly route: Route;
  /** Each segment's literal text, or undefined for a parameter. */
  readonly literals: readonly (string | undefined)[];
  readonly names: readonly string[];
};

/**
 * Matches requests to routes. Where two routes could match, the one with a literal segment at
 * the first place they differ wins, so the order routes are written in never matters.
 */
export function routeTable(routes: readonly Route[]): RouteTable {
  const compiled = routes.map(compile).sort(bySpecificity);
  return {
    match(method, pathname) {
      const segments = split(pathname);
      const fits = compiled.filter((entry) => fitsPath(entry, segments));
      if (fits.length === 0) return { kind: 'not_found' };
      const chosen = fits.find((entry) => entry.route.method === method) ?? (method === 'HEAD' ? fits.find((entry) => entry.route.method === 'GET') : undefined);
      if (chosen === undefined) {
        const found = new Set<Method>(fits.map((entry) => entry.route.method));
        if (found.has('GET')) found.add('HEAD');
        return { kind: 'method_not_allowed', allow: methods.filter((each) => found.has(each)) };
      }
      const params: Record<string, string> = {};
      let index = 0;
      for (const [position, literal] of chosen.literals.entries()) {
        if (literal !== undefined) continue;
        try {
          params[chosen.names[index] as string] = decodeURIComponent(segments[position] as string);
        } catch {
          return { kind: 'invalid_path' };
        }
        index += 1;
      }
      return { kind: 'route', route: chosen.route, params: Object.freeze(params) };
    },
  };
}

function compile(route: Route): Compiled {
  const segments = split(route.path);
  return {
    route,
    literals: segments.map((segment) => (segment.startsWith(':') ? undefined : segment)),
    names: segments.filter((segment) => segment.startsWith(':')).map((segment) => segment.slice(1)),
  };
}

/** A path's segments, ignoring one trailing slash. `/` has none. */
function split(pathname: string): string[] {
  const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return trimmed === '/' ? [] : trimmed.slice(1).split('/');
}

function fitsPath(entry: Compiled, segments: readonly string[]): boolean {
  return entry.literals.length === segments.length && entry.literals.every((literal, index) => (literal === undefined ? segments[index] !== '' : literal === segments[index]));
}

function bySpecificity(a: Compiled, b: Compiled): number {
  const length = Math.min(a.literals.length, b.literals.length);
  for (let index = 0; index < length; index += 1) {
    const aLiteral = a.literals[index] !== undefined;
    const bLiteral = b.literals[index] !== undefined;
    if (aLiteral !== bLiteral) return aLiteral ? -1 : 1;
  }
  // Only paths with as many segments compete; ordering by length keeps the sort consistent.
  return a.literals.length - b.literals.length;
}
