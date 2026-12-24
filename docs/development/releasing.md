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

5. **Approve the staging job.** The `Release` workflow waits in the `release` environment. Once approved, it checks that the tag is on `main`, that it matches every package's version and has notes, that npm can stage packages, and that the tests pass. Then it stages each package on npm with provenance, skipping any version that's already live.
6. **Approve each package on npm,** in this order, so no installable package ever depends on one that isn't:
   1. `@stackpose/core`
   2. `@stackpose/cloudflare`
   3. `stackpose`

   Approve them on npmjs.com, or from the terminal. Each approval asks for your two-factor code:

   ```sh
   npm stage list @stackpose/core
   npm stage approve <stage-id>
   ```

7. **Approve the GitHub release job.** It waits in the `npm-approved` environment. It checks each version can be installed from npm, then makes the GitHub release with the notes. npm can take a few minutes to list a version after you approve it; if the job says one isn't there yet, wait, then run the job again.
8. **Move the `v1` tag,** which projects can use for the Action, to the release. Only an admin can:

   ```sh
   git tag -f v1 v1.2.3
   git push -f origin v1
   ```

## Why packages are staged

The workflow can stage a version on npm, but only a maintainer can make it installable, by approving it with two-factor. So a compromised workflow, or someone who takes over a GitHub session, can't put a version on npm by themselves.

No npm token is stored anywhere. Each package lists this workflow as its trusted publisher on npmjs.com: the `nodediggity/stackpose` repository, `release.yml` and the `release` environment, allowed only to **stage publish**. npm signs the workflow in with its OIDC token, and checks it's that workflow before accepting a package. Each package also refuses tokens that bypass two-factor.

Staging needs npm 11.15.0 or later. The workflow uses the newest Node 26, whose npm is new enough, and `scripts/npm-check.ts` stops the release if it isn't.

## If something goes wrong

- **npm refuses to stage a package:** check that package's **Settings › Trusted Publisher** on npmjs.com, then run the staging job again.
- **Staging stops part way:** a version that's already staged can't be staged again. Approve what was staged, or reject it with `npm stage reject <stage-id>`, then run the staging job again. Versions already live are skipped.
- **A staged package is wrong:** reject it with `npm stage reject <stage-id>`, and cancel the GitHub release job. Fix the problem in a new version.

## What the workflow checks

`scripts/release-check.ts` stops the release before anything is staged if the tag isn't a version like `v1.2.3`, if any package's version differs from it, or if `release-notes/<version>.md` is missing or empty. `test/packages.test.ts` already makes sure the packages depend on each other at exactly their shared version, and that each publishes only what it should.
