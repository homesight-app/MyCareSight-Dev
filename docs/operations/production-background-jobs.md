# Staging and Production background jobs

The same five functions deployed to UAT are published as one package to each environment. They are registered by Azure Functions during package deployment; create the Function App and its supporting resources once. The application web slots and job applications have independent hosts and credentials.

| Resource | Staging | Production |
| --- | --- | --- |
| GitHub environment | `production-staging` | `Production` |
| Existing Azure resource group | `rg-mycaresight-prod` | `rg-mycaresight-prod` |
| Existing Key Vault | `kv-mycaresight-stg` | `kv-mcs-prod-amc6lvbswu` |
| Function App | `mycaresight-staging-jobs` | `mycaresight-prod-jobs` |
| Region | West US 2 | West US 2 |
| Hosting | Flex Consumption, Node.js 22 | Flex Consumption, Node.js 22 |
| GitHub deployment identity | `id-github-mycaresight-staging-jobs` | `id-github-mycaresight-prod-jobs` |
| Runtime identity | `id-mycaresight-staging-jobs` | `id-mycaresight-prod-jobs` |
| Existing virtual network | `vnet-mycaresight-prod` | `vnet-mycaresight-prod` |
| Dedicated integration subnet | `snet-functions-staging` (`10.60.0.64/27`) | `snet-functions-prod` (`10.60.0.96/27`) |

Each Function App receives its own storage account, private deployment container, job queue, Application Insights, Log Analytics workspace, runtime identity and Flex plan. Both apps reuse the existing resource group and their respective Key Vaults. The template creates a vault and its permissions only for UAT, retaining the existing UAT names and defaults. The staging mail worker sends reminders only to the configured test mailbox. The application still creates the appropriate staging notification.

## 1. Provision the disabled Function Apps

The existing Key Vaults have private endpoints. Before provisioning either jobs app, create its dedicated subnet in the existing VNet with `Microsoft.App/environments` delegation (the Staging subnet was created and integrated by the operator separately). Ensure the subscription has the `Microsoft.App` resource provider registered and that the existing Key Vault private DNS zone is linked to the VNet. The template binds the app to this existing subnet, and the code deployment gate verifies the exact subnet ID. Keep the existing Key Vault network restrictions. See [Flex Consumption networking](https://learn.microsoft.com/en-us/azure/azure-functions/functions-networking-options). If the Function App was provisioned before this template correction, its successful manual network integration is sufficient. Rebuild the ARM JSON from the current Bicep before any subsequent portal provisioning.

Use the existing Production subscription and resource group. Run the following PowerShell from the repository root as an authorized Azure operator. Start with Staging. The command verifies the existing vault uses Azure RBAC (which supports secret-scoped access) and displays the proposed incremental deployment. If the vault uses access policies, review its permissions with the Azure administrator before proceeding. Changing the existing vault's permission model can disrupt the web application.

```powershell
az login
$jobsSubscription = 'e2c219aa-f5ca-405d-9b2e-8707c0a02a87'
az account set --subscription $jobsSubscription
if ($LASTEXITCODE -ne 0) { throw 'Select the Production Azure subscription first.' }
if ((az account show --query id -o tsv) -ne $jobsSubscription) { throw 'Wrong Azure subscription.' }

$jobsTarget = Read-Host 'Enter production-staging or production'
switch ($jobsTarget) {
    'production-staging' { $jobsSegment = 'staging'; $jobsVault = 'kv-mycaresight-stg'; $jobsGitHubEnvironment = 'production-staging' }
    'production' { $jobsSegment = 'prod'; $jobsVault = 'kv-mcs-prod-amc6lvbswu'; $jobsGitHubEnvironment = 'Production' }
    default { throw 'Invalid target.' }
}
$jobsGroup = 'rg-mycaresight-prod'
$jobsApp = "mycaresight-$jobsSegment-jobs"
$jobsBranch = Read-Host 'Expected Neon branch ID from the matching GitHub environment'
$jobsDatabase = Read-Host 'Expected Neon database name'
$jobsUrl = Read-Host 'NEXT_PUBLIC_APP_URL from the matching GitHub environment'
if ($jobsBranch -notmatch '^br-[a-z0-9-]+$' -or $jobsDatabase -notmatch '^[a-zA-Z0-9_-]+$' -or $jobsUrl -notmatch '^https://[a-zA-Z0-9.-]+/?$') { throw 'Invalid target settings.' }
if ($jobsTarget -eq 'production' -and $jobsUrl -match 'staging|uat') { throw 'Invalid Production application origin.' }
$jobsVaultId = az keyvault show --name $jobsVault --resource-group $jobsGroup --query id -o tsv
if ($LASTEXITCODE -ne 0 -or -not $jobsVaultId) { throw 'Existing vault not found.' }
if ((az keyvault show --name $jobsVault --resource-group $jobsGroup --query properties.enableRbacAuthorization -o tsv) -ne 'true') { throw 'Review the existing vault permission model.' }
$jobsParameters = @("deploymentEnvironment=$jobsTarget", "functionAppName=$jobsApp", "appUrl=$jobsUrl", "expectedBranchId=$jobsBranch", "expectedDatabase=$jobsDatabase", 'location=westus2')
az deployment group what-if --name $jobsApp --resource-group $jobsGroup --template-file infra/background-jobs/main.bicep --parameters @jobsParameters --mode Incremental
if ($LASTEXITCODE -ne 0) { throw 'Infrastructure what-if failed.' }
```

Review the result. Expect the new jobs resources and their scoped role assignments. Existing web apps, slots, vaults and their policies should show no changes. In the same PowerShell session, deploy the reviewed result:

```powershell
az deployment group create --name $jobsApp --resource-group $jobsGroup --template-file infra/background-jobs/main.bicep --parameters @jobsParameters --mode Incremental --query properties.outputs --output json
if ($LASTEXITCODE -ne 0) { throw 'Infrastructure deployment failed.' }
```

The deployment outputs identify the exact existing Key Vault, storage account, queue and secret names. The functions list may be empty until the worker package is deployed. Bicep starts the apps with `JOBS_ENABLED=false` and each `AzureWebJobs.<function>.Disabled=true`. Reapplying the template resets these settings, so plan a pause for later infrastructure maintenance. The optional **Staging and Production background-job infrastructure** GitHub workflow provides the same what-if and deployment operations with an independently authorized infrastructure identity (`JOBS_INFRA_AZURE_CLIENT_ID`). The local Azure operator procedure avoids granting a CI code deployment identity broad permissions over the shared resource group.

## 2. Create the scoped GitHub deployment identity

In the same PowerShell session, create the identity and grant Website Contributor on the corresponding Function App. If the identity already exists, inspect its assignments and federated credentials first.

```powershell
$jobsIdentityName = "id-github-mycaresight-$jobsSegment-jobs"
$jobsIdentity = az identity create --resource-group $jobsGroup --name $jobsIdentityName --location westus2 --output json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $jobsIdentity.principalId) { throw 'Identity setup failed.' }
az identity federated-credential create --name github-jobs-deployment --resource-group $jobsGroup --identity-name $jobsIdentityName --issuer 'https://token.actions.githubusercontent.com' --subject "repo:homesight-app/MyCareSight-Dev:environment:$jobsGitHubEnvironment" --audiences 'api://AzureADTokenExchange' --output none
if ($LASTEXITCODE -ne 0) { throw 'Federated credential setup failed.' }
$jobsAppId = az functionapp show --resource-group $jobsGroup --name $jobsApp --query id -o tsv
if ($LASTEXITCODE -ne 0 -or -not $jobsAppId) { throw 'Function App not found.' }
az role assignment create --assignee-object-id $jobsIdentity.principalId --assignee-principal-type ServicePrincipal --role 'Website Contributor' --scope $jobsAppId --output none
if ($LASTEXITCODE -ne 0) { throw 'Scoped deployment role assignment failed.' }
[pscustomobject]@{ GitHubEnvironment = $jobsGitHubEnvironment; JOBS_AZURE_CLIENT_ID = $jobsIdentity.clientId }
```

Allow Azure role assignments time to propagate. In GitHub, open **Settings → Environments**, select the corresponding existing environment and add the environment variable `JOBS_AZURE_CLIENT_ID` from the output above. Keep the existing main-only deployment protection and Production approval/wait rules. The workflows reuse the environment variables already used by web deployments:

- `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `NEXT_PUBLIC_APP_URL` in both environments.
- `STAGING_MIGRATION_EXPECTED_BRANCH_ID`, `STAGING_MIGRATION_EXPECTED_DATABASE` in `production-staging`.
- `PRODUCTION_MIGRATION_EXPECTED_BRANCH_ID`, `PRODUCTION_MIGRATION_EXPECTED_DATABASE` in `Production`.

The expected branch IDs must match the corresponding Neon database branches. Do not copy the UAT IDs or connection settings. GitHub needs no jobs database password, Mailgun key or publish profile.

See [Microsoft's Function App OIDC role guidance](https://learn.microsoft.com/en-us/azure/azure-functions/functions-how-to-github-actions) and [identity-based Flex Consumption infrastructure](https://learn.microsoft.com/en-us/azure/azure-functions/functions-infrastructure-as-code).

## 3. Configure Neon and Key Vault

Use the **existing dedicated `mycaresight_jobs` Neon login** of each corresponding branch. The job service must use a different restricted login from the web app and migrator. Check the role in the intended Neon branch before rotating or obtaining its credential. If the role already exists, avoid dropping it because that removes role-bound grants and policies. If the role or grants are absent, stop and repair the current grants against the managed migration state; earlier migration 016 verifiers refer to legacy policies subsequently changed by 068. Obtain a branch-specific pooled connection string for `mycaresight_jobs` with TLS. Keep credentials private. Where a password must be reset, change only the password of the existing restricted role in the intended branch and update its vault secret.

In each existing Key Vault, use **Objects → Secrets → Generate/Import** as an authorized Key Vault Secrets Officer. Enter the job-specific values privately using the names below. Existing web application secret names and references are preserved.

| Purpose | Staging secret | Production secret |
| --- | --- | --- |
| Restricted Neon jobs connection | `staging-jobs-database-url` | `prod-jobs-database-url` |
| Mailgun API key | `staging-jobs-mailgun-api-key` | `prod-jobs-mailgun-api-key` |
| Mailgun domain | `staging-jobs-mailgun-domain` | `prod-jobs-mailgun-domain` |
| Mailgun From email | `staging-jobs-mailgun-from-email` | `prod-jobs-mailgun-from-email` |
| Authorized test recipient | `staging-jobs-test-recipient` | N/A |

After creating the secrets, grant the runtime identity **Key Vault Secrets User** on each of its individual secrets in the same PowerShell session. This limits the worker's access to the credentials it needs within the shared vault. See [Azure Key Vault RBAC guidance](https://learn.microsoft.com/en-us/azure/key-vault/general/rbac-guide).

```powershell
$jobsRuntimePrincipal = az identity show --name "id-mycaresight-$jobsSegment-jobs" --resource-group $jobsGroup --query principalId -o tsv
if ($LASTEXITCODE -ne 0 -or -not $jobsRuntimePrincipal) { throw 'Runtime identity not found.' }
$jobsSecretNames = @("$jobsSegment-jobs-database-url", "$jobsSegment-jobs-mailgun-api-key", "$jobsSegment-jobs-mailgun-domain", "$jobsSegment-jobs-mailgun-from-email")
if ($jobsTarget -eq 'production-staging') { $jobsSecretNames += 'staging-jobs-test-recipient' }
foreach ($jobsSecretName in $jobsSecretNames) {
    az role assignment create --assignee-object-id $jobsRuntimePrincipal --assignee-principal-type ServicePrincipal --role 'Key Vault Secrets User' --scope "$jobsVaultId/secrets/$jobsSecretName" --output none
    if ($LASTEXITCODE -ne 0) { throw "Secret access assignment failed for $jobsSecretName." }
}
```

Repeat steps 1–3 for Production when ready. Retain the separate environment-specific identities, vaults and credentials.

For Staging use an approved test mailbox and authorized Mailgun test sending configuration. The staging runtime replaces the selected email recipient with this mailbox, while retaining the staging notification workflow. Production uses the actual authorized recipient, so enable its reminder discovery only after email-provider acceptance. Verify the Key Vault references under Function App **Environment variables**. If resolution is stale, refresh the references or restart the disabled Function App and recheck. The deployment workflow verifies the references report `Resolved` using reference metadata only.

## 4. Deploy the matching web application and job package

Follow this sequence for the first release and subsequent worker releases. Each code workflow uses GitHub OIDC and the protected environment. Code deployment preserves the current trigger enablement settings. It verifies that the latest completed corresponding web release succeeded for the exact SHA, including migration application. Production also requires a successful Staging background jobs deployment for that SHA. Production web runs now display their approved release SHA in the run title, including when an older approved SHA is redeployed.

1. Merge to `main`. Allow the UAT web deployment and migrations to finish. Run **UAT background jobs** from `main` and verify that environment using its established acceptance procedure.
2. Run **Manual production staging deployment** from `main`. After success, copy its full commit SHA. In Neon Staging run [verify-database.sql](../../scripts/background-jobs/verify-database.sql) using the authorized schema/ledger reader. Confirm the connected branch matches the Staging expected branch and all result booleans are true. This read checks the current refill/selected-task migrations and restricted job access without exposing business records.
3. Run **Staging background jobs** from `main` with that full SHA. It builds and tests the same package, verifies the target Function App and Key Vault references, deploys the artifact and confirms all five function registrations.
4. Complete Staging acceptance with synthetic records using the enablement order below. Verify statuses, refill behavior and the test reminder.
5. Run **Manual production deployment** for the exact tested release SHA with its existing confirmation. After the web/migration/health checks succeed, repeat the read-only Neon verification against Production. Run **Production background jobs** from `main` with the same SHA and confirmation `DEPLOY PRODUCTION JOBS`.
6. Confirm Production's disabled function registrations, then enable the workloads in the controlled order below.

The Job and web workflows share the environment-specific GitHub concurrency group to avoid simultaneous releases. The jobs runtime independently validates the database name, Neon branch ID and restricted session role before performing work. The UAT role is also validated; its existing optional branch binding remains compatible.

## 5. Enable and verify workloads

In the new Function App, open **Environment variables** and set `JOBS_ENABLED=true` after all five trigger-specific settings are confirmed disabled. Use **Functions** and enable in this order. Azure manages disablement via the `AzureWebJobs.<function>.Disabled` setting. Changes may restart the function host. See [Microsoft's disable-function guidance](https://learn.microsoft.com/en-us/azure/azure-functions/disable-function).

| Function | Trigger and expected behavior |
| --- | --- |
| `syncVisitStatuses` | Timer every 5 minutes; records status-sync outcomes |
| `processBackgroundJob` | Queue worker; consumes the environment's opaque job IDs |
| `dispatchJobOutbox` | Timer every minute; publishes pending outbox entries |
| `discoverVisitRefills` | Daily at 14:00 UTC; discovers missing occurrences in the rolling 21-day Pacific window |
| `discoverLeadReminders` | Daily at 08:00 UTC; discovers due lead tasks; Staging delivers to the test recipient |

In Staging verify a synthetic scheduled visit status change. Confirm a recurring template with selected care-plan tasks, create a gap in its future window and check the next discovery creates the missing occurrence with the expected tasks. Repeat the same work item only through the established idempotency-safe acceptance procedure. Verify a synthetic due lead task generates a notification and sends a generic reminder to the test mailbox. In Production monitor actual status and refill execution and enable reminders only after the production mail configuration is accepted. Avoid manual invocation against unrelated real records.

Use **Functions → Invocations and more** and the dedicated Application Insights resource for sanitized event outcomes. In Neon SQL Editor the following gives aggregate job evidence without showing client, lead or recipient records:

```sql
SELECT job_name, status, code_version, count(*) AS runs, max(finished_at) AS latest_finished_at
FROM public.background_job_runs
WHERE scheduled_for >= now() - interval '24 hours'
GROUP BY job_name, status, code_version ORDER BY job_name, status;

SELECT job_name, status, count(*) AS items
FROM public.background_job_items
GROUP BY job_name, status ORDER BY job_name, status;

SELECT status, count(*) AS outbox_items
FROM public.background_job_outbox
GROUP BY status ORDER BY status;
```

Monitor queue depth, retries/dead letters, invocation failures, database connections and Flex instance consumption. The existing package limits discovery to 10,000 refill candidates and 25,000 reminder candidates per run, and outbox batches to 100. All three environments have separate queues and connection pools. Live scale and provider acceptance remain operational gates.

## Pause and rollback

To pause, disable both discovery timers, status sync, dispatcher and queue worker. Keep the queue worker disabled before setting `JOBS_ENABLED=false`, otherwise queued work can be retried while the host is paused. Preserve pending work and the database ledger. For a later worker release with a breaking database change, pause jobs before migrating. If a code deployment fails, keep triggers disabled until the compatible package is deployed and verified; do not delete job-control records or reverse migration receipts. The existing UAT package and its five registrations remain managed by the UAT workflow. For an application rollback, use the approved matching web and worker SHA where the schema is compatible; the release gates accept the older SHA after its corresponding web deployment succeeds and the SHA has an approved staging jobs run.
