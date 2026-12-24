# Contributing

Thanks for helping out. stackpose runs in front of other people's APIs, holding their credentials, so it has to be small enough to read and well tested. We'd like to keep it that way: no runtime dependencies in the core or the Cloudflare adapter, and only web-standard APIs in the core.

## Set up

You need Node 22.18 or later.

```sh
git clone https://github.com/nodediggity/stackpose.git
cd stackpose
npm ci
```

The repository is an npm workspace with three packages:

| Package | Folder | What it is |
|---|---|---|
| `@stackpose/core` | `packages/core` | The engine: validates a config and serves its routes, on web-standard `fetch` only |
| `@stackpose/cloudflare` | `packages/cloudflare` | Turns a config into a Cloudflare Workers module |
| `stackpose` | `packages/cli` | The command line: scaffold, validate, build and run a project |

`action/` holds the GitHub Action, and `site/` the website.

## Build and test

```sh
npm test
```

This type-checks every package and its tests with `tsc -b`, then runs the tests with `node --test`. Tests run from the TypeScript source, with no build first: each package's `@stackpose/source` export condition points at its `src`. It must pass with no warnings. CI runs the same command for every pull request on Node 22.18 and 26.

`npm run build` writes each package's `dist`, which is what gets published.

The editor's JSON Schema, `packages/core/schema/stackpose.schema.json`, is generated from the same description of the format as the validator. After changing the format, run `npm run schema` to write it again; a test fails until you do.

## Make a change

- Write the test first. Every change to behaviour comes with a test that fails without it.
- Tests must not depend on time passing. Inject the clock or timer instead of sleeping.
- Use only syntax Node can strip: no enums, namespaces or parameter properties. The type-check enforces this.
- Import relative files with their `.ts` extension.
- The core may not use Node's modules or any runtime dependency, and the Cloudflare adapter may depend only on the core. Tests in `test/architecture.test.ts` enforce both. A new runtime dependency anywhere needs a good reason, stated in the pull request.
- Keep code comments few: only a reason or contract the code can't show.
- Match the style of the code around your change.

## Pull requests and issues

1. Fork and create a branch from `main`.
2. Make your change, then run `npm test`.
3. Open a pull request with a title and description as below. Say how you tested it, including the Node versions.

A pull request needs the `test` check to pass, and a review from the code owner.

A pull request's title is its slice's number and name, as its branch is named: the branch `002_repository` becomes `002: Repository`. Use sentence case, with no full stop, in at most 72 characters.

An issue's title is a plain sentence saying what goes wrong, as you see it, or what you'd like.

A description starts with a summary of one or two sentences, then fills in the template's sections, one point to a bullet. Say what changed and why, not how you got there.

## Releasing

Releases are made by the maintainer. Every package shares one version.

1. On a branch, set the new version in each `packages/*/package.json`, and the `@stackpose/*` dependencies to it. Run `npm install` to update the lockfile.
2. Write `release-notes/<version>.md`: what the release changes, for people using stackpose. The GitHub release shows it above the list of pull requests.
3. Open a pull request, and merge it once `test` passes.
4. Tag the merge on `main` and push the tag:

   ```sh
   git switch main && git pull --ff-only
   git tag v1.2.3
   git push origin v1.2.3
   ```

5. The `Release` workflow waits in the `release` environment. Approve it there. Before publishing, it checks that the tag is on `main`, that it matches every package's version and has notes, and that the tests pass. It then publishes `@stackpose/core`, `@stackpose/cloudflare` and `stackpose` to npm with provenance, and makes the GitHub release. If it stops partway through, run it again: packages already published at that version are skipped.
6. Move the `v1` tag, which projects can use for the Action, to the release. Only an admin can:

   ```sh
   git tag -f v1 v1.2.3
   git push -f origin v1
   ```

Once npm lists the workflow as each package's trusted publisher (this repository, `release.yml` and the `release` environment), no npm token is needed. Until then, the workflow signs in with the `release` environment's `NPM_TOKEN` secret.

## Reporting a security problem

Please don't open an issue. See [SECURITY.md](SECURITY.md).

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
