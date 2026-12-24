#!/usr/bin/env bash
# Fails unless all SQL Server test jobs of the `Node CI` push run for
# $GITHUB_SHA passed. The Azure SQL jobs are not considered.
# Used by `.github/workflows/publish.yml`.

set -euo pipefail

run_id=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/nodejs.yml/runs" \
  -f event=push -f branch="$GITHUB_REF_NAME" -f head_sha="$GITHUB_SHA" \
  --jq '.workflow_runs[0].id // empty')

if [[ -z "$run_id" ]]; then
  echo "::error::Found no Node CI run for $GITHUB_SHA on $GITHUB_REF_NAME."
  exit 1
fi

url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$run_id"
jobs=$(gh api --paginate "repos/$GITHUB_REPOSITORY/actions/runs/$run_id/jobs?per_page=100" \
  --jq '.jobs[] | select(.name | startswith("SQL Server")) | "\(.conclusion // .status)\t\(.name)"')

if [[ -z "$jobs" ]]; then
  echo "::error::Found no SQL Server test jobs in $url"
  exit 1
fi

echo "$jobs"

if grep -qv '^success' <<< "$jobs"; then
  echo "::error::Not all SQL Server tests have passed for $GITHUB_SHA, see $url"
  exit 1
fi
