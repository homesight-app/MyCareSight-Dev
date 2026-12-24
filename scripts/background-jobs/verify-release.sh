#!/usr/bin/env bash
set -euo pipefail

if [[ ! "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]] || [[ "$(git rev-parse HEAD)" != "$RELEASE_SHA" ]] || ! git merge-base --is-ancestor "$RELEASE_SHA" origin/main; then
  echo '::error::Release must be the exact checked-out 40-character commit SHA from main.'
  exit 1
fi

latest_web_run() {
  gh api --method GET "/repos/${GITHUB_REPOSITORY}/actions/workflows/$1/runs?status=completed&per_page=100" \
    --jq '[.workflow_runs[] | select(.event == "workflow_dispatch" and .head_branch == "main")] | first // {}'
}

case "$JOBS_TARGET" in
  production-staging)
    latest=$(latest_web_run manual_production-staging.yml)
    if ! jq -e --arg sha "$RELEASE_SHA" '.conclusion == "success" and .head_sha == $sha' <<< "$latest" > /dev/null; then
      echo '::error::The latest completed staging web release must have succeeded for this exact SHA, including migrations.'
      exit 1
    fi
    ;;
  production)
    latest=$(latest_web_run manual_production.yml)
    if ! jq -e --arg title "Production web - $RELEASE_SHA" '.conclusion == "success" and .display_title == $title' <<< "$latest" > /dev/null; then
      echo '::error::The latest completed Production web release must have succeeded for this exact SHA, including migrations.'
      exit 1
    fi
    # The workflow dispatch head may be newer than the approved release checkout.
    # The staging job run name is derived from its validated release input.
    staged=$(gh api --paginate --method GET "/repos/${GITHUB_REPOSITORY}/actions/workflows/staging-background-jobs.yml/runs?status=success&per_page=100" \
      | jq -s --arg title "Staging jobs - $RELEASE_SHA" '[.[].workflow_runs[] | select(.conclusion == "success" and .event == "workflow_dispatch" and .head_branch == "main" and .display_title == $title)] | length')
    if [[ "$staged" -lt 1 ]]; then
      echo '::error::The exact worker release must have a successful staging jobs deployment.'
      exit 1
    fi
    ;;
  *) echo '::error::Invalid job deployment environment.'; exit 1 ;;
esac
echo "Verified matching application release for ${JOBS_TARGET}."
