# stackpose

[![CI](https://github.com/nodediggity/stackpose/actions/workflows/ci.yml/badge.svg)](https://github.com/nodediggity/stackpose/actions/workflows/ci.yml)

> A backend-for-frontend you configure in YAML, running on the edge.

Describe a screen in `stackpose.yaml`: the upstream calls it needs and the shape it wants back. stackpose turns that into a Cloudflare Worker in your own account. One call from your app fans out to your APIs in parallel, joins the results and returns only the fields the screen renders. It's for mobile and web teams with little or no backend capacity, and for screens that stitch several REST calls together.

## Quick start

You need Node 22.19 or later and a Cloudflare account.

```sh
npx stackpose init my-app
cd my-app
npm install
npm run dev        # serves the starter route on http://localhost:8787, rebuilding on each save
```

Then open `http://localhost:8787/users/1/overview`, and edit `stackpose.yaml` to call your own APIs. When it's ready:

```sh
npx wrangler login
npm run deploy     # validates, builds and deploys the Worker to your account
```

The starter also has a GitHub workflow that checks every pull request and deploys `main`.

## A route

```yaml
routes:
  - path: /users/:id/overview
    steps:
      user:
        upstream: api
        path: "/users/${request.params.id}"
      posts:
        upstream: api
        path: /posts
        query: { userId: "${request.params.id}" }
        onError: omit      # a failing posts call doesn't blank the screen
    respond:
      name: $user.name
      latestPosts:
        $map: $posts
        to: { id: $.id, title: $.title }
```

`user` and `posts` run in parallel, and the app gets back only `name` and `latestPosts`.

## Learn more

- [The guide](packages/cloudflare/README.md): secrets and upstream sign-in, app versions, caching, OpenAPI for typed clients, metrics and errors.
- [The command line](packages/cli/README.md): `init`, `validate`, `build` and `dev`.
- [The GitHub Action](action/README.md), which checks a project on every pull request.
- [The engine](packages/core/README.md), for running stackpose somewhere other than Workers.
- [stackpose.com](https://stackpose.com)

## Packages

| Package | What it is |
|---|---|
| [`stackpose`](packages/cli) | The command line: make, check, build and run a project |
| [`@stackpose/cloudflare`](packages/cloudflare) | Turns a config into a Cloudflare Workers module |
| [`@stackpose/core`](packages/core) | The engine: validates a config and serves its routes, on web-standard `fetch` only |

## Contributing

How to build and test stackpose, and how to send a pull request, is in [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
