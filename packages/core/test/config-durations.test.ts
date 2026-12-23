import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateConfig } from '@stackpose/core';
import { minimal, problemsOf } from './fixtures.ts';

function withTimeout(timeout: unknown): Record<string, unknown> {
  return { ...minimal(), upstreams: { api: { baseUrl: 'https://api.example.com', timeout } } };
}

function milliseconds(timeout: unknown): number | undefined {
  const result = validateConfig(withTimeout(timeout));
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  return result.config.upstreams.api?.timeout;
}

test('a duration is milliseconds, seconds, minutes, hours or days, read as milliseconds', () => {
  assert.equal(milliseconds('800ms'), 800);
  assert.equal(milliseconds('2s'), 2_000);
  assert.equal(milliseconds('1.5s'), 1_500);
  assert.equal(milliseconds('1m'), 60_000);
  assert.equal(milliseconds('1h'), 3_600_000);
  assert.equal(milliseconds('1d'), 86_400_000);
  assert.equal(milliseconds(250), 250);
});

test('decimal durations come out exact', () => {
  assert.equal(milliseconds('1.005s'), 1_005);
  assert.equal(milliseconds('4.35m'), 261_000);
  assert.equal(milliseconds('1.1h'), 3_960_000);
  assert.equal(milliseconds('0.001s'), 1);
  assert.equal(milliseconds('0.25m'), 15_000);
});

test('anything else is a problem', () => {
  for (const timeout of [0, -1, 1.5, '0s', '0.5ms', '1.0005s', '2 s', ' 2s', '2w', '2', 'fast', true, null]) {
    assert.deepEqual(
      problemsOf(withTimeout(timeout)),
      [{ path: ['upstreams', 'api', 'timeout'], message: 'must be a duration of at least 1ms', hint: 'try "800ms" or "2s"' }],
      String(timeout),
    );
  }
});

test('an upstream timeout is optional', () => {
  const result = validateConfig(minimal());
  assert.ok(result.ok);
  assert.equal(result.config.upstreams.api?.timeout, undefined);
});
