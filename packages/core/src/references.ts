import type { Route } from './config.ts';
import type { Path, Problem } from './problems.ts';
import type { Json } from './schema.ts';
import { closest, listed } from './suggest.ts';
import { parseTemplate, type Reference } from './template.ts';

type Place = {
  readonly steps: readonly string[];
};

export function checkRouteTemplates(route: Route, at: Path, problems: Problem[]): void {
  const place: Place = { steps: Object.keys(route.steps) };
  for (const [name, step] of Object.entries(route.steps)) {
    const stepAt = [...at, 'steps', name];
    checkTemplate(step.path, [...stepAt, 'path'], place, problems);
    for (const [key, value] of Object.entries(step.query ?? {})) {
      if (typeof value === 'string') checkTemplate(value, [...stepAt, 'query', key], place, problems);
    }
    for (const [key, value] of Object.entries(step.headers ?? {})) {
      checkTemplate(value, [...stepAt, 'headers', key], place, problems);
    }
    if (step.body !== undefined) checkJson(step.body, [...stepAt, 'body'], place, problems);
  }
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

function checkReference(reference: Reference, place: Place): Omit<Problem, 'path'> | undefined {
  const { root } = reference;
  if (root === 'request' || root === 'env' || place.steps.includes(root)) return undefined;
  const suggestion = closest(root, place.steps);
  return {
    message: `\${${reference.text}} refers to unknown step "${root}"`,
    hint: suggestion === undefined ? `the steps in this route are ${listed(place.steps)}` : `did you mean "${suggestion}"?`,
  };
}
