#!/usr/bin/env bash
# Usage: beta-conflict-issue.sh open <file>...
#        beta-conflict-issue.sh close
#
# Keeps one open issue while `master` can't be merged into `beta`.
# `open` creates it, or updates it if it is already open. `close` closes it,
# if there is one. Used by `update-beta.yml`.

set -euo pipefail

title='Merge conflict between `master` and `beta`'
repository_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY"
run_url="$repository_url/actions/runs/$GITHUB_RUN_ID"

# Only looks at issues created by GitHub Actions, as anyone can use this title.
number=$(TITLE="$title" gh api --method GET --paginate "repos/$GITHUB_REPOSITORY/issues" \
  -f state=open -f creator='github-actions[bot]' -f per_page=100 \
  --jq '.[] | select(.pull_request == null and .title == env.TITLE) | .number' | head -n 1)

case "$1" in
  open)
    shift

    # Commit messages are shown as code, so that they can't mention anyone.
    body=$(
      echo "The latest changes from \`master\` could not be merged into \`beta\`, because both branches changed the same code. Until this is resolved, \`beta\` gets no new fixes and the next major version can't be released."
      echo
      echo "**Files with conflicts**"
      echo
      printf -- '- `%s`\n' "$@"
      echo
      echo "**Changes to these files on \`master\`**"
      echo
      git log --no-merges --format='%H %s' origin/beta..origin/master -- "$@" | tr -d '`' | sed -E 's/^([0-9a-f]+) (.*)$/- \1 `\2`/'
      echo
      echo "**Changes to these files on \`beta\`**"
      echo
      git log --no-merges --format='%H %s' origin/master..origin/beta -- "$@" | tr -d '`' | sed -E 's/^([0-9a-f]+) (.*)$/- \1 `\2`/'
      echo
      echo "To resolve this, [merge the branches by hand]($repository_url/blob/master/RELEASING.md#keeping-beta-up-to-date). This issue is closed automatically the next time [Update beta]($repository_url/actions/workflows/update-beta.yml) runs."
      echo
      echo "Last checked in [this run]($run_url)."
    )

    if [[ -n "$number" ]]; then
      gh api --method PATCH "repos/$GITHUB_REPOSITORY/issues/$number" -f body="$body" --jq '"Updated \(.html_url)"'
    else
      gh api --method POST "repos/$GITHUB_REPOSITORY/issues" -f title="$title" -f body="$body" --jq '"Opened \(.html_url)"'
    fi
    ;;

  close)
    if [[ -n "$number" ]]; then
      gh api --method POST "repos/$GITHUB_REPOSITORY/issues/$number/comments" \
        -f body="\`beta\` has all changes from \`master\` again, see [this run]($run_url)." --silent
      gh api --method PATCH "repos/$GITHUB_REPOSITORY/issues/$number" -f state=closed --jq '"Closed \(.html_url)"'
    fi
    ;;

  *)
    echo "Unknown command: $1" >&2
    exit 1
    ;;
esac
