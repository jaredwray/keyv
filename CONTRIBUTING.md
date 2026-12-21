# Contributing
When contributing to this repository, please first discuss the change you wish to make via issue, email, or any other method with the owners of this repository before making a change.

Please note we have a [Code of Conduct](CODE_OF_CONDUCT.md), please follow it in all your interactions with the project.

We release new versions of this project (maintenance/features) on a monthly cadence so please be aware that some items will not get released right away.

# Pull Request Process
You can contribute changes to this repo by opening a pull request:

1) After forking this repository to your Git account, make the proposed changes on your forked branch.
2) Run tests and linting locally.
	- [Install and run Docker](https://docs.docker.com/get-docker/) if you aren't already. NOTE: on docker set `enable host networking` to true as it is required for the Redis and Valkey cluster tests.
	- Install `aws cli` as you will need it to run dynamodb tests.
	- Install Node.js 22 or later (we test against Node 22, 24, and 26).
	- Enable [Corepack](https://github.com/nodejs/corepack) with `corepack enable` so the pnpm version pinned in the `packageManager` field of `package.json` (pnpm 11) is used automatically, then run `pnpm install`. NOTE: on Node 25+ Corepack no longer ships with Node, so install it first with `npm install -g corepack`.
	- Run `pnpm test:services:start`, allow for the services to come up.
	- Run `pnpm test`.
3) Commit your changes and push them to your forked repository.
4) Navigate to the main `keyv` repository and select the *Pull Requests* tab.
5) Click the *New pull request* button, then select the option "Compare across forks"
6) Leave the base branch set to main. Set the compare branch to your forked branch, and open the pull request.
7) Once your pull request is created, ensure that all checks have passed and that your branch has no conflicts with the base branch. If there are any issues, resolve these changes in your local repository, and then commit and push them to git.
8) Similarly, respond to any reviewer comments or requests for changes by making edits to your local repository and pushing them to Git.
9) Once the pull request has been reviewed, those with write access to the branch will be able to merge your changes into the `keyv` repository.

If you need more information on the steps to create a pull request, you can find a detailed walkthrough in the [Github documentation](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request-from-a-fork)

# Integration Tests

Integration tests use real hosted services, for example Amazon S3 or Azure Blob Storage. The usual tests use Docker or emulators. Integration tests find the differences between the real service and the emulator. The default test run and the pull request checks do not include them, because they need cloud accounts.

The `integration-tests` workflow runs them. A maintainer starts it by hand from the Actions tab and selects one target or `all`. Each target is one adapter on one service, for example `object-storage-s3`.

## Make the GitHub environment

All targets use one GitHub environment, `integration-tests`. Make it one time:

1. Go to **Settings > Environments** and click **New environment**.
2. Set the name to `integration-tests`.
3. Under **Deployment branches and tags**, select **Selected branches and tags** and add `main`. Do not skip this step.
4. Optional: add **Required reviewers**. Then a person must approve each run.

The cloud trust policies accept only tokens with the subject `repo:jaredwray/keyv:environment:integration-tests`, so a fork cannot get the credentials. The branch rule of step 3 stops a workflow on a different branch of this repository. Without the rule, a person who can push a branch can change the workflow and get the credentials and the secrets.

Set each variable and secret in this environment, not in the repository. You can use the GitHub CLI:

```bash
gh variable set S3_BUCKET --env integration-tests --body "keyv-integration-test"
```

```bash
gh secret set R2_SECRET_ACCESS_KEY --env integration-tests
```

The `test/integration/README.md` file of each package gives the setup of its services and the names of its variables and secrets.

| Package | Targets | Setup |
| --- | --- | --- |
| `@keyv/object-storage` | `object-storage-s3`, `object-storage-r2`, `object-storage-azure`, `object-storage-gcs` | [storage/object-storage/test/integration/README.md](storage/object-storage/test/integration/README.md) |

## Add integration tests to a package

1. Put the tests in `test/integration/` of the package.
2. Add `vitest.integration.config.ts`. Include only `test/integration/*.test.ts`, and do not set `retry`.
3. Add the script `"test:integration": "vitest run --config vitest.integration.config.ts"`.
4. Skip the tests when the variables of the service are not set. Then `pnpm test:integration` passes on a computer without cloud accounts.
5. Write each object or key under a prefix that is unique for each run. Remove the data at the end of the run, and fail when the removal fails.
6. Add a target to `.github/workflows/integration-tests.yaml`:
   - Add it to the `target` options and to the `all` list.
   - Add a test step with `if: matrix.target == '<target>'`.
   - In the step, fail when a variable or a secret is empty. Then a job cannot pass without its tests.
7. Use OIDC when the service supports it, so that the service needs no secret. Use a secret only when the service has no OIDC sign-in.
8. Give the identity only the permissions that the tests need, on a bucket, table, or namespace only for these tests.
9. Write the setup in `test/integration/README.md`, and add a row to the table above.

# Updating Packages

We use `pnpm outdated` to check for outdated dependencies across the monorepo. When updating packages, we follow a cautious approach to avoid potential issues with newly released versions.

## Why We Use `minimumReleaseAge: 10080`

In our `pnpm-workspace.yaml`, we have configured `minimumReleaseAge: 10080` (7 days in minutes), with `minimumReleaseAgeStrict: true` so a too-new version fails closed instead of falling back. This setting ensures that when running `pnpm update`, only packages that have been published for at least 7 days will be considered for updates.

This approach provides several benefits:

1. **Stability**: Newly published packages may contain undiscovered bugs or breaking changes. Waiting 7 days allows the community to identify and report issues.
2. **Security**: Malicious packages are often detected and removed within the first few days of publication. This delay provides a buffer against supply chain attacks.
3. **Reliability**: It gives package maintainers time to publish patch releases if critical issues are found shortly after a release.

To check for outdated packages:
```bash
pnpm outdated
```

To update packages (respecting the minimum release age):
```bash
pnpm update
```

# Release Process

Keyv has two release lines: **`main`** (v6, the current major) and the **`v5`** branch (maintenance / LTS). Each line stages to npm through its own GitHub Actions workflow, `.github/workflows/release.yaml` on `main` and `.github/workflows/release-v5.yaml` on `v5`, using **npm staged publishing** with **OIDC trusted publishing** and **provenance**:

- CI never publishes live. It builds, tests, packs each package and runs `pnpm stage publish … --provenance`, which puts the version in npm's stage queue with a provenance attestation.
- A maintainer then approves each staged version on npm with 2FA; only then does it become installable.
- There are no npm tokens anywhere. npm allows several trusted publishers per package, and each workflow needs its own **stage-only** one on npmjs.com (repo `jaredwray/keyv`, environment `release`) before it can stage: `release.yaml` on every package released from `main`, and `release-v5.yaml` on every package released from `v5`, including the v5-only `@keyv/serialize`.

| | `main` (v6) | `v5` branch |
| --- | --- | --- |
| Workflow | `release.yaml` | `release-v5.yaml` |
| Versioning | Every package shares one version (`pnpm version:sync`) | Each package keeps its own version |
| Trigger | Publishing a GitHub Release from a tag on `main` (`vX.Y.Z`, `vX.Y.Z-beta.N`) | Manual **Run workflow** from the `v5` branch (`workflow_dispatch`); GitHub Releases do not publish |
| What gets staged | Every package whose exact version is not on npm yet | Only the packages whose version is ahead of npm |
| Dist-tag | From the version and `LATEST_MAJOR`: pre-release → its channel (`beta`, `rc`), current major → `latest`, older major → `v{major}-lts` | Never `latest`: stable → `v{major}-lts`, pre-release → its channel (`v{major}-{channel}` when a newer major owns it); a tag is never moved backwards |
| Script | `scripts/release-publish.ts` (`pnpm test:scripts`) | `scripts/release.mjs` (`pnpm test:release`, `pnpm release:dry`) |
| Release notes | The GitHub Release | `changelog/<name>.md` on the `v5` branch |

## Releasing v6 from `main`

1. Open a release PR: set the new version in the root `package.json`, run `pnpm version:sync` so every workspace package matches, and merge it. For the first stable release of a new major (for example `7.0.0`), also bump `LATEST_MAJOR` in the `publish` job of `.github/workflows/release.yaml` to that major in the same PR; with the old value the release is staged under `v{major}-lts` and `latest` stays on the previous major.
2. Create a GitHub Release from a new tag on `main` (for example `v6.1.0` or `v6.1.0-beta.1`). Publishing it runs the `release` workflow from that tag: build, the full test suite, the Aikido release scan, the release-logic tests, then the stage step. A tag whose commit is not on `main` is refused, versions already on npm are skipped, and a release that would move `latest` backwards is refused.
3. Approve the staged versions on npm (see [Approving staged versions](#approving-staged-versions-both-lines)).

To preview without staging anything: Actions → `release` → **Run workflow** (Dry run is on by default). A run from any branch other than `main` is always a dry run.

## Releasing v5 from the `v5` branch

1. Open a release PR against `v5`: bump `version` in each package that has unreleased changes (never `6.0.0` or higher — the script refuses it), add `changelog/<name>.md`, and merge.
2. Actions → `release-v5` → **Run workflow** → set "Use workflow from" to **`v5`**. Leave **Dry run** checked first: the job summary shows the stage plan (which packages would be staged, under which dist-tag, and which are skipped) and packaging is validated. Then run it again with Dry run unchecked to stage for real. Any ref other than `v5` is forced to a dry run. GitHub offers **Run workflow** only for workflows on the default branch and runs the copy on the branch you pick, so `main` carries a copy of `release-v5.yaml` just to list it; run from `main`, that copy fails without staging anything.
3. Approve the staged versions on npm, dependencies first (`@keyv/serialize` → `keyv` → adapters).
4. Optionally create a GitHub Release tagged `v5-YYYY-MM-DD` for release notes. It publishes nothing: a GitHub Release runs the workflows at the tag's commit, `release-v5.yaml` has no `release` trigger, and `release.yaml` refuses any tag whose commit is not on `main`.

The full v5 runbook, including re-run and recovery rules, is in `changelog/README.md` on the `v5` branch.

## Approving staged versions (both lines)

With pnpm 11.25 or later (or npm 11.15 or later) and an npm login that has 2FA:

```bash
pnpm stage list                 # staged versions awaiting approval
pnpm stage view <stage-id>      # verify version, dist-tag and provenance
pnpm stage approve <stage-id>…  # promote to the registry; one OTP covers a batch
pnpm stage reject <stage-id>    # discard a staged version
```

The **Staged Packages** tab on npmjs.com does the same. A few rules:

- Approve promptly and in dependency order. The dist-tag is fixed when a version is staged and applied when it is approved, so if `latest` has moved to a newer major in between, reject the staged version and re-run the release so the tag is recomputed.
- Never approve a package whose workspace dependency was not staged or approved.
- Staged versions are not visible in the public registry, so re-running a release before approving reports them as conflicts. Approve or reject them in the queue rather than re-staging.
- Verify afterwards with `npm view keyv dist-tags` (or the package in question).
- Each release workflow runs one at a time with a FIFO queue, so a run started while another run of the same workflow is in flight waits for it to finish rather than running alongside it.
- A brand-new package cannot be staged, and trusted publishing cannot create it. Creating it on npm is the one exception to "never publish directly": a maintainer publishes its first version by hand with 2FA, then adds the stage-only trusted publisher for its line's workflow on npmjs.com; every later version goes through the workflow.

# Code of Conduct
Please refer to our [Code of Conduct](https://github.com/jaredwray/keyv/blob/main/CODE_OF_CONDUCT.md) readme for how to contribute to this open source project and work within the community. 
