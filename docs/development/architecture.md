# Architecture

stackpose is an npm workspace with three packages, the GitHub Action and the website.

| Folder | Package | What it is |
|---|---|---|
| `packages/core` | `@stackpose/core` | The engine. It checks a config and serves its routes, using only web-standard APIs. |
| `packages/cloudflare` | `@stackpose/cloudflare` | `createWorker`, which turns a config into a Workers module. |
| `packages/cli` | `stackpose` | The command line, and the starter project in `templates/basic`. |
| `action` | | The GitHub Action, a composite action that runs the CLI. |
| `site` | | stackpose.com, plain HTML and CSS published by GitHub Pages. |
| `scripts` | | The schema writer, the starter check and the release checks. |

## What may depend on what

The engine is at the bottom, and depends on nothing:

- **The engine has no runtime dependencies and imports no Node modules,** so it runs anywhere with `fetch`, `Request`, `Response` and Web Crypto.
- **The adapter depends only on the engine.**
- **The CLI depends on the engine and on `yaml`.** `stackpose dev` runs the project's own Wrangler, rather than bringing one.

`test/architecture.test.ts` checks the first two, so a change that breaks them fails. A new runtime dependency anywhere needs a good reason, given in the pull request.

## Inside the engine

Each file in `packages/core/src` does one job:

| File | What it does |
|---|---|
| `schema.ts` | A small library for describing the config's format. The validator and the JSON Schema are both made from one description. |
| `config.ts` | The format itself, and `validateConfig`. |
| `template.ts`, `references.ts` | Reading `${...}` and `$` references, and checking each is allowed where it's used. |
| `plan.ts` | Which steps each step reads, and the order they run in. |
| `routes.ts` | Matching a request's path to a route. |
| `incoming.ts` | Reading the app's request. |
| `request.ts`, `render.ts` | Building each step's request from its templates. |
| `response.ts` | Reading an upstream's answer, within its size limit. |
| `run.ts` | Running a route's steps: timeouts, retries, `onError` and the time limit. |
| `shape.ts` | Building the response from `respond`. |
| `handler.ts` | `createHandler`, which ties it together for one request. |
| `token.ts`, `cache.ts`, `semver.ts`, `openapi.ts` | OAuth2 tokens, cache keys, app versions and the OpenAPI document. |
| `jwt.ts`, `jwks.ts` | Checking the app's token against the issuer's keys, and fetching and keeping those keys. |

The engine never reads the clock or calls `fetch` directly: the handler is given a `fetch`, and a clock with `now` and `wait`. That's what lets the tests control time and upstreams completely.

## Running from source

Each package's `exports` has a `@stackpose/source` condition pointing at its `src`. The tests run with `--conditions=@stackpose/source`, so Node runs the TypeScript directly, with no build first. Published packages use `dist`, which `npm run build` writes.

Node strips the types and runs the rest as it is, so the code uses only TypeScript that can be stripped: no enums, namespaces or parameter properties. The type-check enforces this.

## The JSON Schema

`packages/core/schema/stackpose.schema.json` gives editors completion and checking for `stackpose.yaml`. It's written by `npm run schema` from the same description as the validator, so the two can't disagree. A test fails if the file is out of date.
