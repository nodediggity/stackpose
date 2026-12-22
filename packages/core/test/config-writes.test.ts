import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

function withSteps(steps: Record<string, unknown>): Record<string, unknown> {
  return { ...minimal(), routes: [{ path: '/posts/:id/like', method: 'POST', steps, respond: null }] };
}

const read = { upstream: 'api', path: '/posts/1' };
const like = { upstream: 'api', path: '/posts/1/likes', method: 'POST', body: { liked: true } };
const at = (...rest: (string | number)[]) => ['routes', 0, 'steps', ...rest];

test('a route may have one write step beside steps that read', () => {
  assert.ok(validateConfig(withSteps({ post: read, like })).ok);
  for (const method of ['PUT', 'PATCH', 'DELETE']) assert.ok(validateConfig(withSteps({ like: { ...like, method } })).ok, method);
});

test('two write steps in a route are a problem on the route', () => {
  assert.deepEqual(problemsOf(withSteps({ like, save: { ...like, method: 'PUT' }, post: read, notify: like })), [
    { path: at(), message: 'can have only one step that writes', hint: 'like, save and notify use POST, PUT, PATCH or DELETE' },
  ]);
});

test('a write step is never retried', () => {
  assert.ok(validateConfig(withSteps({ like: { ...like, retry: { attempts: 0 } } })).ok);
  assert.deepEqual(problemsOf(withSteps({ like: { ...like, retry: { attempts: 1 } } })), [
    { path: at('like', 'retry'), message: "can't be used with POST", hint: 'a write is never retried, so it never happens twice' },
  ]);
});

test("a write step's failure is never hidden", () => {
  for (const changes of [{ onError: 'omit' }, { onError: 'default', default: null }, { onError: 'partial' }]) {
    assert.deepEqual(problemsOf(withSteps({ like: { ...like, method: 'DELETE', ...changes } })), [
      { path: at('like', 'onError'), message: 'must be fail with DELETE', hint: "the app must hear when a write fails" },
    ]);
  }
});

test('steps that read, with GET or HEAD, may retry and hide failures, and there may be many', () => {
  const steps = {
    post: { ...read, retry: { attempts: 2 }, onError: 'omit' },
    exists: { ...read, method: 'HEAD', retry: { attempts: 2 }, onError: 'omit' },
    author: { ...read, method: 'HEAD' },
  };
  const result = validateConfig({ ...minimal(), routes: [{ path: '/posts/:id', steps, respond: null }] });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
});
