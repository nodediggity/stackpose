# Testing

## Running the tests

```sh
npm test
```

This type-checks every package and test with `tsc -b`, then runs every test with `node --test`, straight from the TypeScript source. It must pass with no warnings on Node 22.18, the oldest supported version, and on the current Node. With [fnm](https://github.com/Schniz/fnm):

```sh
fnm exec --using=22.18.0 npm test
```

Each test has 5 seconds. A test that needs longer is waiting for something it should control instead.

## The starter check

```sh
npm run build
npm run check:starter
```

This packs the three packages, makes a starter project from them as `init` would, installs it with every install script blocked, then validates, builds and bundles it, and runs it with `wrangler dev` on workerd, the real Workers runtime. It checks the starter route answers, and that a saved change is served. It needs Node 22.19 or later, because Wrangler does, and takes about a minute.

## Where tests go

| Folder | Tests |
|---|---|
| `packages/core/test` | The engine. Named for what they cover: `config-*` for validation, `run-*` for running steps, `handler-*` for whole requests. |
| `packages/cloudflare/test` | `createWorker`. |
| `packages/cli/test` | The commands and the starter template. |
| `test` | The repository as a whole: the architecture rules, the packages' metadata, the docs, the site, CI and releases. |

## Writing a test

- **Write the test first,** and see it fail for the reason you expect before making it pass.
- **Never wait for time to pass.** Give the code a fake clock and move it by hand. `packages/core/test/fake-upstream.ts` has an upstream whose answers the test controls, one call at a time.
- **Check a test can fail.** For a test that passes at once, such as a guard, break the code on purpose and check the test catches it, then put the code back.
- **One behaviour to a test,** with a name that says what it checks.

## The docs are tested too

`test/docs.test.ts` checks every Markdown file: each link and `#anchor` resolves, each whole config passes the validator, each `stackpose` command shown is real, and each page in `docs/` is listed.
