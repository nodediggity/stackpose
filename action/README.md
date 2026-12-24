# stackpose check

A GitHub Action that checks a stackpose project on every pull request: it validates the config, showing each problem on its line of the pull request, builds it, and proves the Worker bundles with `wrangler deploy --dry-run`. It never deploys and takes no secrets.

```yaml
name: stackpose

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: nodediggity/stackpose/action@v1.1.0
```

`stackpose init` writes this workflow for you, with the Action at the version of the CLI that made the project, and a `deploy` job that deploys from `main` with Cloudflare's own Action.

## Inputs

| Input | Default | What it is |
|---|---|---|
| `working-directory` | `.` | The project's folder, relative to the repository |
| `config` | `stackpose.yaml` | The config, relative to `working-directory` |
| `node-version` | `22` | The Node.js version to set up |
| `openapi` | none | Where to write the OpenAPI document, relative to `working-directory` |

## Outputs

| Output | What it is |
|---|---|
| `config-json` | The built config's path |
| `openapi` | The OpenAPI document's path, when `openapi` was given |

To keep the OpenAPI document with the run, for a client repository to fetch, give the step an `id` and `openapi: openapi.json`, then pass `${{ steps.<id>.outputs.openapi }}` as the `path` of an `actions/upload-artifact` step.

## What it runs

In `working-directory`: it sets up Node with npm's cache, then runs `npm ci --ignore-scripts`, `stackpose validate`, `stackpose build` and `wrangler deploy --dry-run`. No dependency's install script runs, whatever the project's `.npmrc` says. Commit the project's `package-lock.json`, since `npm ci` needs it, and keep the project inside the repository: npm's cache is keyed on that lockfile, and `setup-node` only reads files in the repository.

## Running it safely

- Give the job `permissions: contents: read`; the Action needs nothing more.
- Run it on `pull_request`, never `pull_request_target`: the second runs a fork's code with the base repository's secrets.
- Its inputs reach the shell only through environment variables, so an input can't run a command.
- Pin it to a release, as `@v1.1.0`, so a project only changes when you change it.
