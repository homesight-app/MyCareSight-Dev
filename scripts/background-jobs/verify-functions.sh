#!/usr/bin/env bash
set -euo pipefail

for attempt in $(seq 1 12); do
  if names=$(az functionapp function list --resource-group "$RESOURCE_GROUP" --name "$APP_NAME" --query '[].name' --output json 2>/dev/null) &&
    jq -e 'map(split("/") | last) | sort == ["discoverLeadReminders","discoverVisitRefills","dispatchJobOutbox","processBackgroundJob","syncVisitStatuses"]' <<< "$names" > /dev/null; then
    echo 'All five expected background functions are registered.'
    exit 0
  fi
  sleep 10
done
echo '::error::The expected five function registrations were not found after deployment.'
exit 1
