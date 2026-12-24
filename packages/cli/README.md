# stackpose

The command line for [stackpose](https://stackpose.com), a backend-for-frontend you configure in YAML and run as a Cloudflare Worker.

```sh
npx stackpose init my-app
```

## Commands

| Command | What it does |
|---|---|
| `stackpose init [folder]` | Makes a starter project: `stackpose.yaml`, a Worker entry, `wrangler.toml`, a GitHub workflow, and an `.npmrc` that stops dependencies' install scripts from running. It never overwrites a file. |
| `stackpose validate [file]` | Checks a config, `stackpose.yaml` by default, and lists every problem as `file:line:col  message`, with a suggestion where it can guess what you meant. |
| `stackpose build [file]` | Checks a config and writes it as JSON for the Worker, `.stackpose/config.json` beside it unless `--out` says where. `--openapi <path>` also writes an OpenAPI 3.1 document, for one app version with `--app-version <v>`. |
| `stackpose dev [file]` | Builds, runs `wrangler dev`, and builds again on each save. Anything after `--` goes to wrangler. |
| `stackpose help` | Shows the commands. |
| `stackpose --version` | Shows the version. |

`validate` and `build` exit with 0 when the config is valid, 1 when it has problems, and 2 when the command couldn't run.

A project made by `init` has the scripts `npm run dev`, `npm run validate`, `npm run build` and `npm run deploy`.

## Documentation

- [The command line](https://github.com/nodediggity/stackpose/blob/main/docs/command-line.md), with what each command prints.
- [All the docs](https://github.com/nodediggity/stackpose/blob/main/docs/README.md): the config, secrets, app versions, caching and OpenAPI.
- [The GitHub Action](https://github.com/nodediggity/stackpose/blob/main/action/README.md), which runs `validate` and `build` on every pull request.

Needs Node 22.18 or later. [MIT](https://github.com/nodediggity/stackpose/blob/main/LICENSE).
