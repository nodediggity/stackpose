# @stackpose/cloudflare

Turns a stackpose config into a Cloudflare Workers module.

**Status:** being built, and not published to npm yet.

## The Worker

```ts
import { createWorker } from '@stackpose/cloudflare';
// Written from stackpose.yaml by `stackpose build`.
import config from '../.stackpose/config.json';

export default createWorker(config);
```

`createWorker` checks the config once, when Workers loads the module. If the config is invalid it throws, listing every problem with its path, so the Worker fails to start instead of failing every request:

```
stackpose config is invalid:
  upstreams.api.timout: is not a known key (did you mean "timeout"?)
  routes[0].steps.user.upstream: must name an upstream (did you mean "api"?)
```

An option that's wrong, such as a negative limit, throws a `TypeError` naming it.

## Secrets and bindings

Write a secret as `{ secret: NAME }`, in an upstream's `auth` or as a header's whole value, and set it with `npx wrangler secret put NAME`. A secret is never part of a text template, and never goes in a path, a body or the response. If it isn't set, the step fails with `missing_value`, naming the secret and never a value.

`${env.NAME}` in a template reads the Worker's text variables, for values that aren't secret, such as a region.

Both read only the bindings that are text. Other bindings, such as KV or Analytics Engine, are never readable from the config: to the config they're missing, like an unset secret. `onMetrics` gets the whole `env`, bindings included.

## Options

`createWorker(config, options)` takes:

| Option | What it does | Default |
|---|---|---|
| `onMetrics(report, env, ctx)` | Called once for every request but the health check, after its response is built. See below. | none |
| `log` | Where each failed step, and each route that failed by itself, is written as one line of JSON. `null` turns logging off. Lines hold names, codes and times, never bodies, headers, URLs or `env`. | `console.warn`, which Workers Logs collects |
| `serverTiming` | Whether responses to a route carry `Server-Timing`, with each step's time and the total. | `true` |
| `healthPath` | Where the health check answers `200 ok`. `null` turns it off. | `/__stackpose/health` |
| `limits.requestBytes` | The most a request's body may hold. A bigger one is answered 413. | 1,000,000 (1 MB) |
| `limits.upstreamBytes` | The most an upstream's response may hold. A bigger one fails the step. | 5,000,000 (5 MB) |
| `fetch` | How upstreams are called. For tests. | the platform's `fetch` |

## Metrics in Analytics Engine

`onMetrics` gets a report for each request: the route's path pattern (or `null` when no route matched), the method, the status, the time in milliseconds, the error code when the status isn't 200, and each step's outcome, attempts and time. With an [Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/) binding you can keep them:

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

## Timing on Workers

Workers' clocks only move while the Worker waits on I/O, as a guard against timing attacks. So the times in `Server-Timing` and in metrics come from upstream calls, which is what they're for, and work done between calls shows as 0 ms.

## Errors

A bug inside stackpose is answered 500 with `{"error":{"code":"internal","message":"stackpose hit an unexpected error"}}`, and logged with the error's name only, never its message, which could hold values from the request.
