import type { RouteSteps, Step } from './config.ts';
import type { Json } from './schema.ts';
import { parseTemplate } from './template.ts';

export type Dependencies = { readonly [step: string]: readonly string[] };

/** Validated routes are frozen, so what they read never changes and is worked out once. */
const workedOut = new WeakMap<RouteSteps, Dependencies>();

/** The steps each step reads, in the order the route writes them. Reads a validated route. */
export function dependencies(route: RouteSteps): Dependencies {
  const known = workedOut.get(route);
  if (known !== undefined) return known;
  const names = Object.keys(route.steps);
  const found: Dependencies = Object.freeze(
    Object.fromEntries(
      Object.entries(route.steps).map(([name, step]) => {
        const read = new Set(readsOf(step));
        return [name, Object.freeze(names.filter((other) => read.has(other)))];
      }),
    ),
  );
  workedOut.set(route, found);
  return found;
}

function* readsOf(step: Step): Generator<string> {
  yield* roots(step.path);
  for (const value of Object.values(step.query ?? {})) if (typeof value === 'string') yield* roots(value);
  for (const value of Object.values(step.headers ?? {})) if (typeof value === 'string') yield* roots(value);
  if (step.body !== undefined) yield* jsonRoots(step.body);
}

function* jsonRoots(value: Json): Generator<string> {
  if (typeof value === 'string') yield* roots(value);
  // Object.values reads a list's items too.
  else if (typeof value === 'object' && value !== null) for (const item of Object.values(value)) yield* jsonRoots(item);
}

function* roots(text: string): Generator<string> {
  const parsed = parseTemplate(text);
  if (!parsed.ok) return;
  for (const part of parsed.template) if (typeof part !== 'string') yield part.root;
}

/**
 * The loops among a route's steps, one for each group of steps that read each other,
 * each starting and ending at the group's first step in written order.
 */
export function loops(route: RouteSteps): readonly (readonly string[])[] {
  const reads = dependencies(route);
  const found: string[][] = [];
  const inLoop = new Set<string>();
  for (const start of Object.keys(reads)) {
    if (inLoop.has(start)) continue;
    const loop = shortestWayBack(start, reads);
    if (loop === undefined) continue;
    found.push(loop);
    for (const name of Object.keys(reads)) if (reaches(start, name, reads) && reaches(name, start, reads)) inLoop.add(name);
  }
  return found;
}

function shortestWayBack(start: string, reads: Dependencies): string[] | undefined {
  const cameFrom = new Map<string, string>();
  const queue = [start];
  for (const name of queue) {
    for (const next of reads[name] ?? []) {
      if (next === start) {
        const between: string[] = [];
        for (let at = name; at !== start; at = cameFrom.get(at) ?? start) between.unshift(at);
        return [start, ...between, start];
      }
      if (!cameFrom.has(next)) {
        cameFrom.set(next, name);
        queue.push(next);
      }
    }
  }
  return undefined;
}

function reaches(from: string, to: string, reads: Dependencies): boolean {
  const seen = new Set([from]);
  const queue = [from];
  for (const name of queue) {
    for (const next of reads[name] ?? []) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}
