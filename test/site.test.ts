import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { createHandler, dependencies, validateConfig } from '@stackpose/core';
import { parse } from 'yaml';
import { run } from '../packages/cli/test/helpers.ts';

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

/** A page's text with its tags taken out and its entities read, as a browser shows it. */
function shown(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** The code in the `<pre>` marked `data-example="name"`, as the page shows it. */
function example(name: string): string {
  const pre = read('index.html').match(new RegExp(`<pre[^>]*data-example="${name}"[^>]*>([\\s\\S]*?)</pre>`));
  assert.ok(pre, `no example "${name}"`);
  return shown(pre[1]!);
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
  assert.equal(meta(html, 'og:url'), 'https://stackpose.com/');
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

test('links to the source go to the real repositories: stackpose and its demo', () => {
  const links = pages.flatMap((page) => attributes(read(page), 'href')).filter((link) => link.includes('github.com'));
  assert.ok(links.length > 0);
  for (const link of links) assert.match(link, /^https:\/\/github\.com\/nodediggity\/stackpose(-demo)?(\/|$)/, link);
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

test('the hero says what stackpose is, and how to start', () => {
  const html = read('index.html');
  assert.equal(shown(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '').trim(), 'One call from your app. The rest happens at the edge.');
  assert.match(text(html), /A screen often needs three or four API calls, and uses a few fields from each\. stackpose is an open-source backend-for-frontend you configure in YAML\./);
  assert.match(html, /<a class="button button-primary" href="#deploy">Get started<\/a>/);
});

test('the hero links to the working demo, and the README does too', () => {
  const html = read('index.html');
  assert.match(html, /<a class="button button-outline" href="https:\/\/github\.com\/nodediggity\/stackpose-demo">See it working<\/a>/);
  const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8');
  assert.match(readme, /\(https:\/\/github\.com\/nodediggity\/stackpose-demo\)/);
});

test('the command shown runs the real CLI package, and its init makes a project', async () => {
  const command = example('command').trim();
  const cli = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'packages', 'cli', 'package.json'), 'utf8')) as { name: string };
  assert.equal(command, `npx ${cli.name} init my-app`);
  const made = await run(command.split(' ').slice(2));
  assert.equal(made.code, 0, made.stderr);
  assert.ok(existsSync(join(made.dir, 'my-app', 'stackpose.yaml')));
});

const answers: Record<string, unknown> = {
  'https://jsonplaceholder.typicode.com/users/1': {
    id: 1,
    name: 'Leanne Graham',
    username: 'Bret',
    email: 'Sincere@april.biz',
    phone: '1-770-736-8031 x56442',
    website: 'hildegard.org',
  },
  'https://jsonplaceholder.typicode.com/posts?userId=1&_limit=2': [
    { userId: 1, id: 1, title: 'sunt aut facere repellat provident occaecati excepturi optio reprehenderit', body: 'quia et suscipit' },
    { userId: 1, id: 2, title: 'qui est esse', body: 'est rerum tempore vitae' },
  ],
  'https://jsonplaceholder.typicode.com/albums?userId=1&_limit=2': [
    { userId: 1, id: 1, title: 'quidem molestiae enim' },
    { userId: 1, id: 2, title: 'sunt qui excepturi placeat culpa' },
  ],
};

test("the page's config is valid, and returns exactly the response shown beside it", async () => {
  const result = validateConfig(parse(example('config')));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const fetch = async (input: RequestInfo | URL) => {
    const url = new Request(input).url;
    assert.ok(url in answers, `the config called ${url}`);
    return Response.json(answers[url]);
  };
  const handle = createHandler(result.config, { fetch });
  const response = await handle(new Request('https://api.example.com/users/1/overview'), { env: {} });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), JSON.parse(example('response')));
  const card = read('index.html').match(/data-example="request">([^<]*)</)?.[1];
  assert.equal(card, 'GET /users/1/overview');
});

test('the config section says truly which steps run together and which waits', () => {
  const result = validateConfig(parse(example('config')));
  assert.ok(result.ok);
  assert.deepEqual(dependencies(result.config.routes[0]! as Parameters<typeof dependencies>[0]), { user: [], posts: [], albums: ['user'] });
  assert.match(text(read('index.html')), /In it,\s+user\s+and\s+posts\s+run at the same time, and\s+albums\s+follows once\s+user\s+arrives\./);
});

/** The part of the home page inside the element with this id. */
function part(id: string): string {
  const html = read('index.html');
  const start = html.indexOf(`id="${id}"`);
  assert.ok(start >= 0, `no #${id}`);
  const end = html.indexOf('</section>', start);
  return html.slice(start, end);
}

const template = (file: string) => readFileSync(join(import.meta.dirname, '..', 'packages', 'cli', 'templates', 'basic', file), 'utf8');

const docs = 'https://github.com/nodediggity/stackpose/blob/main/docs/';

test('the header links to the docs', () => {
  const nav = read('index.html').match(/<nav class="nav"[\s\S]*?<\/nav>/)?.[0] ?? '';
  assert.match(nav, new RegExp(`<a href="${docs}README\\.md">Docs</a>`));
});

test('each feature card ends with a link to the docs page that explains it', () => {
  const cards = [...part('features').matchAll(/<dt>([\s\S]*?)<\/dt><dd>([\s\S]*?)<\/dd>/g)];
  const pages = cards.map(([, title, card]) =>
    [...card!.matchAll(/<a class="more" aria-label="([^"]+)" href="([^"]+)">Read more<\/a>$/g)].map((match) => {
      assert.equal(match[1], `Read more: ${title}`, 'each link is named for its card, for screen readers');
      return match[2]!.replace(docs, '');
    }),
  );
  assert.deepEqual(pages, [
    ['configuration.md#reading-values-with-'],
    ['failures.md'],
    ['responses.md'],
    ['upstream-auth.md'],
    ['command-line.md#validate'],
    ['observability.md'],
    ['caching.md'],
    ['openapi.md'],
    ['app-versions.md'],
  ]);
});

test('the deploy section says each pull request gets a preview, as the starter workflow gives it', () => {
  const steps = shown(part('deploy'));
  assert.match(steps, /Each pull request gets a preview Worker of its own, deleted when it closes\./);
  assert.match(template('_github/workflows/deploy.yml'), /command: preview --name pr-/);
  assert.match(template('_github/workflows/deploy.yml'), /command: preview delete --name pr-/);
});

test('the deploy section says installs block scripts and packages carry provenance, as they do', async () => {
  const deploy = shown(part('deploy')).replace(/\s+/g, ' ');
  assert.match(deploy, /an \.npmrc that blocks dependencies' install scripts/);
  const made = await run(['init', 'my-app']);
  assert.match(readFileSync(join(made.dir, 'my-app', '.npmrc'), 'utf8'), /^ignore-scripts=true$/m);
  assert.match(deploy, /published from GitHub Actions with npm provenance/);
  for (const folder of ['core', 'cloudflare', 'cli']) {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'packages', folder, 'package.json'), 'utf8')) as { publishConfig?: { provenance?: boolean } };
    assert.equal(pkg.publishConfig?.provenance, true, folder);
  }
});

test('the roadmap says what native clients add over the OpenAPI document that ships today', () => {
  const row = [...part('roadmap').matchAll(/<li>[\s\S]*?<\/li>/g)].map((match) => match[0]).find((each) => each.includes('<strong>Native clients</strong>')) ?? '';
  assert.match(text(row), /without running an OpenAPI generator/);
});

test('nine features: the six from the preview, made true for 1.0.0, and three it added', () => {
  const titles = [...part('features').matchAll(/<dt>([\s\S]*?)<\/dt>/g)].map((match) => shown(match[1]!).trim());
  assert.deepEqual(titles, [
    'Parallel unless one call needs another',
    'You decide what a failure means',
    'Responses sized for a phone',
    'Nothing is forwarded by accident',
    'Checked before it ships',
    'Timing included',
    "Caching that can't leak",
    'Typed clients from your config',
    'One config for every app version',
  ]);
  assert.equal([...part('features').matchAll(/<dd>/g)].length, 9);
});

test('the deploy steps name what init really makes, and the secrets its workflow really reads', async () => {
  const deploy = text(part('deploy'));
  const commands = [...part('deploy').matchAll(/<pre[^>]*><code>([^<]*)<\/code><\/pre>/g)].map((match) => shown(match[1]!));
  assert.deepEqual(commands, [example('command').trim(), 'npx stackpose validate']);
  const made = await run(['init', 'my-app']);
  for (const file of ['stackpose.yaml', 'wrangler.toml', 'src/worker.ts', '.github/workflows/deploy.yml']) {
    assert.ok(existsSync(join(made.dir, 'my-app', file)), file);
  }
  assert.match(deploy, /stackpose\.yaml, a Worker entry, wrangler\.toml, a GitHub Actions workflow/);
  for (const secret of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) {
    assert.match(deploy, new RegExp(secret));
    assert.match(template('_github/workflows/deploy.yml'), new RegExp(`secrets\\.${secret}`));
  }
  assert.match(deploy, /npm run dev/);
  assert.match(template('package.json'), /"dev": "stackpose dev"/);
});

test('the fit section keeps its two lists, and its Smart Placement claim is true of the starter', () => {
  const fit = part('fit');
  assert.equal([...fit.matchAll(/<li>/g)].length, 7);
  assert.match(text(fit), /Smart Placement/);
  assert.match(template('wrangler.toml'), /\[placement\]\nmode = "smart"/);
});

test('the roadmap lists only what is still to come, and no hosted version', () => {
  const rows = [...part('roadmap').matchAll(/<li>[\s\S]*?<\/li>/g)].map((match) => match[0]);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    const name = shown(row.match(/<strong>([\s\S]*?)<\/strong>/)?.[1] ?? '');
    assert.doesNotMatch(name, /^(Caching|Metrics|OpenAPI output|App versions|Preview deploys|Checking the app's token)$/, 'already shipped');
    assert.match(row, /class="tag[^"]*">(Next|Planned|Exploring)</, name);
  }
  assert.doesNotMatch(text(part('roadmap')), /hosted/i);
});

test('the hero picture dims the unused fields, then grows the sent ones in turn, and shows its end at once with reduced motion', () => {
  const css = read('assets/site.css');
  assert.match(css, /@keyframes payload-dim \{ to \{ opacity: 0\.22; \} \}/);
  assert.match(css, /\.drop \{[^}]*animation: payload-dim 700ms ease-out 900ms forwards;/);
  assert.match(css, /\.sent \{[^}]*animation: response-grow [^;]* both;[^}]*animation-delay: calc\(1500ms \+ var\(--i, 0\) \* 80ms\);/);
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}\n$/)?.[1] ?? '';
  assert.ok(reduced, 'the reduced-motion rules come last, so they win over every animation');
  assert.match(reduced, /animation-duration: 0\.01ms !important;/);
  assert.match(reduced, /animation-delay: 0ms !important;/);
  // The end state is set outright, so it shows even where animations never run.
  assert.match(reduced, /\.drop \{ animation: none; opacity: 0\.22; \}/);
  assert.match(reduced, /\.sent \{ animation: none; \}/);
  const order = [...read('index.html').matchAll(/class="sent" style="[^"]*--i: (\d+)"/g)].map((match) => Number(match[1]));
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
});

/** Runs the page's one inline script against a stand-in page, as a browser would on load. */
async function loadScript(clipboard: { writeText(text: string): Promise<void> } | undefined) {
  const html = read('index.html');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'one script');
  assert.doesNotMatch(scripts[0]![1]!, /src=/);
  const button = { hidden: true, textContent: 'Copy', listeners: [] as (() => Promise<void> | void)[], addEventListener(_: string, f: () => void) { this.listeners.push(f); } };
  const label = { textContent: 'Copy' };
  const command = { textContent: shown(example('command')) };
  const document = {
    querySelector(selector: string) {
      return ({ '[data-copy]': button, '[data-copy] [data-label]': label, '[data-example="command"]': command } as Record<string, unknown>)[selector] ?? null;
    },
  };
  const timers: (() => void)[] = [];
  const run = new Function('document', 'navigator', 'setTimeout', scripts[0]![2]!);
  run(document, { clipboard }, (f: () => void) => timers.push(f));
  return { button, label, timers };
}

test('the Copy button appears only with JavaScript, copies the command and says so', async () => {
  assert.match(read('index.html'), /<button type="button" class="copy" data-copy hidden aria-label="Copy command">/);
  const copied: string[] = [];
  const page = await loadScript({ writeText: async (text) => void copied.push(text) });
  assert.equal(page.button.hidden, false);
  await page.button.listeners[0]!();
  assert.deepEqual(copied, ['npx stackpose init my-app']);
  assert.equal(page.label.textContent, 'Copied');
  page.timers.forEach((later) => later());
  assert.equal(page.label.textContent, 'Copy');
});

test('without a clipboard the button stays hidden, and the command can still be selected', async () => {
  const page = await loadScript(undefined);
  assert.equal(page.button.hidden, true);
  assert.match(read('assets/site.css'), /\.command pre \{[^}]*user-select: all;/);
});

test('the link preview is a 1200 × 630 PNG on the site, drawn from the SVG beside it', () => {
  const html = read('index.html');
  assert.equal(meta(html, 'og:image'), 'https://stackpose.com/images/link-preview.png');
  assert.ok(meta(html, 'og:image:alt'));
  assert.equal(meta(html, 'twitter:card'), 'summary_large_image');
  const png = readFileSync(join(site, 'images', 'link-preview.png'));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.match(read('images/link-preview.svg'), /viewBox="0 0 1200 630"/);
});

test("CI publishes site/ to Pages from main once every check passed, and not while the repository is private", () => {
  const ci = parse(readFileSync(join(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8')) as {
    jobs: Record<string, { needs?: string[]; if?: string; permissions?: Record<string, string>; environment?: { name: string }; steps: { uses?: string; with?: Record<string, string> }[] }>;
  };
  const pages = ci.jobs['pages'];
  assert.ok(pages);
  assert.deepEqual(pages.needs, ['test']);
  assert.match(pages.if ?? '', /github\.ref == 'refs\/heads\/main'/);
  assert.match(pages.if ?? '', /!github\.event\.repository\.private/);
  assert.match(pages.if ?? '', /github\.event_name != 'pull_request'/);
  assert.deepEqual(pages.permissions, { contents: 'read', pages: 'write', 'id-token': 'write' });
  assert.equal(pages.environment?.name, 'github-pages');
  const upload = pages.steps.find((step) => step.uses?.startsWith('actions/upload-pages-artifact@'));
  assert.equal(upload?.with?.['path'], 'site');
  assert.ok(pages.steps.some((step) => step.uses?.startsWith('actions/deploy-pages@')));
  for (const step of pages.steps.filter((step) => step.uses)) assert.match(step.uses!, /@[0-9a-f]{40}$/, step.uses);
});

test('both pages follow the system light or dark setting', () => {
  const css = readFileSync(join(site, 'assets/site.css'), 'utf8');
  assert.match(css, /color-scheme: light dark;/);
  const dark = css.match(/@media \(prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/);
  const colours = dark?.[1];
  assert.ok(colours, 'site.css has no dark colours');
  for (const token of ['--bg', '--panel', '--ink', '--signal-text']) assert.match(colours, new RegExp(`${token}:`), token);
  for (const page of ['index.html', '404.html']) {
    const html = readFileSync(join(site, page), 'utf8');
    assert.match(html, /<meta name="color-scheme" content="light dark">/, page);
  }
});

test('neither page calls stackpose a preview, a beta or unpublished: 1.0.0 is a release', () => {
  for (const page of pages) {
    assert.doesNotMatch(text(read(page)), /early preview|\bbeta\b|not (yet )?published|coming soon/i, page);
  }
});

test('every class the stylesheet styles is used on a page', () => {
  const css = read('assets/site.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const styled = new Set([...css.matchAll(/\.([a-z][\w-]*)/gi)].map((match) => match[1]!).filter((name) => !/^\d/.test(name)));
  const used = new Set(pages.flatMap((page) => attributes(read(page), 'class').flatMap((value) => value.split(/\s+/))));
  assert.deepEqual([...styled].filter((name) => !used.has(name)), []);
});
