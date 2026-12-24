# Documentation

## Using stackpose

- [Configuration](configuration.md): upstreams, routes, steps, and reading values with `${...}`.
- [Responses](responses.md): shaping what the app gets back, with `$map` and the shaping functions.
- [Failures and timeouts](failures.md): `onError`, time limits, retries, and the errors the app gets.
- [Signing in to upstreams](upstream-auth.md): forwarding the app's token, keys, OAuth2 client credentials and secrets.
- [App versions](app-versions.md): answering each app version differently.
- [Caching](caching.md): keeping a route's answer for a while.
- [OpenAPI for typed clients](openapi.md): a document your app's client can be generated from.
- [The command line](command-line.md): `init`, `validate`, `build` and `dev`.
- [Deploying](deploying.md): from your laptop or GitHub, and why install scripts are blocked.
- [Timing, metrics and logs](observability.md): `Server-Timing`, Analytics Engine and log lines.

## The packages

- [`@stackpose/cloudflare`](../packages/cloudflare/README.md): `createWorker` and its options.
- [`@stackpose/core`](../packages/core/README.md): the engine, for running stackpose somewhere other than Workers.
- [The GitHub Action](../action/README.md), which checks a project on every pull request.
