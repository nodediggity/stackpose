# Timing, metrics and logs

stackpose tells you how each request went in three ways: a `Server-Timing` header on each response, a report you can keep as metrics, and a log line for each failure.

## Server-Timing

Every response to a route carries `Server-Timing`, with each step's time and the total, so your browser's developer tools show where the time went. A cached answer says `cache;desc=hit`, or `cache;desc=stale` when it's [served stale while it refreshes](caching.md#answering-stale-while-refreshing). Turn it off with `serverTiming: false` in [`createWorker`'s options](../packages/cloudflare/README.md#options).

Workers' clocks only move while the Worker waits on I/O, as a guard against timing attacks. So the times come from upstream calls, which is what they're for, and work done between calls shows as 0 ms.

## Metrics in Analytics Engine

`onMetrics` gets a report for each request: the route's path pattern (or `null` when no route matched), the method, the status, the time in milliseconds, the error code when the status isn't 200, and each step's outcome, attempts and time. A cached route's report says `cache`: `hit`, `miss` or `stale`. A refresh after a stale answer gets a report of its own, with `cache: "refresh"`, so leave those out where you count requests. With an [Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/) binding you can keep them:

```toml
# wrangler.toml
[[analytics_engine_datasets]]
binding = "METRICS"
dataset = "stackpose"
```

```ts
import { createWorker } from '@stackpose/cloudflare';
import config from '../.stackpose/config.json';

type AnalyticsEngine = { writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void };

export default createWorker(config, {
  onMetrics(report, env) {
    const metrics = env.METRICS as AnalyticsEngine;
    metrics.writeDataPoint({
      indexes: [report.route ?? 'unmatched'],
      blobs: [report.method, report.code ?? 'ok'],
      doubles: [report.status, report.durationMs],
    });
  },
});
```

`onMetrics` runs before the response is returned, so keep it quick: `writeDataPoint` doesn't wait for anything. If it sends metrics somewhere with `fetch`, return the promise. stackpose hands it to `ctx.waitUntil`, so the Worker keeps running until it settles, after the response has gone. An error it throws, or a promise that rejects, never changes a response.

## Logs

Each failed step, and each route that failed by itself, is written as one line of JSON with `console.warn`, which Workers Logs collects. A refresh's lines carry `"refresh": true`. Lines hold names, codes and times, never bodies, headers, URLs or `env`. A bug inside stackpose is answered 500 `internal`, and logged with the error's name only, never its message, which could hold values from the request. A refused token is logged as `token refused` with the reason only, such as `expired` or `bad_signature`, never the token or its claims, and its report's code is `invalid_token`. When the issuer's keys can't be had, the line is `token keys unavailable`. Send the lines elsewhere, or turn them off, with the `log` option.
