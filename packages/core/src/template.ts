import type { Problem } from './problems.ts';

export type Reference = {
  readonly text: string;
  readonly root: string;
  readonly path: readonly (string | number)[];
};

export type Template = readonly (string | Reference)[];

export type TemplateResult =
  | { readonly ok: true; readonly template: Template }
  | { readonly ok: false; readonly problems: readonly Problem[] };

const expression = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+|\[\d+\])*$/;
const segment = /\.([A-Za-z0-9_-]+)|\[(\d+)\]/gy;

export function parseTemplate(text: string): TemplateResult {
  const template: (string | Reference)[] = [];
  const problems: Problem[] = [];
  let literal = '';
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('$${', i)) {
      literal += '${';
      i += 3;
    } else if (text.startsWith('${', i)) {
      const end = text.indexOf('}', i + 2);
      if (end === -1) {
        problems.push({ path: [], message: `${text.slice(i)} is not closed`, hint: 'add "}" after the reference' });
        break;
      }
      if (literal !== '') template.push(literal);
      literal = '';
      const reference = parseReference(text.slice(i + 2, end).trim(), problems);
      if (reference) template.push(reference);
      i = end + 1;
    } else {
      literal += text[i];
      i += 1;
    }
  }
  if (literal !== '') template.push(literal);
  return problems.length === 0
    ? { ok: true, template: Object.freeze(template) }
    : { ok: false, problems };
}

function parseReference(text: string, problems: Problem[]): Reference | undefined {
  if (text === '') {
    problems.push({
      path: [],
      message: '${} is an empty reference',
      hint: 'write a reference such as ${request.params.id}',
    });
    return undefined;
  }
  const reference = readReference(text);
  if (!reference) {
    problems.push({
      path: [],
      message: `\${${text}} is not a valid reference`,
      hint: 'write names joined by dots, with [n] for a list item, as in ${feed.items[0].id}',
    });
  }
  return reference;
}

/** Reads a path such as `feed.items[0].id`, or gives undefined if it isn't one. */
export function readReference(text: string): Reference | undefined {
  if (!expression.test(text)) return undefined;
  const root = /^[A-Za-z0-9_-]+/.exec(text)![0];
  const path: (string | number)[] = [];
  segment.lastIndex = root.length;
  for (let match = segment.exec(text); match; match = segment.exec(text)) {
    path.push(match[1] ?? Number(match[2]));
  }
  return Object.freeze({ text, root, path: Object.freeze(path) });
}
