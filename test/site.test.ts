import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';

const site = join(import.meta.dirname, '..', 'site');
const pages = ['index.html', '404.html'];
const read = (file: string) => readFileSync(join(site, file), 'utf8');

/** Every value of an attribute in a page, such as each `href`. */
function attributes(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map((match) => match[1]!);
}

/** The words a person reads: the page with its tags, scripts and styles taken out. */
function text(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;|&#\d+;/g, ' ');
}

function meta(html: string, key: string): string | undefined {
  const tag = html.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`));
  return tag?.[1];
}

test('the site is plain files: pages, one stylesheet and the favicon, with nothing to build', () => {
  for (const file of [...pages, 'assets/site.css', 'assets/favicon.svg']) assert.ok(existsSync(join(site, file)), file);
  const files = readdirSync(site, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  for (const file of files) {
    assert.match(file.name, /\.(html|css|svg|png)$/, relative(site, join(file.parentPath, file.name)));
  }
});

test('each page says its language, size, title and description', () => {
  for (const page of pages) {
    const html = read(page);
    assert.match(html, /^<!doctype html>\n<html lang="en">/, page);
    assert.match(html, /<meta charset="utf-8">/, page);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/, page);
    assert.match(html, /<title>[^<]*stackpose[^<]*<\/title>/, page);
    assert.ok(meta(html, 'description'), page);
    assert.match(html, /<link rel="icon" href="[^"]*assets\/favicon\.svg" type="image\/svg\+xml">/, page);
  }
});

test('the home page has its link preview tags', () => {
  const html = read('index.html');
  assert.match(meta(html, 'og:title') ?? '', /stackpose/);
  assert.ok(meta(html, 'og:description'));
  assert.equal(meta(html, 'og:url'), 'https://stackpose.dev/');
  assert.equal(meta(html, 'og:type'), 'website');
  assert.ok(meta(html, 'twitter:card'));
});

test('every link and asset inside the site is there, and every anchor has its target', () => {
  for (const page of pages) {
    const html = read(page);
    const ids = new Set(attributes(html, 'id'));
    for (const target of [...attributes(html, 'href'), ...attributes(html, 'src')]) {
      if (/^(https:|mailto:)/.test(target)) continue;
      const [path, anchor] = target.split('#') as [string, string | undefined];
      if (path === '') {
        assert.ok(ids.has(anchor ?? ''), `${page}: #${anchor} has no target`);
        continue;
      }
      const file = join(site, dirname(page), path.startsWith('/') ? path.slice(1) : path, path.endsWith('/') ? 'index.html' : '');
      assert.ok(existsSync(file), `${page}: ${target} isn't in the site`);
      if (anchor !== undefined && file.endsWith('.html')) assert.ok(new Set(attributes(readFileSync(file, 'utf8'), 'id')).has(anchor), `${page}: ${target}`);
    }
  }
});

test('nothing is loaded from another host: only links leave the site', () => {
  const css = read('assets/site.css');
  assert.doesNotMatch(css, /@import|url\(\s*["']?(https?:)?\/\//, 'the stylesheet loads nothing from elsewhere');
  for (const page of pages) {
    const html = read(page);
    assert.doesNotMatch(html, /<(script|img|iframe|link|source|video|audio)\b[^>]*\s(src|href)="(https?:)?\/\//, page);
    assert.doesNotMatch(html, /\sstyle="[^"]*url\(/, page);
    for (const link of attributes(html, 'href')) assert.doesNotMatch(link, /^(http:|\/\/)/, `${page}: ${link}`);
  }
});

test('links to the source go to the real repository', () => {
  const links = pages.flatMap((page) => attributes(read(page), 'href')).filter((link) => link.includes('github.com'));
  assert.ok(links.length > 0);
  for (const link of links) assert.match(link, /^https:\/\/github\.com\/nodediggity\/stackpose(\/|$)/, link);
});

test('the brand is written in lower case wherever a person reads it', () => {
  for (const page of pages) {
    const html = read(page);
    assert.doesNotMatch(text(html), /Stackpose|STACKPOSE/, page);
    for (const value of [...html.matchAll(/(?:content|alt|aria-label|title)="([^"]*)"/g)]) {
      assert.doesNotMatch(value[1]!, /Stackpose|STACKPOSE/, `${page}: ${value[0]}`);
    }
  }
});

test('the footer names the MIT licence and says the site keeps nothing', () => {
  const footer = read('index.html').match(/<footer[\s\S]*<\/footer>/)?.[0] ?? '';
  assert.match(text(footer), /MIT/);
  assert.match(text(footer), /no cookies/i);
});
