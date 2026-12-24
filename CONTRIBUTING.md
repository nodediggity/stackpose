# Contributing

Thanks for helping out. stackpose runs in front of other people's APIs, holding their credentials, so it has to be small enough to read and tested throughout. We'd like to keep it that way: no runtime dependencies in the engine or the Cloudflare adapter, and only web-standard APIs in the engine.

Everyone taking part agrees to the [code of conduct](CODE_OF_CONDUCT.md). If you find a security problem, report it privately as [SECURITY.md](SECURITY.md) describes, not in an issue.

## Set up

You need Node 22.18 or later. The starter check also needs Node 22.19, because Wrangler does.

```sh
git clone https://github.com/nodediggity/stackpose.git
cd stackpose
npm ci
```

[Architecture](docs/development/architecture.md) explains how the repository is laid out, and what each package may depend on.

## Build and test

```sh
npm test
```

This type-checks everything and runs every test, straight from the TypeScript source, with no build first. It must pass with no warnings on Node 22.18 and on the current Node. If you've changed the CLI, the starter or the adapter, also run the starter project on the real Workers runtime:

```sh
npm run build
npm run check:starter
```

[Testing](docs/development/testing.md) explains both, and where each kind of test goes.

## Make a change

- **Write the test first.** Every change to behaviour comes with a test that fails without it.
- **Never wait for time to pass in a test.** Give the code a fake clock instead of sleeping.
- **Use only TypeScript that Node can strip:** no enums, namespaces or parameter properties. Import relative files with their `.ts` extension.
- **Keep to the dependency rules.** The engine may not use Node's modules or any runtime dependency, and the adapter may depend only on the engine. A new runtime dependency anywhere needs a good reason, given in the pull request.
- **After changing the config's format,** run `npm run schema` to write the editor's JSON Schema again. A test fails until you do.
- **Keep code comments few:** only a reason or contract the code can't show.
- **Keep the docs in step.** [`docs/`](docs/README.md) describes what people using stackpose see, and `docs/development/` how it's built. A test checks every doc's links, configs and commands.
- Match the style of the code around your change.

## Commit messages

Each commit message is one line in the [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) form, `<type>(<scope>): <subject>`. The scope, such as `core`, `cli` or `site`, is optional. Write the subject in lower case and the present tense.

| Type | For |
|---|---|
| `feat` | Something new a user can see or do. |
| `fix` | A bug a user would meet. |
| `refactor` | A change to the code that doesn't change what it does. |
| `test` | Tests alone. |
| `docs` | Documentation alone. |
| `ci`, `build` | The workflows, scripts and package settings. |
| `perf`, `chore` | Speed, and anything else. |

For example: `feat(core): retry 5xx answers with backoff, within the route's budget`.

## Pull requests and issues

1. Fork the repository and create a branch from `main`.
2. Make your change, then run `npm test`.
3. Open a pull request with a title and description as below. Say how you tested it, including the Node versions.

A pull request needs the `test` check to pass, and a review from the code owner.

A pull request's title is its slice's number and name, as its branch is named: the branch `002_repository` becomes `002: Repository`. If your change isn't part of a planned slice, give it a plain title in sentence case, saying what it does. Either way, use no full stop and at most 72 characters.

An issue's title is a plain sentence saying what goes wrong, as you see it, or what you'd like.

A description starts with a summary of one or two sentences, then fills in the template's sections, one point to a bullet. Say what changed and why, not how you got there.

## For maintainers

The maintainers' guides are in `docs/development/`: [architecture](docs/development/architecture.md), [testing](docs/development/testing.md), [CI](docs/development/ci.md) and [releasing](docs/development/releasing.md).

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
