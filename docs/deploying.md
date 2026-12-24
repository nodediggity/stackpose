# Deploying

A project made by `stackpose init` deploys to your own Cloudflare account, from your laptop or from GitHub.

## From your laptop

```sh
npx wrangler login
npm run deploy
```

`npm run deploy` validates and builds the config, then runs `wrangler deploy`. The Worker's name and settings are in `wrangler.toml`. Set each secret the config uses before the first deploy, with `npx wrangler secret put NAME`. See [Signing in to upstreams](upstream-auth.md#secrets).

## From GitHub

The starter's `.github/workflows/deploy.yml` checks every pull request with the [stackpose GitHub Action](../action/README.md), which validates the config (each problem shows on its line), builds it, and bundles the Worker with `wrangler deploy --dry-run`. On `main` it deploys with Cloudflare's Action, which needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## Install scripts

A package can run a script of its own when it's installed, and that's how most attacks through npm run their code. So a project made by `init` blocks them: its `.npmrc` holds `ignore-scripts=true`, and every install in the starter's workflow and the stackpose Action is `npm ci --ignore-scripts`. Scripts you run by name, such as `npm run dev` and `npm run deploy`, still run.

stackpose's own packages have no install scripts, and nothing a project needs today depends on one: esbuild and workerd, which Wrangler brings, get their binaries from platform packages. If a package you add does need its script, read it first, then run just that one:

```sh
npm rebuild <package> --ignore-scripts=false
```

Don't turn `ignore-scripts` off for the whole project.
