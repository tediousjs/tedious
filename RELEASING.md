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

To move a version from `next` to `latest` without waiting for a week, run the [Release workflow](https://github.com/tediousjs/tedious/actions/workflows/release.yml) with `force`.

## Releasing a major version

This needs a repository admin.

1. Merge `master` into `beta`, so that `beta` has all the latest changes. This can also be done at any other time, for example to get a fix into the next beta version.

   ```sh
   git fetch origin
   git switch beta
   git merge --ff-only origin/beta
   git merge origin/master
   git push origin beta
   ```

2. Open a pull request from `beta` to `master` and wait for its checks to pass. **Do not click "Squash and merge" on this one**, because that would turn the whole release into a single changelog entry.

3. Merge it from the command line. GitHub marks the pull request as merged after the push.

   ```sh
   git fetch origin
   git switch master
   git merge --ff-only origin/master
   git merge --no-ff origin/beta
   git push origin master
   ```
