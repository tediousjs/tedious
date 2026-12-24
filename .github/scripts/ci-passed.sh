#!/usr/bin/env bash
# Usage: ci-passed.sh <branch> <sha>
#
# Succeeds if the SQL Server tests have passed for the push of <sha> to
# <branch>, and semantic-release has run after them. Both are covered by the
# `Pre-Release` job of `Node CI`, which only runs if the tests have passed.
# Used by `release-major.yml` and `update-beta.yml`.

set -euo pipefail

run_id=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/nodejs.yml/runs" \
  -f event=push -f branch="$1" -f head_sha="$2" --jq '.workflow_runs[0].id // empty')

if [[ -z "$run_id" ]]; then
  echo "Found no Node CI run for $2 on $1."
  exit 1
fi

state=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run_id/jobs?per_page=100" \
  --jq '[.jobs[] | select(.name == "Pre-Release") | .conclusion // .status][0] // "not started"')

echo "Pre-Release job for $2 on $1: $state (https://github.com/$GITHUB_REPOSITORY/actions/runs/$run_id)"
[[ "$state" == "success" ]]
