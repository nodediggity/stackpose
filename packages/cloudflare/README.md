# @stackpose/cloudflare

Turns a [stackpose](https://stackpose.com) config into a Cloudflare Workers module.

A project made by `npx stackpose init my-app` already uses it, so you rarely need to install it yourself:

```sh
npm install @stackpose/cloudflare
```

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

## Options

`createWorker(config, options)` takes:

| Option | What it does | Default |
|---|---|---|
| `onMetrics(report, env, ctx)` | Called once for every request but the health check, after its response is built. See [metrics](https://github.com/nodediggity/stackpose/blob/main/docs/observability.md#metrics-in-analytics-engine). | none |
| `log` | Where each failed step, and each route that failed by itself, is written as one line of JSON. `null` turns logging off. Lines hold names, codes and times, never bodies, headers, URLs or `env`. | `console.warn`, which Workers Logs collects |
| `serverTiming` | Whether responses to a route carry `Server-Timing`, with each step's time and the total. | `true` |
| `healthPath` | Where the health check answers `200 ok`. `null` turns it off. | `/__stackpose/health` |
| `limits.requestBytes` | The most a request's body may hold. A bigger one is answered 413. | 1,000,000 (1 MB) |
| `limits.upstreamBytes` | The most an upstream's response may hold. A bigger one fails the step. | 5,000,000 (5 MB) |
| `limits.totalUpstreamBytes` | The most all of one request's upstream responses may hold together. The step that passes it fails, so a route's parallel steps stay within the Worker's memory. | 16,000,000 (16 MB) |
| `cache` | Where routes with `cache` keep their answers. `null` turns caching off. | `caches.default` |
| `kv` | The KV binding where routes with `cache.store: kv` keep their answers. Without a KV binding by that name, such a route answers 500. | `STACKPOSE_CACHE` |
| `fetch` | How upstreams are called. For tests. | the platform's `fetch` |

## Documentation

How to write the config, sign in to upstreams, cache, deploy and keep metrics is in [the docs](https://github.com/nodediggity/stackpose/blob/main/docs/README.md).

Needs Node 22.18 or later to build, and Cloudflare Workers to run. [MIT](https://github.com/nodediggity/stackpose/blob/main/LICENSE).
