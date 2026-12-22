import type { Route, Step } from './config.ts';
import type { Json } from './schema.ts';
import { parseTemplate } from './template.ts';

export type Dependencies = { readonly [step: string]: readonly string[] };

/** The steps each step reads, in the order the route writes them. Reads a validated route. */
export function dependencies(route: Route): Dependencies {
  const names = Object.keys(route.steps);
  return Object.fromEntries(
    Object.entries(route.steps).map(([name, step]) => {
      const read = new Set(readsOf(step));
      return [name, names.filter((other) => read.has(other))];
    }),
  );
}

function* readsOf(step: Step): Generator<string> {
  yield* roots(step.path);
  for (const value of Object.values(step.query ?? {})) if (typeof value === 'string') yield* roots(value);
  for (const value of Object.values(step.headers ?? {})) yield* roots(value);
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
