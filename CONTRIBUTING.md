# Contributing

Thank you for helping to improve tedious!

1. Create a branch from `master` and make your change, with tests where possible.
2. Run the checks listed in the [pull request template](pull_request_template.md).
3. Open a pull request against `master`.

Give the pull request a title that starts with the type of change, for example:

- `fix: handle empty strings in bulk loads`
- `feat: add a lock timeout option`
- `docs: explain strict encryption`

The titles follow [Conventional Commits](https://www.conventionalcommits.org/) and end up in the release notes. If you are not sure which type fits, pick the closest one and a maintainer will adjust it.

If your change could break existing code, such as by removing an option or changing a default, say so in the description. You do not have to do anything else: a maintainer takes care of the title, the branch and the release.

Maintainers can find the release process in [RELEASING.md](RELEASING.md).
