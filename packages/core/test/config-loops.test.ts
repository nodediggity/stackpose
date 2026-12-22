import assert from 'node:assert/strict';
import { test } from 'node:test';
import { problemsOf, minimal } from './fixtures.ts';

const hint = 'a step can only read steps that finish before it starts';

function withSteps(steps: Record<string, string>): Record<string, unknown> {
  const config = minimal();
  const routes = config['routes'] as Record<string, unknown>[];
  routes[0] = {
    path: '/home',
    steps: Object.fromEntries(Object.entries(steps).map(([name, path]) => [name, { upstream: 'api', path }])),
    respond: { ok: true },
  };
  return config;
}

test('a step reading itself is a problem', () => {
  assert.deepEqual(problemsOf(withSteps({ feed: '/feed', user: '/users/${user.id}' })), [
    { path: ['routes', 0, 'steps', 'user'], message: 'reads itself: user -> user', hint },
  ]);
});

test('a longer loop is one problem, at its first step, naming the loop', () => {
  assert.deepEqual(problemsOf(withSteps({ a: '/a/${c.id}', b: '/b/${a.id}', c: '/c/${b.id}' })), [
    { path: ['routes', 0, 'steps', 'a'], message: 'reads itself: a -> c -> b -> a', hint },
  ]);
});

test('steps leading into or out of a loop are not part of it, and each loop is reported once, even one that another loop reads', () => {
  const config = withSteps({
    before: '/x/${y.id}',
    y: '/y/${z.id}/${m.id}',
    z: '/z/${y.id}',
    m: '/m/${n.id}',
    n: '/n/${m.id}',
    after: '/w/${before.id}',
    p: '/p/${q.id}/${p.id}',
    q: '/q/${p.id}',
  });
  assert.deepEqual(problemsOf(config), [
    { path: ['routes', 0, 'steps', 'y'], message: 'reads itself: y -> z -> y', hint },
    { path: ['routes', 0, 'steps', 'm'], message: 'reads itself: m -> n -> m', hint },
    { path: ['routes', 0, 'steps', 'p'], message: 'reads itself: p -> p', hint },
  ]);
});
