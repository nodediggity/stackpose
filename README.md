# Stackpose

[![CI](https://github.com/nodediggity/stackpose/actions/workflows/ci.yml/badge.svg)](https://github.com/nodediggity/stackpose/actions/workflows/ci.yml)

> A backend-for-frontend you configure in YAML, running on the edge.

Describe a screen in `stackpose.yaml`: the upstream calls it needs and the shape it wants back. Stackpose turns that into a Cloudflare Worker in your own account. One call from your app fans out to your APIs in parallel, joins the results and returns only the fields the screen renders. It's for mobile and web teams with little or no backend capacity, and for screens that stitch several REST calls together.

**Status:** being built, and not usable yet. Nothing is published to npm. The packages in this repository are empty for now.

## Getting Started

```sh
git clone https://github.com/nodediggity/stackpose.git
cd stackpose
npm ci
npm test
```

`npm test` type-checks every package and runs the tests, straight from the TypeScript source.

## Requirements

- Node 22.18 or later

CI tests every change on Node 22.18 and 26.

## Common Tasks

```sh
npm test         # type-check, then run every test
npm run build    # compile each package to its dist folder
```

The repository is an npm workspace with three packages:

| Package | What it is |
|---|---|
| `packages/core` | The engine: validates a config and serves its routes, on web-standard `fetch` only |
| `packages/cloudflare` | Turns a config into a Cloudflare Workers module |
| `packages/cli` | The `stackpose` command: scaffold, validate and build a project |

## Contributing

Building, testing and pull request guidance lives in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE).
