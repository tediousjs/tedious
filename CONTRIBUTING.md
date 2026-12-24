# Contributing

Thank you for helping to improve tedious! This page covers which branch to use and how changes get released. The [pull request template](pull_request_template.md) lists the checks to run before you submit.

## Which branch to target

| Change | Branch |
| --- | --- |
| Bug fixes, new features, docs, chores | `master` |
| Breaking changes | `beta` |

A change is breaking if code that works with the current version could stop working after upgrading. Examples are removing an option, changing a default, returning a different type for a value, or dropping support for a Node.js or TDS version.

Breaking changes are collected on `beta` so that they can be released together in one major version. Fixes and features can still be released from `master` in the meantime.

## Pull request titles

Pull requests are squash-merged with their title as the commit message, and the title decides which version is released. Titles have to follow [Conventional Commits](https://www.conventionalcommits.org/):

| Title | Release |
| --- | --- |
| `fix: ...`, `perf: ...` | Patch |
| `feat: ...` | Minor |
| Any type with a `!`, such as `feat!: ...` | Major |
| `docs: ...`, `test: ...`, `refactor: ...`, `ci: ...`, `chore: ...` | None |

For a breaking change, also add a `BREAKING CHANGE:` footer to a commit message in the pull request. Its text goes into the release notes, so describe what changes for users and what they need to do:

```
feat!: remove the `foo` option

BREAKING CHANGE: The `foo` option has been removed. Use `bar` instead.
```

## How releases work

Releases are published by [semantic-release](https://semantic-release.gitbook.io/) when a push to a release branch passes the SQL Server tests. Nobody sets version numbers by hand.

| Branch | Version | npm dist-tag |
| --- | --- | --- |
| `master` | `20.7.0` | `next`, then `latest` once the version has been on `next` for a week |
| `beta` | `21.0.0-beta.1` | `beta` |

A scheduled workflow moves versions from `next` to `latest`. To skip the one-week wait, maintainers can run the [Release workflow](https://github.com/tediousjs/tedious/actions/workflows/release.yml) with `force`.

## Releasing a major version

These steps are for maintainers.

1. **Collect breaking changes on `beta`.** Every merged breaking change publishes a new beta version, which users can try with `npm install tedious@beta`.

2. **Keep `beta` up to date.** Merge `master` into `beta` regularly, so that the betas include the latest fixes:

   ```sh
   git fetch origin
   git switch beta
   git merge --ff-only origin/beta
   git merge origin/master
   git push origin beta
   ```

3. **Release.** Once `beta` is up to date and ready, open a pull request from `beta` to `master` and merge it with a **merge commit**. Do not squash it: semantic-release needs the individual commits to write the release notes. Merge commits have to be allowed in the repository settings for this step.

The merge publishes the new major version to `next`, and it moves to `latest` like any other release.

If a breaking change is merged into `master` by mistake, it is released as a major version on `next` right away.
