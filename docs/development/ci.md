# CI

`.github/workflows/ci.yml` runs on every pull request and every push to `main`.

| Job | What it does |
|---|---|
| Build and test | `npm test` on Node 22.18 and 26. |
| Starter project on workerd | The [starter check](testing.md#the-starter-check), on the real Workers runtime. |
| The Action on a starter project | Runs the GitHub Action from this checkout on a starter project, checks its outputs, then gives the config a problem and checks the Action fails. |
| `test` | Passes only if all three passed. It's the one check `main`'s ruleset requires, so the jobs above can change without changing the ruleset. |
| Pages | On `main` only, once `test` passes: publishes `site/` to stackpose.com. |

Every install is `npm ci --ignore-scripts`, so no dependency's install script runs in CI. Actions are pinned to a full commit SHA, with the version in a comment, and checkouts keep no credentials.

## Other workflows

- **`release.yml`** stages a release on npm when a version tag is pushed, and makes the GitHub release once the maintainer has approved it on npm. See [Releasing](releasing.md).
- **The issue and pull request templates** are in `.github`.
