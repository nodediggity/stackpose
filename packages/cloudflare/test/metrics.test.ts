import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorker, type ExecutionContext, type RequestMetrics } from '@stackpose/cloudflare';

const config = {
  version: 1,
  upstreams: { api: { baseUrl: 'https://api.example.com' } },
  routes: [{ path: '/me', steps: { me: { upstream: 'api', path: '/me' } }, respond: '$me' }],
};
const fetch = async () => Response.json({ id: 1 });

/** Stands in for an Analytics Engine binding. */
function analytics() {
  const points: unknown[] = [];
  return { points, writeDataPoint: (point: unknown) => void points.push(point) };
}

function context() {
  const deferred: Promise<unknown>[] = [];
  const ctx: ExecutionContext = {
    waitUntil(promise) {
      // As in Workers, where a waitUntil taken off ctx throws "Illegal invocation".
      if (this !== ctx) throw new TypeError('Illegal invocation');
      deferred.push(promise);
    },
    passThroughOnException: () => {},
  };
  return { ctx, deferred };
}

test("onMetrics gets the report, the Worker's whole env and its ctx, so it can write to Analytics Engine", async () => {
  const seen: unknown[] = [];
  const worker = createWorker(config, {
    fetch,
    onMetrics: (report: RequestMetrics, env, ctx) => {
      seen.push(env, ctx);
      (env['METRICS'] as ReturnType<typeof analytics>).writeDataPoint({ blobs: [report.route ?? ''], doubles: [report.status] });
    },
  });
  const env = { METRICS: analytics(), API_KEY: 'k1' };
  const { ctx } = context();
  assert.equal((await worker.fetch(new Request('https://bff.example.com/me'), env, ctx)).status, 200);
  assert.deepEqual(seen, [env, ctx]);
  assert.deepEqual(env.METRICS.points, [{ blobs: ['/me'], doubles: [200] }]);
});

test('a promise onMetrics returns is handed to ctx.waitUntil', async () => {
  let finish = () => {};
  const exporting = new Promise<void>((resolve) => (finish = resolve));
  const worker = createWorker(config, { fetch, onMetrics: () => exporting });
  const { ctx, deferred } = context();
  assert.equal((await worker.fetch(new Request('https://bff.example.com/me'), {}, ctx)).status, 200);
  assert.equal(deferred.length, 1);
  finish();
  assert.equal(await deferred[0], undefined);
});

test('a Worker called with no ctx still reports metrics', async () => {
  const reports: RequestMetrics[] = [];
  const worker = createWorker(config, { fetch, onMetrics: async (report) => void reports.push(report) });
  assert.equal((await worker.fetch(new Request('https://bff.example.com/me'))).status, 200);
  assert.equal(reports.length, 1);
});
