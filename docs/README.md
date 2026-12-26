# Documentation

## Using stackpose

- [Configuration](configuration.md): upstreams, routes, steps, and reading values with `${...}`.
- [Responses](responses.md): shaping what the app gets back, with `$map` and the shaping functions.
- [Failures and timeouts](failures.md): `onError`, time limits, retries, and the errors the app gets.
- [Checking the app's token](tokens.md): refusing requests without a valid sign-in token, and reading its claims.
- [Signing in to upstreams](upstream-auth.md): forwarding the app's token, keys, OAuth2 client credentials and secrets.
- [App versions](app-versions.md): answering each app version differently.
- [Caching](caching.md): keeping a route's answer for a while.
- [OpenAPI for typed clients](openapi.md): a document your app's client can be generated from.
- [The command line](command-line.md): `init`, `validate`, `build` and `dev`.
- [Deploying](deploying.md): from your laptop or GitHub, and why install scripts are blocked.
- [Timing, metrics and logs](observability.md): `Server-Timing`, Analytics Engine and log lines.
- [How it works](how-it-works.md): one request through the Worker, and what stackpose never does with your data.

## The packages

- [`@stackpose/cloudflare`](../packages/cloudflare/README.md): `createWorker` and its options.
- [`@stackpose/core`](../packages/core/README.md): the engine, for running stackpose somewhere other than Workers.
- [The GitHub Action](../action/README.md): checking a project on every pull request.

## Working on stackpose

- [Contributing](../CONTRIBUTING.md): setting up, making a change, and opening a pull request.
- [Architecture](development/architecture.md): the packages, what each may depend on, and how the engine is laid out.
- [Testing](development/testing.md): running the tests and the starter check, and writing a test.
- [CI](development/ci.md): what each job checks, and the one check `main` requires.
- [Releasing](development/releasing.md): publishing a version to npm.
