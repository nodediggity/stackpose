import { isAlias, isScalar, LineCounter, parseDocument, visit, type Node } from 'yaml';

/** A place in the file, counted from 1. */
export type Position = { readonly line: number; readonly column: number };

export type YamlProblem = { readonly position: Position; readonly message: string };

export type ParsedYaml =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly problems: readonly YamlProblem[] };

// The parser's messages for these name its own API, or would repeat ours.
const messages: { readonly [code: string]: string } = {
  MULTIPLE_DOCS: 'holds more than one document',
  TAG_RESOLVE_FAILED: "tags aren't allowed",
};

const options = {
  version: '1.2',
  schema: 'core',
  merge: false,
  uniqueKeys: false,
  prettyErrors: false,
} as const;

/**
 * Reads one YAML 1.2 document into plain values. Anything that would make a
 * value hard to find again by its line is refused: anchors and aliases, merge
 * keys, tags, keys that aren't text, directives and a second document.
 */
export function parseYaml(text: string): ParsedYaml {
  const lines = new LineCounter();
  const document = parseDocument(text, { ...options, lineCounter: lines });
  const found: { offset: number; message: string }[] = [];
  const add = (offset: number, message: string) => {
    if (!found.some((f) => f.offset === offset && f.message === message)) found.push({ offset, message });
  };

  for (const error of [...document.errors, ...document.warnings]) {
    add(error.pos[0], messages[error.code] ?? error.message);
  }
  if (document.directives.yaml.explicit || Object.keys(document.directives.tags).length > 1) {
    add(0, "directives aren't allowed");
  }

  // A node's range starts after its anchor and tag, so look back for them.
  const properties = (node: Node) => {
    if (node.anchor) add(text.lastIndexOf(`&${node.anchor}`, start(node)), "anchors aren't allowed: write the value out");
    if (node.tag) add(tagStart(text, start(node)), "tags aren't allowed");
  };

  visit(document, {
    Alias(_, alias) {
      add(start(alias), "aliases aren't allowed: write the value out");
    },
    Scalar(_, scalar) {
      properties(scalar);
    },
    Seq(_, seq) {
      properties(seq);
    },
    Map(_, map) {
      properties(map);
      const seen = new Set<unknown>();
      for (const { key } of map.items) {
        if (!isScalar(key)) continue;
        const name = String(key.value);
        if (seen.has(name)) add(start(key), `duplicate key "${name}"`);
        seen.add(name);
      }
    },
    Pair(_, pair) {
      const key = pair.key;
      if (key === null || isAlias(key)) return;
      if (!isScalar(key)) add(start(key as Node), 'a key must be text or a number');
      else if (key.value === '<<' && key.type === 'PLAIN') add(start(key), "merge keys (<<) aren't allowed");
    },
  });

  if (found.length > 0) {
    const problems = found
      .sort((a, b) => a.offset - b.offset)
      .map(({ offset, message }) => {
        const { line, col } = lines.linePos(offset);
        return { position: { line, column: col }, message };
      });
    return { ok: false, problems };
  }
  return { ok: true, value: document.toJS() };
}

/** Where the tag before `offset` starts: `!t`, `!!str`, `!e!t` or `!<t>`. */
function tagStart(text: string, offset: number): number {
  let at = text.lastIndexOf('!', offset);
  while (at > 0 && !/[\s[{,]/.test(text[at - 1]!)) at -= 1;
  return at;
}

function start(node: { readonly range?: readonly number[] | null }): number {
  return node.range?.[0] ?? 0;
}
