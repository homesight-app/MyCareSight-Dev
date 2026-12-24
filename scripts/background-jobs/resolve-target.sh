#!/usr/bin/env bash
set -euo pipefail

case "${JOBS_TARGET:?Missing job target}" in
  production-staging)
    app_name=mycaresight-staging-jobs
    resource_group=rg-mycaresight-prod
    vault_name=kv-mycaresight-stg
    expected_branch=${STAGING_BRANCH_ID:-}
    expected_database=${STAGING_DATABASE:-}
    secret_prefix=staging
    ;;
  production)
    app_name=mycaresight-prod-jobs
    resource_group=rg-mycaresight-prod
    vault_name=kv-mcs-prod-amc6lvbswu
    expected_branch=${PRODUCTION_BRANCH_ID:-}
    expected_database=${PRODUCTION_DATABASE:-}
    secret_prefix=prod
    ;;
  *) echo '::error::Invalid background-job deployment environment.'; exit 1 ;;
esac

for name in AZURE_SUBSCRIPTION_ID AZURE_TENANT_ID JOBS_AZURE_CLIENT_ID; do
  if [[ ! "${!name:-}" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
    echo "::error::Missing or invalid GitHub environment variable ${name}."
    exit 1
  fi
done
if [[ ! "$expected_branch" =~ ^br-[a-z0-9-]+$ || ! "$expected_database" =~ ^[a-zA-Z0-9_-]+$ ]]; then
  echo '::error::Missing or invalid environment-specific migration database/branch variables.'
  exit 1
fi
if [[ ! "${APP_URL:-}" =~ ^https://[a-zA-Z0-9.-]+/?$ ]]; then
  echo '::error::NEXT_PUBLIC_APP_URL must be an HTTPS application origin.'
  exit 1
fi
if [[ "$JOBS_TARGET" == production && ( "${APP_URL,,}" == *staging* || "${APP_URL,,}" == *uat* ) ]]; then
  echo '::error::Production reminder links must use the Production application origin.'
  exit 1
fi

{
  echo "app_name=$app_name"
  echo "resource_group=$resource_group"
  echo "vault_name=$vault_name"
  echo "expected_branch=$expected_branch"
  echo "expected_database=$expected_database"
  echo "secret_prefix=$secret_prefix"
} >> "${GITHUB_OUTPUT:?Missing GitHub output file}"
