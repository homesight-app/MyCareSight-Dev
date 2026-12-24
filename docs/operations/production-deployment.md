# Manual Production Deployment

The production application is released manually from the GitHub Actions workflow **Manual production deployment**. The workflow does not run on pushes and must not be run before the production data-cutover gate is approved.

## Release boundary

This security batch includes managed migration **059** for append-only audit history. The existing migration step must apply/verify it against the selected environment before deploying the matching release SHA. It preserves audit inserts/reads and existing RLS, and fails closed on unexpected runtime ownership/inherited mutation privileges. See [migration 059 rollout and rollback](database-migration-control.md#audit-history-protection-migration-059). No manual ledger edit is required. Production parity is established by the target's checks during rollout, not by local test results.

- Source repository: `homesight-app/MyCareSight-Dev`
- Allowed branch: `main`
- GitHub environment: `Production`
- Azure target: the default production slot of `mycaresight-prod-web`
- Authentication: GitHub OIDC through the production deployment managed identity
- Required source: an exact commit SHA that already completed the manual production-staging workflow successfully

The workflow rebuilds the approved commit with Production environment values. It does not swap the staging artifact into production because Next.js public environment values are embedded during the build.

## Required environment configuration

Runtime inactivity policy is configured separately on the correct App Service/slot under **Settings → Environment variables → App settings**. Set `SESSION_IDLE_TIMEOUT_MINUTES` to `120` for two hours, or leave it absent for that default. Values must be whole minutes from 10 through 480; the five-minute warning and eight-hour absolute session limit remain fixed. Saving an App Service setting restarts the app; no new code deployment or migration is needed for subsequent timeout-value changes. Keep each environment/slot's intended value explicit and review Azure activity evidence when changing this security setting. This value is not a secret or a browser setting.

The first release requires managed migration 058 before starting the new application. It stores the previous 45-minute deadlines for existing sessions, preventing an increased policy from reviving an already-expired token. New logins use the configured policy; existing valid sessions adopt it on their next explicit activity/Stay signed in. An idle session does not silently gain extra time, and shortening the policy does not retroactively shorten a stored deadline until that session records activity. All renewals remain capped by the original eight-hour expiration. Invalid configured values fail login/renewal rather than silently selecting a different limit. Migration 058 includes a guarded 45-minute compatibility path for an old application instance's activity writes during the initial two-hour rollout. Keep the new deadline column/guard if reverting UI changes. Authentication rollback must retain a reader that enforces stored idle deadlines; do not return to a pre-058 reader after introducing configurable limits (especially limits below 45 minutes). Use a forward-compatible authentication fix and change policy only after all instances run the new runtime.

Keep these values in the GitHub `Production` environment.

Environment secrets:

- `PRODUCTION_AUTH_SECRET`
- `PRODUCTION_DATABASE_URL`
- `PRODUCTION_DATABASE_MIGRATION_URL` (direct, non-pooled restricted migrator connection)

Environment variables:

- `AZURE_CLIENT_ID`
- `AZURE_TENANT_ID`
- `AZURE_SUBSCRIPTION_ID`
- `AZURE_STORAGE_ACCOUNT_NAME`
- `NEXT_PUBLIC_APP_URL`
- `NEXT_PUBLIC_SITE_URL`
- `PRODUCTION_AUTH_URL`
- `PRODUCTION_MIGRATION_EXPECTED_HOST`
- `PRODUCTION_MIGRATION_EXPECTED_DATABASE`
- `PRODUCTION_MIGRATION_EXPECTED_BRANCH_ID`
- `NEXT_PUBLIC_TURNSTILE_SITE_KEY`

The environment must remain restricted to `main`. Keep administrator bypass disabled. The configured wait timer is an intentional final pause before the job can access Production credentials.

## Release procedure

1. Merge the intended release to `main`.
2. Run **Manual production staging deployment** from `main`.
3. Complete the staging acceptance checklist using only synthetic data.
4. Copy the full 40-character SHA from the successful staging workflow run.
5. Open **Actions → Manual production deployment → Run workflow** on `main`.
6. Enter the exact SHA as `release_sha`.
7. Enter `DEPLOY PRODUCTION` as the confirmation text.
8. Review the environment wait period, then allow the workflow to finish.
9. Confirm the database migration status/apply/status step succeeds before the deployment step.
10. Confirm the workflow's production health check succeeds before any broader acceptance testing.

For releases that include or require background jobs, follow the matching worker promotion in [Staging and Production background jobs](production-background-jobs.md). After the Staging web release succeeds, deploy and accept the Staging worker for that same SHA before promotion. After the Production web release and migrations succeed, run **Production background jobs** for that exact SHA. Initial Function Apps are provisioned disabled and require one-time Azure/Key Vault setup.

The workflow fails closed when the SHA is not on `main`, the exact SHA lacks a successful manual staging deployment, Production configuration is missing or points to staging, Azure selects a different subscription, the expected App Service cannot be resolved, or the database target, checksum, baseline, migration, verifier, or ledger checks fail.

Do not put credentials, connection strings, patient data, or other PHI into workflow inputs, names, annotations, or logs.

## Rollback

Application rollback uses the same workflow with a prior commit that:

1. remains on `main`, and
2. has its own successful manual production-staging workflow run.

Enter that prior full SHA and the same confirmation text. Database recovery is a separate controlled procedure; do not use an application rollback to reverse schema or data changes. If a release includes a non-backward-compatible database change, stop and follow the database recovery/cutover plan before redeploying application code.

## Current hold point

Creating this workflow does not authorize production data migration. A specifically approved pre-cutover rehearsal may target only the isolated Azure Production endpoint and empty/synthetic Production database. Do not direct real users, PHI, the production custom domain, or source-system data to it until reference data, monitoring, recovery evidence, and the explicit cutover checklist are complete.
