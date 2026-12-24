# @stackpose/cloudflare

Turns a [stackpose](https://stackpose.com) config into a Cloudflare Workers module. This README is also the guide to the config's features.

A project made by `npx stackpose init my-app` already uses it.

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

An upstream that only trusts your service, not the app's user, can sign in with OAuth2 client credentials:

```yaml
upstreams:
  billing:
    baseUrl: https://billing.example.com
    auth:
      type: oauth2-client-credentials
      tokenUrl: https://auth.example.com/oauth/token
      clientId: { secret: BILLING_CLIENT_ID }
      clientSecret: { secret: BILLING_CLIENT_SECRET }
      scopes: [billing.read]   # optional
```

```sh
npx wrangler secret put BILLING_CLIENT_ID
npx wrangler secret put BILLING_CLIENT_SECRET
```

The Worker asks `tokenUrl` for an access token, signing in with HTTP Basic (or `clientAuth: body`), and sends it as `authorization: Bearer <token>`. Each isolate keeps the token until 60 seconds before it expires (or half its life, for a short-lived token; 5 minutes when the answer has no `expires_in`), and requests share one token request. A 401 from the upstream makes the next request fetch a new token. A token request that fails answers 502 `upstream_auth_failed`. `tokenUrl` must use https, except on `localhost`. When the upstream accepts the app's own token, use `auth: { type: forward, header: authorization }` instead: nothing is fetched or kept.

`${env.NAME}` in a template reads the Worker's text variables, for values that aren't secret, such as a region.

Both read only the bindings that are text. Other bindings, such as KV or Analytics Engine, are never readable from the config: to the config they're missing, like an unset secret. `onMetrics` gets the whole `env`, bindings included.

## Reading answers

Each step reads its upstream's answer as JSON, whatever the content type says, so an API that sends JSON as `text/plain` works. An answer that isn't JSON, such as an HTML sign-in page sent with 200, fails the step with `upstream_invalid_response`, and its `onError` decides what the app gets. A step that wants the body as it is says `parse: text`:

```yaml
steps:
  terms:
    upstream: cms
    path: /terms.html
    parse: text      # the body is a string, sent with accept: */*
```

A text step is read whole, as `$terms` or `${terms}`; `stackpose validate` refuses `$terms.title`, because text has no fields. An empty answer is `""` under `text`, and no value under `json`.

## App versions

An app can't be hotfixed: old versions stay installed. A route can answer each app version differently, by giving it `versions` in place of `steps` and `respond`:

```yaml
routes:
  - path: /home
    versions:
      - range: ">=4.2.0"
        steps: { user: { upstream: users, path: /v3/me } }
        respond: { name: $user.displayName }
      - range: "<4.2.0"
        steps: { user: { upstream: users, path: /v2/me } }
        respond: { name: $user.name }
```

The app sends its version, such as `4.2.7` or `4.2`, in `x-app-version`. A `-beta.1` or `+123` suffix is ignored. The first range that matches answers, so write the ranges in order. Ranges use npm's syntax: `>=4.2.0 <5`, `4.x`, `^4.2`, `~4.2.1`, `4.x || 5.x`. `stackpose validate` refuses a range that matches nothing, or that the ranges above it already cover.

| Setting | What it does | Default |
|---|---|---|
| `versionHeader` | The header the app sends its version in. | `x-app-version` |
| `missingVersion` | When the header is missing or isn't a version: `reject` answers 400 `invalid_app_version`; `default` uses `defaultVersion`. | `reject` |
| `defaultVersion` | The version used with `missingVersion: default`. Every versioned route needs a range for it. | none |

A version no range matches is answered 400 `unsupported_app_version`. Responses to a versioned route carry `vary` with the header's name, so a cache keeps each version's answer apart, and metrics name the range that answered as `version`.

The header is a hint, not a security check: anyone can send any version. An old version's steps must never expose more than a new one's.

## Caching

A GET route can keep its answer for a while, so many requests for the same screen make one round of upstream calls:

```yaml
routes:
  - path: /products/:id
    cache:
      ttl: 5m                   # from 1s to 1d
      vary: [accept-language]   # headers whose values split what's kept
    steps:
      product: { upstream: catalog, path: "/products/${request.params.id}" }
    respond: { name: $product.name }
```

What's kept is split by the hostname, the route, the request's path and query (in any order), the version range that answered, each `vary` header's value, and the config, so a deploy with a changed config starts afresh. The key is one hash, so no token or path sits in the cache. Only a full answer is kept: errors and partial answers never are. The app can't skip the cache, and the answer to the app still says `cache-control: no-store`.

Every answer to a cached route carries `x-stackpose-cache: hit` or `miss`. A hit runs no steps, its `Server-Timing` is `cache;desc=hit`, and metrics say `cache: "hit"`.

`stackpose validate` refuses a cache that could hand one user's answer to another: a cached route must list in `vary` every header from the app that reaches an upstream, through `auth: forward` or a `${request.headers.*}` template. Service credentials (`api-key`, `bearer`, `oauth2-client-credentials`) are the same for every user, so they need no `vary`. A route with a step that writes can't be cached, since a kept answer would skip the write.

Answers are kept in Workers' `caches.default`, which is per data centre. Cloudflare documents it as working on a custom domain; it may keep nothing on `*.workers.dev`, so check for `x-stackpose-cache: hit` on a second request after deploying.

## OpenAPI for typed clients

`stackpose build --openapi openapi.json` writes an OpenAPI 3.1 document for the routes the config serves, beside the build:

```sh
npx stackpose build --openapi openapi.json
npx stackpose build --openapi openapi-4.9.json --app-version 4.9.0   # what app version 4.9.0 gets
```

Most of each answer's shape comes from `respond`: `$count` is a whole number, `$date` a date-time, `$map` a list, a literal its own value, and `$request.params.id` a string. A key is required only when it's always sent, since a key whose value is missing is left out. What an upstream's fields hold isn't known, so give the route an `example` of an answer, and its values fill in those types:

```yaml
openapi: { title: Shop app, version: 2.1.0, servers: [https://bff.example.com] }

routes:
  - path: /users/:id
    steps:
      user: { upstream: api, path: "/users/${request.params.id}" }
    respond: { name: $user.name, joined: { $date: $user.created } }
    example: { name: Ada, joined: "2026-01-02T03:04:05.000Z" }
```

`stackpose validate` checks the example against `respond`: it can't leave out a key `respond` always sends, add one it never sends, or have the wrong type where `respond` is sure. A versioned route takes an `example` on each version.

The document also has the path parameters, the query values and headers the route reads, a JSON body for a route that reads `request.body`, the version header for a versioned route (with its versions' answers as `oneOf`, or only the answering one with `--app-version`), `_errors` on a route with a partial step, a bearer or API key scheme for each `auth: forward` header, and one `Error` schema for every `4XX` and `5XX`. Service credentials never appear. The output is sorted, so it diffs cleanly when committed.

To make a client, give the document to a generator: [Swift OpenAPI Generator](https://github.com/apple/swift-openapi-generator) for Swift, or [OpenAPI Generator](https://openapi-generator.tech) for Kotlin, as in `openapi-generator-cli generate -i openapi.json -g kotlin -o client`. Check that your generator's version reads OpenAPI 3.1.

## CI

The starter's `.github/workflows/deploy.yml` checks every pull request with the [stackpose GitHub Action](https://github.com/nodediggity/stackpose/blob/main/action/README.md), which validates the config (each problem shows on its line), builds it, and bundles the Worker with `wrangler deploy --dry-run`. On `main` it deploys with Cloudflare's Action, which needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## Install scripts

A package can run a script of its own when it's installed, and that's how most attacks through npm run their code. So a project made by `init` blocks them: its `.npmrc` holds `ignore-scripts=true`, and every install in the starter's workflow and the stackpose Action is `npm ci --ignore-scripts`. Scripts you run by name, such as `npm run dev` and `npm run deploy`, still run.

stackpose's own packages have no install scripts, and nothing a project needs today depends on one: esbuild and workerd, which Wrangler brings, get their binaries from platform packages. If a package you add does need its script, read it first, then run just that one:

```sh
npm rebuild <package> --ignore-scripts=false
```

Don't turn `ignore-scripts` off for the whole project.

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
| `cache` | Where routes with `cache` keep their answers. `null` turns caching off. | `caches.default` |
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

An upstream answer that isn't JSON, on a step without `parse: text`, is `upstream_invalid_response`, answered 502 (or reported under `onError`), and its body is never quoted. A missing or invalid app version is answered 400 `invalid_app_version`, and one no range matches 400 `unsupported_app_version`, before any step runs. A bug inside stackpose is answered 500 with `{"error":{"code":"internal","message":"stackpose hit an unexpected error"}}`, and logged with the error's name only, never its message, which could hold values from the request.
