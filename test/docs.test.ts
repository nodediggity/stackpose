import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { validateConfig } from '@stackpose/core';
import { help } from 'stackpose';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/** Every Markdown file in the repository, as git knows it, tracked or new. */
const markdown = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.md'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter((file) => file && existsSync(join(root, file)));

/** The page with its fenced code blocks taken out, so a link inside an example isn't checked. */
const prose = (text: string) => text.replace(/^```[\s\S]*?^```/gm, '');

/** Every link target in a page, from `[text](target)` and `<img src>` / `srcset`. */
function links(text: string): string[] {
  const body = prose(text);
  return [
    ...[...body.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]!),
    ...[...body.matchAll(/\s(?:src|srcset)="([^"]+)"/g)].map((match) => match[1]!),
  ];
}

/** The anchors GitHub makes for a page's headings. */
function anchors(text: string): Set<string> {
  const seen = new Map<string, number>();
  const made = new Set<string>();
  for (const [, heading] of prose(text).matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const slug = heading!
      .toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    made.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return made;
}

test('there are Markdown files to check', () => {
  assert.ok(markdown.includes('README.md') && markdown.includes('CONTRIBUTING.md'), markdown.join(', '));
});

test('every link within the repository leads to a file, and every #anchor to a heading', () => {
  const broken: string[] = [];
  for (const file of markdown) {
    for (const target of links(read(file)).filter((link) => !/^(https?:|mailto:)/.test(link))) {
      const [path, anchor] = target.split('#') as [string, string | undefined];
      const to = path === '' ? file : normalize(join(dirname(file), path));
      if (!existsSync(join(root, to))) broken.push(`${file}: ${target}`);
      else if (anchor && to.endsWith('.md') && !anchors(read(to)).has(anchor)) broken.push(`${file}: ${target} (no such heading)`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every full link into this repository, as npm pages and the site need, leads to a file and heading on main', () => {
  const prefix = /^https:\/\/github\.com\/nodediggity\/stackpose\/(?:blob|tree)\/main\/([^#)]*)(?:#(.*))?$/;
  const broken: string[] = [];
  let checked = 0;
  const pages = [...markdown.map((file) => [file, links(read(file))] as const), ['site/index.html', [...read('site/index.html').matchAll(/href="([^"]+)"/g)].map((match) => match[1]!)] as const];
  for (const [file, targets] of pages) {
    for (const target of targets) {
      const match = prefix.exec(target);
      if (!match) continue;
      checked += 1;
      const [, path, anchor] = match as unknown as [string, string, string | undefined];
      if (!existsSync(join(root, path))) broken.push(`${file}: ${target}`);
      else if (anchor && path.endsWith('.md') && !anchors(read(path)).has(anchor)) broken.push(`${file}: ${target} (no such heading)`);
    }
  }
  assert.deepEqual(broken, []);
  assert.ok(checked > 0, 'no full links checked');
});

test('every whole config in the docs passes the validator', () => {
  let checked = 0;
  for (const file of markdown) {
    for (const [, yaml] of read(file).matchAll(/^```ya?ml\n([\s\S]*?)^```/gm)) {
      if (!/^version: 1$/m.test(yaml!)) continue;
      const result = validateConfig(parse(yaml!));
      assert.ok(result.ok, `${file}: ${result.ok ? '' : JSON.stringify(result.problems)}`);
      checked += 1;
    }
  }
  assert.ok(checked > 0, 'no whole config in the docs');
});

test('every stackpose command the docs show is a real one', () => {
  const commands = new Set([...help.matchAll(/^ {2}stackpose ([a-z]+)/gm)].map((match) => match[1]!));
  const shown = new Set<string>();
  for (const file of markdown) {
    const text = read(file);
    const lines = [
      ...[...text.matchAll(/^```(\w*)\n([\s\S]*?)^```/gm)]
        .filter((match) => ['sh', 'bash', 'shell'].includes(match[1]!))
        .flatMap((match) => match[2]!.split('\n')),
      ...[...prose(text).matchAll(/`([^`\n]+)`/g)].map((match) => match[1]!),
    ];
    for (const line of lines) {
      const command = /^\s*(?:\$ )?(?:npx )?stackpose ([a-z][a-z-]*)/.exec(line)?.[1];
      if (!command) continue;
      assert.ok(commands.has(command), `${file}: stackpose ${command}`);
      shown.add(command);
    }
  }
  assert.deepEqual([...shown].sort(), [...commands].sort(), 'the docs show every command');
});

test('the docs write list items as [0], one style throughout, though .0 reads an item too', () => {
  // Release notes describe a change, and may name the reference it was about.
  for (const file of markdown.filter((file) => !file.startsWith('release-notes/'))) {
    for (const [reference] of read(file).matchAll(/\$\{?[A-Za-z_][\w.[\]]*\.\d+\b/g)) assert.fail(`${file}: ${reference}`);
  }
});

test('every page in docs/ is listed in the README or in CONTRIBUTING', () => {
  const pages = existsSync(join(root, 'docs'))
    ? readdirSync(join(root, 'docs'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.md')).map((file) => `docs/${file}`)
    : [];
  const listed = new Set([...links(read('README.md')), ...links(read('CONTRIBUTING.md'))]);
  for (const page of pages) assert.ok(listed.has(page), page);
});

test("each docs list entry is a link, a colon and what's on the page, and the README lists what the index does", () => {
  const entries = (text: string) => text.split('\n').filter((line) => line.startsWith('- '));
  const section = (text: string, heading: string) => text.split(/^## /m).find((part) => part.startsWith(`${heading}\n`)) ?? '';
  const index = read('docs/README.md');
  const lists = [section(read('README.md'), 'Documentation'), ...['Using stackpose', 'The packages', 'Working on stackpose'].map((heading) => section(index, heading))];
  for (const list of lists) {
    assert.ok(entries(list).length > 0, list.slice(0, 40));
    for (const line of entries(list)) assert.match(line, /^- \[[^\]]+\]\([^)\s]+\): [a-z`][^[]*\.$/, line);
  }
  const pages = (list: string) => entries(list).map((line) => line.replace('](docs/', ']('));
  assert.deepEqual(pages(lists[0]!), entries(lists[1]!));
});

test('the README opens with its badges, tagline and picture, as brim does', () => {
  const readme = read('README.md');
  const [title, , ...rest] = readme.split('\n');
  assert.equal(title, '# stackpose');
  const badges = rest.slice(0, rest.indexOf(''));
  const targets = badges.map((line) => /\]\(([^)]+)\)$/.exec(line)?.[1]);
  assert.deepEqual(targets, [
    'https://github.com/nodediggity/stackpose/actions/workflows/ci.yml',
    'https://www.npmjs.com/package/stackpose',
    '#requirements',
    'https://stackpose.com',
    'LICENSE',
  ]);
  for (const line of badges) assert.match(line, /^\[!\[[^\]]+\]\(https:\/\/img\.shields\.io\/[^)]+style=flat-square[^)]*\)\]/, line);
  assert.match(readme, /^> A backend-for-frontend you configure in YAML, running on the edge\.$/m);
  assert.match(readme, /srcset="docs\/images\/one-call-dark\.svg"/);
  assert.match(readme, /src="docs\/images\/one-call-light\.svg" alt="[^"]{40,}"/);
});

test("every key of every upstream auth kind in the schema is named in upstream-auth.md, in its text or an example", () => {
  const schema = JSON.parse(read('packages/core/schema/stackpose.schema.json'));
  const kinds = schema.properties.upstreams.additionalProperties.properties.auth.oneOf as { properties: Record<string, { const?: string }> }[];
  const page = read('docs/upstream-auth.md');
  const missing = kinds.flatMap((kind) => Object.keys(kind.properties).filter((key) => !page.includes(`\`${key}\``) && !new RegExp(`\\b${key}: `).test(page)).map((key) => `${kind.properties['type']?.const}: ${key}`));
  assert.deepEqual(missing, []);
});
