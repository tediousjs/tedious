# Releasing

This page is for maintainers. Releases are published automatically by [semantic-release](https://semantic-release.gitbook.io/), so most of the time, merging pull requests is all there is to do.

## Merging pull requests

1. **Check the title.** It ends up in the release notes and decides what is released:

   | Title | Release |
   | --- | --- |
   | `fix: ...`, `perf: ...` | Patch |
   | `feat: ...` | Minor |
   | Any type with a `!`, such as `feat!: ...` | Major |
   | `docs: ...`, `test: ...`, `refactor: ...`, `ci: ...`, `chore: ...` | None |

2. **Check the branch.** Breaking changes go to `beta`, everything else goes to `master`. If a title has a `!` but the pull request targets `master`, a check fails. To fix it, click "Edit" next to the title and change the base branch to `beta`.

3. **Click "Squash and merge".** For a breaking change, make sure that the commit message has a `BREAKING CHANGE:` footer that tells users what changes and what they need to do:

   ```
   BREAKING CHANGE: The `foo` option has been removed. Use `bar` instead.
   ```

The new version is published once the SQL Server tests have passed on the branch:

| Branch | Version | npm dist-tag |
| --- | --- | --- |
| `master` | `20.7.0` | `next`, then `latest` after a week |
| `beta` | `21.0.0-beta.1` | `beta` |

To move a version from `next` to `latest` without waiting for a week, run the [Promote to latest](https://github.com/tediousjs/tedious/actions/workflows/release.yml) workflow with `force`.

## Releasing a major version

1. Run the [Release major version](https://github.com/tediousjs/tedious/actions/workflows/release-major.yml) workflow. By default, this is a dry run: its summary shows the new version and its release notes.
2. If that looks right, run it again with `dry-run` unticked.

The workflow moves `master` to the tip of `beta`, and the new version is then published like any other. It stops and tells you what to do if `beta` is missing changes from `master`, has failing tests, or has no breaking changes.

Do not open a pull request from `beta` to `master`. Squashing it would turn the whole release into a single changelog entry.

## Keeping `beta` up to date

The [Update beta](https://github.com/tediousjs/tedious/actions/workflows/update-beta.yml) workflow merges `master` into `beta` every day. You can also run it by hand, for example to get a fix into the next beta version.

If there are conflicting changes, the workflow opens an issue that lists the affected files. To resolve them, merge the branches by hand:

```sh
git fetch origin
git switch beta
git merge --ff-only origin/beta
git merge origin/master
# Resolve the conflicts and commit the merge
git push origin beta
```

The issue is closed the next time the workflow runs.

## Setup

The workflows push to `beta` and `master` with a [deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys#deploy-keys). It belongs to the repository and not to a person. The private key is stored as `RELEASE_DEPLOY_KEY` in the `release` environment, which only workflows on `master` can use.
