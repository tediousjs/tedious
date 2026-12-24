# Releasing

This page is for maintainers. Contributors only need the [contributing guide](CONTRIBUTING.md).

Releases are published by [semantic-release](https://semantic-release.gitbook.io/) when a push to a release branch passes the SQL Server tests. Nobody sets version numbers by hand.

| Branch | Contains | Version | npm dist-tag |
| --- | --- | --- | --- |
| `master` | Fixes, features and everything else | `20.7.0` | `next`, then `latest` once the version has been on `next` for a week |
| `beta` | Breaking changes for the next major version | `21.0.0-beta.1` | `beta` |

A scheduled workflow moves versions from `next` to `latest`. To skip the one-week wait, run the [Release workflow](https://github.com/tediousjs/tedious/actions/workflows/release.yml) with `force`.

## Merging pull requests

Pull requests are squash-merged with their title as the commit message. The title decides which version is released, so check it before merging:

| Title | Release |
| --- | --- |
| `fix: ...`, `perf: ...` | Patch |
| `feat: ...` | Minor |
| Any type with a `!`, such as `feat!: ...` | Major |
| `docs: ...`, `test: ...`, `refactor: ...`, `ci: ...`, `chore: ...` | None |

### Breaking changes

Contributors open every pull request against `master`. If a change is breaking, do this before merging it:

1. Change the base branch of the pull request to `beta`. If this makes unrelated commits show up, [update `beta`](#keeping-beta-up-to-date) first.
2. Add a `!` to the title, such as `feat!: remove the foo option`.
3. When squashing, make sure the commit message has a `BREAKING CHANGE:` footer. Its text goes into the release notes, so describe what changes for users and what they need to do:

   ```
   BREAKING CHANGE: The `foo` option has been removed. Use `bar` instead.
   ```

A breaking change that is merged into `master` by mistake is released as a major version on `next` right away.

## Keeping `beta` up to date

Merge `master` into `beta` regularly, so that the betas include the latest fixes:

```sh
git fetch origin
git switch beta
git merge --ff-only origin/beta
git merge origin/master
git push origin beta
```

## Releasing a major version

1. [Update `beta`](#keeping-beta-up-to-date).
2. Open a pull request from `beta` to `master` and wait for its checks to pass.
3. Have a repository admin merge it from the command line:

   ```sh
   git fetch origin
   git switch master
   git merge --ff-only origin/master
   git merge --no-ff origin/beta
   git push origin master
   ```

GitHub marks the pull request as merged after the push. Do not use its merge button: the repository only allows squash merges, and squashing would turn the whole release into a single changelog entry. With a merge commit, semantic-release sees the commit of each pull request that was merged into `beta`.

The push publishes the new major version to `next`, and it moves to `latest` like any other release.
