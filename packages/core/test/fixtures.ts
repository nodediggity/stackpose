import assert from 'node:assert/strict';
import { validateConfig, type Config, type Problem, type Route, type RouteSteps } from '@stackpose/core';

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

// The starter project's route: posts may be omitted, and albums fall back to [].
export const starter = {
  version: 1,
  upstreams: { placeholder: { baseUrl: 'https://jsonplaceholder.typicode.com', timeout: '3s' } },
  routes: [
    {
      path: '/users/:id/overview',
      steps: {
        user: { upstream: 'placeholder', path: '/users/${request.params.id}' },
        posts: { upstream: 'placeholder', path: '/posts', query: { userId: '${request.params.id}', _limit: 3 }, onError: 'omit' },
        albums: { upstream: 'placeholder', path: '/albums', query: { userId: '${user.id}' }, retry: { attempts: 1 }, onError: 'default', default: [] },
      },
      respond: {
        user: { id: '$user.id', name: '$user.name', email: '$user.email', company: '$user.company.name' },
        latestPosts: { $map: '$posts', to: { id: '$.id', title: '$.title' } },
        albums: { $map: '$albums', to: { title: '$.title' } },
      },
    },
  ],
};

/** A route that has its own steps, for tests that run or inspect them; fails the test for a route with versions. */
export function routeOf(config: Config, index = 0): Route & RouteSteps {
  const route = config.routes[index];
  assert.ok(route !== undefined && route.versions === undefined, `expected routes[${index}] to have its own steps`);
  return route;
}
