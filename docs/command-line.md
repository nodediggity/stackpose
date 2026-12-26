# The command line

The `stackpose` command makes, checks, builds and runs a project. Run it with `npx stackpose`, or through the scripts in a project made by `init`.

| Command | What it does |
|---|---|
| `stackpose init [folder]` | Makes a starter project. |
| `stackpose validate [file]` | Checks a config. |
| `stackpose build [file]` | Checks a config and writes it as JSON for the Worker. |
| `stackpose dev [file]` | Serves the project locally, building it again on each save. |
| `stackpose help` | Shows the commands. |
| `stackpose --version` | Shows the version. |

`[file]` is `stackpose.yaml` in the current folder unless you give another.

## init

```sh
npx stackpose init my-app
```

Makes a project in `my-app`, or in the current folder if you leave the name out:

| File | What it is |
|---|---|
| `stackpose.yaml` | The config, with one route that calls a public test API, and comments showing the other features. |
| `src/worker.ts` | The Worker, which serves the built config with `@stackpose/cloudflare`. |
| `wrangler.toml` | The Worker's name and settings, for Wrangler. |
| `package.json` | The project's dependencies and scripts. |
| `tsconfig.json` | TypeScript settings for the Worker. |
| `.github/workflows/deploy.yml` | Checks pull requests, gives each one a preview Worker, and deploys `main`. See [Deploying](deploying.md#from-github). |
| `.npmrc` | Stops dependencies' install scripts from running. See [Install scripts](deploying.md#install-scripts). |
| `.gitignore` | Leaves out `node_modules` and the build. |

`init` never overwrites a file. If one is already there, it leaves it alone and says what to do instead.

### In a folder of a repository

GitHub reads workflows only at a repository's root. So when the folder is inside a git repository but isn't its root, as in `npx stackpose init backend` in a repository that also holds an app, `init` writes the workflow at the root as `.github/workflows/stackpose-<name>.yml`. It's the same workflow, set to:

- run in the folder, with `working-directory` for its commands, the stackpose Action and Cloudflare's Action
- run only for changes to the folder or to itself, so changes elsewhere in the repository don't deploy it
- use concurrency groups named after the project, so two projects in one repository don't cancel each other's runs

`<name>` is the project's name, from the folder's name. Outside a repository, or at its root, the workflow goes in the project as `.github/workflows/deploy.yml`.

The project has four scripts: `npm run dev`, `npm run validate`, `npm run build` and `npm run deploy`.

## validate

```sh
npx stackpose validate
```

Checks the config and lists every problem with its line and column, with a suggestion where it can guess what you meant:

```
✗ stackpose.yaml has 1 problem:
  stackpose.yaml:16:5  upstreams.api.timout: is not a known key (did you mean "timeout"?)
```

GitHub shows each problem on its line in a pull request, through the [stackpose GitHub Action](../action/README.md).

## build

```sh
npx stackpose build
npx stackpose build --openapi openapi.json
```

Checks the config, then writes it as JSON for the Worker, to `.stackpose/config.json` beside the config unless `--out <path>` says where. It never leaves half a file behind.

`--openapi <path>` also writes an OpenAPI 3.1 document of the routes, for one app version with `--app-version <v>`. See [OpenAPI](openapi.md).

## dev

```sh
npx stackpose dev
```

Builds the config, runs `wrangler dev`, and builds again each time you save the config, so the local Worker always serves the latest version. Anything after `--` goes to Wrangler, such as `npx stackpose dev -- --port 9000`.

## Exit codes

`validate` and `build` exit with:

| Code | Means |
|---|---|
| 0 | The config is valid. |
| 1 | The config has problems. |
| 2 | The command couldn't run, such as when the file is missing. |
