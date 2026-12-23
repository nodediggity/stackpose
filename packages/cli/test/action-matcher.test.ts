import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from './helpers.ts';

// The GitHub Action's problem matcher, which turns validate's problems into errors on the pull request's lines.
const matcher = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'action', 'stackpose-problems.json'), 'utf8'));

type Found = { file: string; line: number; column: number; message: string };

/** What GitHub would find in the output, using the matcher's one-line pattern as written. */
function annotations(output: string): Found[] {
  const [entry] = matcher.problemMatcher;
  const [pattern] = entry.pattern;
  const regexp = new RegExp(pattern.regexp);
  return output.split('\n').flatMap((line) => {
    const match = regexp.exec(line);
    if (match === null) return [];
    return [{ file: match[pattern.file] ?? '', line: Number(match[pattern.line]), column: Number(match[pattern.column]), message: match[pattern.message] ?? '' }];
  });
}

test('the matcher is one error pattern owned by stackpose', () => {
  assert.equal(matcher.problemMatcher.length, 1);
  const [entry] = matcher.problemMatcher;
  assert.equal(entry.owner, 'stackpose');
  assert.equal(entry.severity, 'error');
  assert.equal(entry.pattern.length, 1);
});

test("each of validate's problems becomes an error on its line, and nothing else does", async () => {
  const config = `version: 1
upstreams:
  api: { baseUrl: https://api.example.com }
routes:
  - path: /me
    steps: { user: { upstream: ap, path: /me } }
    respond: $user
    timout: 2s
`;
  const ran = await run(['validate', 'app/stackpose.yaml'], { 'app/stackpose.yaml': config });
  assert.equal(ran.code, 1);
  assert.deepEqual(annotations(ran.stderr), [
    { file: 'app/stackpose.yaml', line: 6, column: 22, message: 'routes[0].steps.user.upstream: must name an upstream (did you mean "api"?)' },
    { file: 'app/stackpose.yaml', line: 8, column: 5, message: 'routes[0].timout: is not a known key (did you mean "timeout"?)' },
  ]);
});

test('a YAML error and a path with spaces are found too', async () => {
  const ran = await run(['validate', 'my app/stackpose.yaml'], { 'my app/stackpose.yaml': 'version: 1\nroutes: [\n' });
  assert.equal(ran.code, 1);
  const found = annotations(ran.stderr);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.file, 'my app/stackpose.yaml');
  assert.equal(found[0]?.line, 3);
});

test('a valid config and the summary line give nothing', async () => {
  const ran = await run(['validate'], { 'stackpose.yaml': 'version: 1\nupstreams: { api: { baseUrl: https://api.example.com } }\nroutes: [{ path: /me, steps: { u: { upstream: api, path: /me } }, respond: $u }]\n' });
  assert.equal(ran.code, 0);
  assert.deepEqual(annotations(ran.stdout + ran.stderr), []);
  assert.deepEqual(annotations('✗ stackpose.yaml has 2 problems:\n✗ stackpose.yaml not found\n'), []);
});
