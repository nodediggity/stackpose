# stackpose

[![CI](https://img.shields.io/github/actions/workflow/status/nodediggity/stackpose/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/nodediggity/stackpose/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/stackpose?style=flat-square&color=2979ff&label=npm)](https://www.npmjs.com/package/stackpose)
[![Node 22.18+](https://img.shields.io/badge/node-22.18%2B-1d1c1a?style=flat-square)](#requirements)
[![Website](https://img.shields.io/badge/site-stackpose.com-1f5fd6?style=flat-square)](https://stackpose.com)
[![License: MIT](https://img.shields.io/github/license/nodediggity/stackpose?style=flat-square&color=46433e)](LICENSE)

> A backend-for-frontend you configure in YAML, running on the edge.

A screen in your app often needs three or four API calls, and uses a handful of fields from each. With stackpose you describe that screen once, in `stackpose.yaml`: the calls it makes and the shape it wants back. It runs as a Cloudflare Worker in your own account. Your app makes one call, and the Worker calls your APIs in parallel, joins their answers and sends back only the fields the screen shows. It's made for mobile and web teams with little or no backend help.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/one-call-dark.svg">
  <img src="docs/images/one-call-light.svg" alt="An app sends one request to stackpose, which calls a users, a posts and an albums API in parallel and sends back one small response" width="760">
</picture>
</p>

## See it working

[stackpose-demo](https://github.com/nodediggity/stackpose-demo) is a deployed stackpose backend at `demo.stackpose.dev` and an iOS app that calls it, with a screen for each feature: composing upstreams, failures, stale caching, app versions and token checks. Each screen shows what the app gets and what stackpose did to make it. The repository has curl commands to try every route.

## Quick start

```sh
npx stackpose init my-app
cd my-app
npm install
npm run dev
```

`init` makes a project with a config, a Worker entry, `wrangler.toml` and a GitHub workflow. `npm run dev` serves it on http://localhost:8787 and rebuilds whenever you save. Open http://localhost:8787/users/1/overview, then change `stackpose.yaml` to call your own APIs. When you're ready to put it on Cloudflare:

```sh
npx wrangler login
npm run deploy
```

The project's workflow checks every pull request with the [stackpose GitHub Action](action/README.md), and deploys `main` once you've added your Cloudflare secrets to the repository.

## Requirements

- Node 22.18 or later. A project made by `init` needs Node 22.19, because Wrangler does.
- A Cloudflare account to deploy to. The free plan is enough to start.

## A route

This config serves `GET /users/:id/overview`. It reads a user and their latest posts, and answers with two fields:

```yaml
version: 1

upstreams:
  api:
    baseUrl: https://jsonplaceholder.typicode.com

routes:
  - path: /users/:id/overview
    steps:
      user:
        upstream: api
        path: "/users/${request.params.id}"
      posts:
        upstream: api
        path: /posts
        query: { userId: "${request.params.id}", _limit: "3" }
        onError: omit      # if posts fails, the screen still gets the user
    respond:
      name: $user.name
      latestPosts:
        $map: $posts
        to: { id: $.id, title: $.title }
```

`user` and `posts` don't read each other's answers, so they run at the same time. A step that read `${user.id}` would wait for `user` instead. `respond` picks what the app gets back, and everything else the APIs sent stays behind. `npx stackpose validate` checks a config like this one, and points to the line of anything wrong.

## Documentation

- [Configuration](docs/configuration.md): upstreams, routes, steps, and reading values with `${...}`.
- [Responses](docs/responses.md): shaping what the app gets back, with `$map` and the shaping functions.
- [Failures and timeouts](docs/failures.md): `onError`, time limits, retries, and the errors the app gets.
- [Checking the app's token](docs/tokens.md): refusing requests without a valid sign-in token, and reading its claims.
- [Signing in to upstreams](docs/upstream-auth.md): forwarding the app's token, keys, OAuth2 client credentials and secrets.
- [App versions](docs/app-versions.md): answering each app version differently.
- [Caching](docs/caching.md): keeping a route's answer for a while.
- [OpenAPI for typed clients](docs/openapi.md): a document your app's client can be generated from.
- [The command line](docs/command-line.md): `init`, `validate`, `build` and `dev`.
- [Deploying](docs/deploying.md): from your laptop or GitHub, and why install scripts are blocked.
- [Timing, metrics and logs](docs/observability.md): `Server-Timing`, Analytics Engine and log lines.
- [How it works](docs/how-it-works.md): one request through the Worker, and what stackpose never does with your data.

The [docs index](docs/README.md) also lists the packages' own pages, and the guides for working on stackpose.

## Packages

| Package | What it is |
|---|---|
| [`stackpose`](https://www.npmjs.com/package/stackpose) | The command line, which makes, checks, builds and runs a project |
| [`@stackpose/cloudflare`](https://www.npmjs.com/package/@stackpose/cloudflare) | Turns a config into a Cloudflare Workers module |
| [`@stackpose/core`](https://www.npmjs.com/package/@stackpose/core) | The engine, which checks a config and serves its routes using only web-standard APIs |

Each one is published by this repository's release workflow, with npm provenance.

## Building from source

```sh
git clone https://github.com/nodediggity/stackpose.git
cd stackpose
npm ci
npm test
```

`npm test` type-checks every package and runs every test, straight from the TypeScript source.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers setting up, testing and opening a pull request. CI tests every change on Node 22.18 and 26, and runs a starter project on the real Workers runtime. To report a security problem, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
