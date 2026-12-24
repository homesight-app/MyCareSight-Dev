#!/usr/bin/env bash
set -euo pipefail

if [[ "$(az account show --query id -o tsv)" != "$AZURE_SUBSCRIPTION_ID" ]]; then
  echo '::error::Azure login selected a different subscription.'
  exit 1
fi
expected_id="/subscriptions/${AZURE_SUBSCRIPTION_ID}/resourceGroups/${RESOURCE_GROUP}/providers/Microsoft.Web/sites/${APP_NAME}"
app=$(az functionapp show --resource-group "$RESOURCE_GROUP" --name "$APP_NAME" --query '{id:id,environment:tags.environment,workload:tags.workload}' --output json)
if ! jq -e --arg id "${expected_id,,}" --arg target "$JOBS_TARGET" '(.id | ascii_downcase) == $id and .environment == $target and .workload == "background-jobs"' <<< "$app" > /dev/null; then
  echo '::error::The expected environment-isolated Function App was not found.'
  exit 1
fi
if [[ "$JOBS_TARGET" == production-staging ]]; then
  subnet_name=snet-functions-staging
else
  subnet_name=snet-functions-prod
fi
expected_subnet="/subscriptions/${AZURE_SUBSCRIPTION_ID}/resourceGroups/${RESOURCE_GROUP}/providers/Microsoft.Network/virtualNetworks/vnet-mycaresight-prod/subnets/${subnet_name}"
actual_subnet=$(az resource show --ids "$expected_id" --api-version 2024-04-01 --query properties.virtualNetworkSubnetId --output tsv)
if [[ "${actual_subnet,,}" != "${expected_subnet,,}" ]]; then
  echo '::error::Function App is missing its environment-specific virtual network integration.'
  exit 1
fi

# Capture only non-secret settings. Never print the entire app settings response.
check_setting() {
  local setting=$1 expected=$2 actual
  actual=$(az functionapp config appsettings list --resource-group "$RESOURCE_GROUP" --name "$APP_NAME" --query "[?name=='${setting}'].value | [0]" --output tsv)
  if [[ "$actual" != "$expected" ]]; then
    echo "::error::Function App setting ${setting} does not match this deployment environment."
    exit 1
  fi
}
check_setting JOBS_ENVIRONMENT "$JOBS_TARGET"
check_setting JOBS_EXPECTED_BRANCH_ID "$EXPECTED_BRANCH"
check_setting JOBS_EXPECTED_DATABASE "$EXPECTED_DATABASE"
check_setting APP_URL "$APP_URL"
check_setting JOBS_QUEUE_NAME mycaresight-background-jobs
check_setting AzureWebJobsStorage__credential managedidentity
storage_account=$(az functionapp config appsettings list --resource-group "$RESOURCE_GROUP" --name "$APP_NAME" --query "[?name=='AzureWebJobsStorage__accountName'].value | [0]" --output tsv)
if [[ "$JOBS_TARGET" == production-staging ]]; then
  storage_prefix=stmcsstgjobs
else
  storage_prefix=stmcsprodjobs
fi
if [[ "$storage_account" != "${storage_prefix}"* ]]; then
  echo '::error::Host storage does not match the isolated jobs environment.'
  exit 1
fi
check_setting AZURE_STORAGE_ACCOUNT_NAME "$storage_account"
identity_client=$(az functionapp config appsettings list --resource-group "$RESOURCE_GROUP" --name "$APP_NAME" --query "[?name=='AzureWebJobsStorage__clientId'].value | [0]" --output tsv)
if [[ -z "$identity_client" ]]; then
  echo '::error::Host storage identity is missing.'
  exit 1
fi
check_setting AZURE_CLIENT_ID "$identity_client"
raw_storage_count=$(az functionapp config appsettings list --resource-group "$RESOURCE_GROUP" --name "$APP_NAME" --query "length([?name=='AzureWebJobsStorage'])" --output tsv)
if [[ "$raw_storage_count" != 0 ]]; then
  echo '::error::The isolated jobs app must use identity-based host storage.'
  exit 1
fi

# Reference metadata contains names and resolution state, never secret values.
reference_metadata=$(az rest --method get --url "https://management.azure.com${expected_id}/config/configreferences/appsettings?api-version=2024-11-01" --output json --query 'value[].{id:id,status:properties.status,secretName:properties.secretName,vaultName:properties.vaultName}')
required_settings=(JOBS_DATABASE_URL MAILGUN_API_KEY MAILGUN_DOMAIN MAILGUN_FROM_EMAIL)
required_secrets=("${SECRET_PREFIX}-jobs-database-url" "${SECRET_PREFIX}-jobs-mailgun-api-key" "${SECRET_PREFIX}-jobs-mailgun-domain" "${SECRET_PREFIX}-jobs-mailgun-from-email")
if [[ "$JOBS_TARGET" == production-staging ]]; then
  required_settings+=(JOBS_TEST_EMAIL_RECIPIENT)
  required_secrets+=(staging-jobs-test-recipient)
fi
for i in "${!required_settings[@]}"; do
  if ! jq -e --arg setting "${required_settings[$i]}" --arg secret "${required_secrets[$i]}" --arg vault "$EXPECTED_VAULT_NAME" 'any(.[]; (.id | split("/") | last) == $setting and .status == "Resolved" and .secretName == $secret and .vaultName == $vault)' <<< "$reference_metadata" > /dev/null; then
    echo "::error::Key Vault reference ${required_settings[$i]} is missing, unresolved or incorrectly named. Configure and refresh references first."
    exit 1
  fi
done
echo 'Function App identity, database binding and Key Vault reference checks passed.'
