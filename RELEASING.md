# Releasing @orolab/specs-driven-kit

How this package gets from a commit to npm. Items marked **(pending)** are planned but not live yet; see [Known gaps](#known-gaps).

- npm: [`@orolab/specs-driven-kit`](https://www.npmjs.com/package/@orolab/specs-driven-kit) (public, MIT). Published versions: `0.1.0` (manual publish by npm user `orolabx`, org `@orolab`).
- Repo: `orolab-studio/specs-driven-kit` (public).

## Branch model

| Branch | Role |
| --- | --- |
| `develop` | Integration branch. Feature branches start here and PRs target it. |
| `main` | Released state. Every push to `main` runs the release workflow **(pending: workflow not pushed yet)**. |

```text
feature branch --PR--> develop --PR--> main --release.yml--> npm + tag vX.Y.Z + GitHub Release
```

1. Branch from `develop`, commit with Conventional Commits, open the PR with `gh pr create --base develop`.
2. `test.yml` runs on PRs into `develop` and `main` and on pushes to `develop`: `npm test` (`node --test`), shellcheck on the template scripts, actionlint. **(pending)**
3. When `develop` is ready to ship, open a PR `develop` -> `main` and merge it. Use a **merge commit**, not squash: `scripts/next-version.mjs` reads every non-merge commit since the last tag, so a squash would reduce the bump to the PR title.

## Conventional Commits and the version bump

`scripts/next-version.mjs` (already on `main` and `develop`) computes the next version from commits since the newest `v*` tag. With no tag yet, it uses `package.json` `version` as the base and reads the whole history.

| Commit subject | Bump |
| --- | --- |
| `type!: ...` or a `BREAKING CHANGE` in the body | major |
| `feat:` / `feat(scope):` | minor |
| `fix:` / `fix(scope):` | patch |
| `docs:`, `chore:`, `ci:`, `test:`, `refactor:`, `build:`, `perf:`, anything else | none |
| `chore(release): ...` | ignored (the workflow's own commit) |

Note: `perf:` does **not** release here (only `feat`, `fix`, and breaking changes count). A breaking change bumps the major version even below 1.0.0.

Check locally what the next version would be:

```bash
git fetch --tags origin
node scripts/next-version.mjs          # prints e.g. 0.2.0, or nothing if no release is due
node scripts/next-version.mjs --notes  # the commit list used as release notes
```

The first automated release will be **0.2.0** (there is no `v*` tag yet, the base is `0.1.0`, and the history contains `feat:` commits).

## Automated release (planned flow)

`release.yml` **(pending)** runs on every push to `main`, one run at a time (`concurrency: release`), and skips when the head commit starts with `chore(release)`:

1. `npm test`.
2. Compute the version with `scripts/next-version.mjs`. Skip (no failure) when there is nothing to release, when `NPM_TOKEN` is missing, or when that version is already on npm.
3. Run `npm version X.Y.Z --no-git-tag-version` and `node scripts/sync-readme-version.mjs` to pin the README install command to the new version. Then commit `chore(release): vX.Y.Z [skip ci]`, tag `vX.Y.Z`.
4. `npm publish --access public` with `NODE_AUTH_TOKEN` from the repo secret `NPM_TOKEN`.
5. Push the commit and tag to `main`, then `gh release create vX.Y.Z` with the commit list as notes.
6. Merge `main` back into `develop` and push, so `develop` carries the version bump.

The workflow source is committed locally by the AI Agent Expert bot (commit `c730398`, patch at `/workspace/sdk-release-workflows/` on the shared box) and waits for a `gh` token with the `workflow` scope.

## Manual release (fallback)

Use only when the workflow is unavailable (not pushed yet, Actions down, token problem). Do it from a clean checkout of `main` that has all tests passing.

```bash
git switch main && git pull --ff-only && git fetch --tags origin
npm test
VERSION="$(node scripts/next-version.mjs)"; echo "$VERSION"   # empty = nothing to release
npm version "$VERSION" --no-git-tag-version
node scripts/sync-readme-version.mjs
git commit -am "chore(release): v${VERSION} [skip ci]"

# Temporary npmrc: the token stays in the environment, never in a file or the shell history.
# export NPM_TOKEN=...   (granular token, read/write on @orolab, bypass 2FA; do not echo it)
printf '//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n' > /tmp/npmrc-orolab
npm publish --access public --userconfig /tmp/npmrc-orolab
rm -f /tmp/npmrc-orolab

git tag "v${VERSION}"
git push origin main "v${VERSION}"
gh release create "v${VERSION}" --title "v${VERSION}" --notes "$(node scripts/next-version.mjs --notes)"
```

Then bring the bump to `develop` (`git switch develop && git merge main && git push`, or a PR `main` -> `develop`). The tag is required: without it the next run computes the same version again and skips it because it already exists on npm. Pushing straight to `main` will need a branch-protection bypass once protection is on.

## Prerequisites

| Item | State |
| --- | --- |
| Repo secret `NPM_TOKEN` (npm granular token, read and write on `@orolab`, bypass 2FA) | Set |
| `test.yml` and `release.yml` on `develop` and `main` | **Pending**: push needs a GitHub token with the `workflow` scope (the box's `gh` login has `repo`, `read:org`, `gist`; a `gh auth refresh -s workflow` device approval is pending) |
| Branch protection on `main` and `develop`: require a PR and the `test` check | **Pending** |
| GitHub Actions allowed to push to `main` and `develop` (release commit, tag, back-merge) | **Pending**, set together with protection (bypass for `github-actions[bot]` / the Actions app) |
| A first `v*` tag | Created by the first automated release (`v0.2.0`) |

## Verify a release

```bash
npm view @orolab/specs-driven-kit version dist-tags
npm view @orolab/specs-driven-kit@X.Y.Z dist.tarball
npx --yes @orolab/specs-driven-kit@X.Y.Z --help
gh release view vX.Y.Z --repo orolab-studio/specs-driven-kit
git ls-remote --tags origin "vX.Y.Z"
```

Also check that `develop` contains the `chore(release)` commit.

## Rollback

npm versions are immutable; a version number can never be reused, even after unpublish.

- Preferred: deprecate the bad version and point `latest` back at the last good one, then ship a `fix:` release. Recreate the temporary npmrc from the manual release section first.

  ```bash
  npm deprecate @orolab/specs-driven-kit@X.Y.Z "Broken release, use X.Y.(Z+1)" --userconfig /tmp/npmrc-orolab
  npm dist-tag add @orolab/specs-driven-kit@<last-good> latest --userconfig /tmp/npmrc-orolab
  ```

- Last resort: `npm unpublish @orolab/specs-driven-kit@X.Y.Z` works within 72 hours of publishing (after that only if npm's policy allows: no dependents, low downloads). Delete the GitHub Release if needed, but keep the git tag so the version is not computed again.

## Token rotation and Trusted Publishing

Current: a granular npm token with **Bypass 2FA**, write access to `@orolab`, created on 2026-12-09 with a short expiry (about 7 days; check the exact date on npmjs.com -> Access Tokens). npm itself warns that bypass-2FA tokens are a risk for CI.

Rotate before it expires:

1. npmjs.com -> Access Tokens -> Generate New Token -> Granular: packages `@orolab` read and write, Bypass 2FA, short expiry.
2. `printf %s "$NPM_TOKEN" | gh secret set NPM_TOKEN --repo orolab-studio/specs-driven-kit` (never echo the token).
3. Revoke the old token on npmjs.com.

**Planned: move to npm Trusted Publishing (OIDC)** and drop the long-lived token:

1. On npmjs.com, package settings -> Trusted Publisher -> GitHub Actions: org `orolab-studio`, repo `specs-driven-kit`, workflow `release.yml`.
2. In `release.yml`: add `permissions: id-token: write`, use npm 11.5.1 or newer (Node 24, or `npm i -g npm@latest` on Node 20), remove `NODE_AUTH_TOKEN`, and change the "NPM_TOKEN is not set" skip.
3. After one successful OIDC release: delete the `NPM_TOKEN` secret, revoke the token, and set the package to disallow token publishing.

## Optional modules

Adding an optional module (MCP, devcontainer, or a new one) is a registry entry plus templates: see [CONTRIBUTING.md](CONTRIBUTING.md#adding-an-optional-module). It ships as a `feat:` commit, so it bumps the minor version.

## Known gaps

- **(pending)** `test.yml` and `release.yml` are not on GitHub yet (blocked on the `workflow` scope). Until then, releases are manual.
- **(pending)** Branch protection for `main` and `develop`, with an Actions bypass.
- **(pending)** No `v0.1.0` tag exists; `0.1.0` was published by hand. The first automated release creates `v0.2.0`.
- **(planned)** Trusted Publishing; the current token is short-lived and must be rotated or replaced.
- No `CHANGELOG.md`; release notes are the commit list on the GitHub Release.
