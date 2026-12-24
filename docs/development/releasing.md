# Releasing

A release is a version tag on `main`. Releases are made by the maintainer, and every package shares one version.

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

## What the workflow checks

`scripts/release-check.ts` stops the release before anything is published if the tag isn't a version like `v1.2.3`, if any package's version differs from it, or if `release-notes/<version>.md` is missing or empty. `test/packages.test.ts` already makes sure the packages depend on each other at exactly their shared version, and that each publishes only what it should.
