# Deploying

A project made by `stackpose init` deploys to your own Cloudflare account, from your laptop or from GitHub.

## From your laptop

```sh
npx wrangler login
npm run deploy
```

`npm run deploy` validates and builds the config, then runs `wrangler deploy`. The Worker's name and settings are in `wrangler.toml`. Set each secret the config uses before the first deploy, with `npx wrangler secret put NAME`. See [Signing in to upstreams](upstream-auth.md#secrets).

## From GitHub

The starter's `.github/workflows/deploy.yml` (or `stackpose-<name>.yml` at the repository's root, for a project in a folder of one; see [init](command-line.md#in-a-folder-of-a-repository)) checks every pull request with the [stackpose GitHub Action](../action/README.md), which validates the config (each problem shows on its line), builds it, and bundles the Worker with `wrangler deploy --dry-run`. On `main` it deploys with Cloudflare's Action, which needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Each pull request also gets a [preview](#previews).

## Previews

Each pull request gets a Worker of its own to try, a [Workers Preview](https://developers.cloudflare.com/workers/previews/) named `pr-<number>`. Once `check` passes, the workflow deploys it, and the pull request shows a **View deployment** button with its address. Each new push updates it. When the pull request closes, merged or not, `wrangler preview delete` deletes it.

- **Configuration:** Wrangler deploys a preview only when `wrangler.toml` has a `[previews]` block. The starter's is empty, and a project made before 1.3.1 needs one added. A preview gets none of the top level's `vars` or bindings, so give it its own in the block, pointed at test resources. A project that [keeps answers in KV](caching.md#keeping-answers-in-kv) needs a KV namespace for previews there, or its `store: kv` routes answer 500 in every preview.
- **Secrets:** a preview has none of production's secrets. Give every new preview the ones your config reads with `${env.NAME}`, once, with `npx wrangler preview base-config secret put NAME`, or in the Worker's preview settings on the Cloudflare dashboard. A change reaches only previews made after it. To set one for a single preview, use `npx wrangler preview secret put NAME --name pr-<number>`.
- **Upstreams:** a preview calls the same upstreams as production, since each upstream's `baseUrl` is fixed in the config. A preview that writes changes real data.
- **Forks:** a pull request from a fork gets no preview, because GitHub gives it none of the repository's secrets. The workflow says so in a notice. It never uses `pull_request_target`, which would run a stranger's code with your secrets.
- **Who can open one:** a preview's address is public, like any `workers.dev` address. To ask visitors to sign in, put [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/applications/configure-apps/self-hosted-public-app/) in front of your Worker's previews.
- **Limits:** Cloudflare keeps 100 previews per Worker on the free plan and 500 on paid ones, deleting the oldest beyond that.

Workers Previews are in open beta at Cloudflare, so the details may change.

## When an upstream is one of your own Workers

Cloudflare doesn't let a Worker fetch another Worker on the same zone, which includes your account's `workers.dev` subdomain: the step fails with `upstream_status` and a 404, though the upstream answers when you call it yourself. Add this to `wrangler.toml` so stackpose's calls go out as any other request would:

```toml
compatibility_flags = ["global_fetch_strictly_public"]
```

An upstream on another account, or on a zone that isn't the Worker's, needs nothing.

## Rate limiting

One request to stackpose can make as many calls as its route has steps, up to 20, so a flood of requests to it is a bigger flood at your APIs. stackpose doesn't limit how often anyone calls it: put a [rate limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/) in front of the Worker, on its custom domain, and keep your APIs' own limits. A cached route helps only for requests it can answer from the cache.

## Install scripts

A package can run a script of its own when it's installed, and that's how most attacks through npm run their code. So a project made by `init` blocks them: its `.npmrc` holds `ignore-scripts=true`, and every install in the starter's workflow and the stackpose Action is `npm ci --ignore-scripts`. Scripts you run by name, such as `npm run dev` and `npm run deploy`, still run.

stackpose's own packages have no install scripts, and nothing a project needs today depends on one: esbuild and workerd, which Wrangler brings, get their binaries from platform packages. If a package you add does need its script, read it first, then run just that one:

```sh
npm rebuild <package> --ignore-scripts=false
```

Don't turn `ignore-scripts` off for the whole project.
