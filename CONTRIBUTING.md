# Contributing to Keyv

Thank you for helping improve Keyv. A small example that shows the problem helps us test a fix.

Anyone can open an issue. Only maintainers and trusted collaborators can open pull requests.
[Read why Jared changed how he accepts open source contributions](https://jaredwray.com/blog/open-source-contributions).

## How to Contribute

Report suspected vulnerabilities privately. Follow the [security policy](SECURITY.md).

For everything else, [search existing issues](https://github.com/jaredwray/keyv/issues) first.
If someone already reported the problem, add your findings there.
Otherwise, [open an issue](https://github.com/jaredwray/keyv/issues/new/choose).

- **Report a bug.** Give the package and runtime versions. Include the smallest example or steps that reproduce the problem. Tell us what you expected and what happened. Include the adapter name and version. For a storage problem, include the backend and its version.
- **Request a feature.** Describe your goal, what you tried, and where the current behavior falls short. Show the result you need.
- **Improve the documentation.** Link to the page or section. Suggest a correction.
- **Share a diagnosis.** Add a possible cause or a test that fails. You do not need to prepare a patch.
- **Verify a fix.** Run the example again. Tell us which version you tested and what happened.

Remove credentials and private data from all examples and logs.

We credit contributors in issues, pull requests, and release notes. We usually release fixes and features once a month.

## Pull Requests for Collaborators

1. Create a branch for the change.
2. [Install Docker](https://docs.docker.com/get-docker/). Start Docker. Enable `host networking` for the Redis and Valkey cluster tests.
3. Install the AWS CLI for the DynamoDB tests.
4. Use a Node.js version that meets the requirement in `package.json`. We test on Node.js 22, 24, and 26.
5. On Node.js 25 or later, install [Corepack](https://github.com/nodejs/corepack) with `npm install -g corepack`.
6. Run `corepack enable` to use the pnpm version that `packageManager` specifies in `package.json`.
7. Run `pnpm install`.
8. Run `pnpm test:services:start`. Wait for the services to start.
9. Run `pnpm test`.
10. For a bug fix, check that the test fails before the fix and passes afterward.
11. Open a pull request. Link the relevant issue. Explain the change and how you verified it.
12. Address review feedback. Resolve conflicts. Make sure all required checks pass before merge.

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

Please follow our [Code of Conduct](CODE_OF_CONDUCT.md) in all project discussions.
