import assert from 'node:assert/strict';
import { validateConfig, type Problem } from '@stackpose/core';

export function minimal(): Record<string, unknown> {
  return {
    version: 1,
    upstreams: { api: { baseUrl: 'https://api.example.com' } },
    routes: [{ path: '/home', steps: { user: { upstream: 'api', path: '/me' } }, respond: { name: '$user.name' } }],
  };
}

export function problemsOf(input: unknown): readonly Problem[] {
  const result = validateConfig(input);
  assert.equal(result.ok, false, 'expected the config to be rejected');
  return result.ok ? [] : result.problems;
}
