# Database Migration Control

Managed migration **057** adds the consolidated client document registry, legacy-source backfill/synchronization, incident RLS, scoped grants, indexes and transactional audit triggers. It and its verifier are part of the normal checksummed manifest; environment workflows apply it once when pending. No standalone apply script or manual ledger insertion is required. Local implementation did not apply it to a hosted database. See [client document rollout and rollback](../plans/client-document-library.md).

Managed migration 055 adds agency-managed employment fields and write guards to the existing private personnel boundary. It follows pending 054 (verified account email changes), uses the same transactional runner/verifier/checksum ledger, and performs no automatic employment-date backfill. See [profile and personnel acceptance](user-email-change.md#unified-profile-and-agency-people-editing). Neither migration was applied to a hosted database by this local implementation.

Status: Phase 3 UAT workflow gate prepared locally. Development and UAT operator rehearsals passed; the workflow change is not deployed until its environment configuration is completed and the reviewed branch is merged.

Development ownership-bootstrap acceptance completed on 2026-11-03. The final verifier passed every role, membership, ownership, extension, and runtime-isolation assertion. A direct `psql` login as `mycaresight_migrator` successfully used explicit `SET LOCAL ROLE mycaresight_schema_owner`, and the synthetic application smoke test passed. Migrations 038 through 040 were subsequently applied and verified manually in Development and UAT; GitHub database-writing automation remains disabled.

The Neon Functions deployment guide is not the schema-migration mechanism for this application. The relevant Neon pattern is isolated branch testing through GitHub Actions. MyCareSight adds environment-scoped credentials, immutable checksums, an append-only ledger, exact target validation, and gated staging/production promotion. A Neon API key is needed only if later automation creates or deletes preview branches; fixed-environment migrations use the dedicated PostgreSQL migrator connection.

## One-time ownership bootstrap

`scripts/database-bootstrap/001-schema-owner-bootstrap.sql` is an owner-run prerequisite, not a managed application migration. It creates the `NOLOGIN` shared owner `mycaresight_schema_owner`, grants membership only to `neondb_owner` and the restricted `mycaresight_migrator`, and transfers non-extension application relations and routines in `public`. It deliberately leaves the database, `public` schema, and extension objects under their existing Neon ownership. Run its verifier before and after a Development rehearsal. Do not run migration 038 until the verifier passes and the security-definer regression checks succeed.

Future migration transactions must use `SET LOCAL ROLE mycaresight_schema_owner`. The ledger records `session_user` as the credential identity and `current_user` as the execution role.

If the Development rehearsal reveals a regression after commit, run `001-rollback-schema-owner-bootstrap.sql` as `neondb_owner`. It reverses only the scoped application-object ownership and migrator membership; it leaves the inert shared role available for diagnosis and retry.

## Purpose

The migration-control boundary replaces manual guesses about missing SQL with an ordered, checksummed manifest and an append-only database ledger. It is provider-neutral and uses the existing PostgreSQL driver. It must never log connection strings, database contents, PHI, or SQL result data beyond migration metadata.

## Files and commands

Managed migration **054** adds verified self-service and administrator login-email changes. It creates authentication request metadata, restricted grants, cancellation triggers and durable rate-limit scopes, with an in-transaction verifier. Apply it through this runner before deploying the matching application. See [the email-change operations guide](user-email-change.md) for acceptance and rollback; no separately applied email-change SQL is needed.

- `scripts/database-migrations/manifest.json` records the immutable legacy inventory digest and managed migrations beginning with 038.
- `scripts/migrations/038-database-migration-ledger.sql` creates the append-only ledger.
- `scripts/migrations/038-verify-database-migration-ledger.sql` verifies the ledger structure and least-privilege grants.
- `scripts/migrations/039-scope-membership-session-revocation.sql` is the first post-ledger application migration. It scopes agency-role synchronization and session revocation to actual authorization changes; its verifier and emergency rollback are documented in `docs/migrations/uat-membership-session-revocation.md`.
- `scripts/migrations/040-agency-managed-caregiver-credentials.sql` is Development/UAT-only. It auto-verifies synthetic pending skill rows, removes caregiver write policies, and adds manager-scoped RLS to caregiver certifications while retaining caregiver self-read access.
- `scripts/migrations/041-production-safe-caregiver-credential-policies.sql` converges every environment on caregiver self-read and agency-manager-only writes without approving, deleting, or otherwise rewriting skill or credential rows. It is the production-safe policy counterpart to the synthetic data conversion in migration 040.
- `scripts/migrations/042-production-reference-data.sql` seeds only reviewed, non-tenant platform reference data in production-staging and Production: six capabilities, 15 task categories, 80 care tasks, four configuration types with 35 values, 27 system skills, 10 unrated billing codes, and six validation rules. It excludes license types, pricing, task-credential links, test credentials, Feature Plans, tenant records, authentication state, operational history, and environment configuration.
- `npm run db:migrations:validate` performs offline filename, manifest, checksum, target-scope, verifier, and transaction-control checks.
- `npm run db:migrations:status` performs the same validation, verifies the exact Neon branch and restricted login role, assumes the shared owner only inside a transaction, and reads migration-ledger metadata.
- `npm run db:migrations:apply` runs approved pending migrations and their verifiers in one transaction, under the shared schema owner. It serializes concurrent runners, fails on target or checksum drift, and records ledger evidence before commit.

The UAT workflow now calls the apply command after application validation/build and Azure subscription verification, but before deploying the matching application SHA. There is no automatic baseline command: legacy baseline evidence requires human review and a separately approved insert.

The manual production-staging workflow uses the same fail-closed ordering. It
validates and builds the selected `main` commit, verifies the Azure subscription
and exact App Service staging slot, applies and verifies database migrations for
that same SHA, and only then deploys the prepared artifact. The workflow remains
manual and bound to the protected `production-staging` GitHub environment.

## UAT GitHub environment configuration

Before merging the UAT workflow gate, create or review the GitHub environment named `uat`. It should allow deployment only from `main`. Add these values directly to that environment; do not paste their values into issues, pull requests, workflow logs, or repository files:

- Environment secret `UAT_DATABASE_MIGRATION_URL`: the direct Neon connection for `mycaresight_migrator`, distinct from the application runtime URL.
- Environment variable `UAT_MIGRATION_EXPECTED_HOST`: the exact hostname in that migrator URL.
- Environment variable `UAT_MIGRATION_EXPECTED_DATABASE`: `neondb`, unless the approved UAT database is explicitly renamed.
- Environment variable `UAT_MIGRATION_EXPECTED_BRANCH_ID`: the exact UAT `br-...` identifier verified during rehearsal.

Existing UAT application and Azure deployment secrets must remain available to the `uat` environment. Environment secrets override repository secrets with the same name. UAT is intentionally automatic after merge and therefore does not require a reviewer; staging and production retain their manual/protected promotion boundaries.

On a `main` push the single UAT job checks out one commit, tests and builds it, authenticates to the approved Azure UAT subscription, runs migration `status`, `apply`, and `status` with `MIGRATION_RELEASE_SHA=${{ github.sha }}`, then deploys that already-built artifact. If target validation, migration SQL, verifier evaluation, or ledger recording fails, the application deployment step is not reached.

## Production-staging GitHub environment configuration

The `production-staging` environment must retain its `main`-only deployment
branch restriction and existing Azure/App Service values. Add the following
database migration values directly to that environment:

- Environment secret `STAGING_DATABASE_MIGRATION_URL`: the direct, non-pooled
  Neon connection for the production-staging `mycaresight_migrator` login.
- Environment variable `STAGING_MIGRATION_EXPECTED_HOST`: the exact hostname in
  that migrator URL.
- Environment variable `STAGING_MIGRATION_EXPECTED_DATABASE`: `neondb`, unless
  the approved database has explicitly been renamed.
- Environment variable `STAGING_MIGRATION_EXPECTED_BRANCH_ID`: the exact
  production-staging Neon branch identifier (`br-cool-math-akloyox0` at the
  time of the controlled rehearsal).

Do not reuse the UAT or production migrator credential. The first accepted run
should show migration 041 as pending, apply it with the workflow commit SHA,
verify it, and deploy that same SHA. A later no-op run must report no pending
migrations and no checksum mismatches.

## Production GitHub environment configuration

The protected `Production` environment must keep its existing `main`
restriction, wait timer, Azure OIDC values, and application secrets. Add these
database migration values directly to that environment:

- Environment secret `PRODUCTION_DATABASE_MIGRATION_URL`: the direct,
  non-pooled Neon connection for the Production `mycaresight_migrator` login.
- Environment variable `PRODUCTION_MIGRATION_EXPECTED_HOST`: the exact hostname
  in that migrator URL.
- Environment variable `PRODUCTION_MIGRATION_EXPECTED_DATABASE`: `neondb`,
  unless the approved database has explicitly been renamed.
- Environment variable `PRODUCTION_MIGRATION_EXPECTED_BRANCH_ID`: the exact
  Production Neon branch identifier (`br-raspy-sound-akbjvszs` at the time of
  the controlled bootstrap).

The manual Production workflow takes an approved `release_sha`, proves that
exact SHA is on `main` and passed the manual production-staging workflow, builds
it, verifies the Azure Production target, runs migration `status`, `apply`, and
`status` with `MIGRATION_RELEASE_SHA` set to that input SHA, and only then
deploys and health-checks the application. Do not substitute `github.sha` for
the approved input: a manual run can be launched from a newer `main` commit than
the release being promoted.

## Legacy boundary

Migrations through 037 predate the ledger and were applied manually. The legacy inventory checksum proves whether those repository files change after this baseline; it does not claim that every optional corrective or environment seed ran in every branch.

Before recording `037-baseline-legacy-state` in any database:

1. Confirm the connection identifies the intended Neon branch and database.
2. Run all applicable legacy verifier scripts for that environment.
3. Record any intentionally excluded corrective or environment-only script in the baseline evidence.
4. Resolve every failed or unexplained verifier; do not mark the baseline complete merely to advance deployment.
5. Review the generated status report without including row content or credentials in GitHub artifacts.

Migration 037 is staging reference data. It is part of the immutable repository inventory but is not authorization to seed production. Synthetic migration 003 is excluded from automated inventory and must never run against production.

## Read-only status configuration

Set these values only in the intended shell or protected GitHub environment:

- `DATABASE_MIGRATION_URL`: a dedicated migration-owner connection, never the runtime application URL.
- `MIGRATION_ENVIRONMENT`: `development`, `uat`, `production-staging`, `production`, or `environment-base`.
- `MIGRATION_EXPECTED_HOST`: the exact hostname from the approved target connection.
- `MIGRATION_EXPECTED_DATABASE`: the expected PostgreSQL database name.
- `MIGRATION_EXPECTED_BRANCH_ID`: the exact `br-...` Neon branch identifier from the approved target.
- `MIGRATION_RELEASE_SHA`: full lowercase 40-character Git commit SHA required by `apply` and recorded with newly applied rows.

The command compares the URL hostname and database before connecting, then verifies `current_database()`, `neon.branch_id`, and `session_user=mycaresight_migrator`. It prints only counts, migration IDs, and checksum state; it does not print credentials, SQL text, verifier row content, or application data.

## Controlled apply behavior

### Missing 040 receipt after 041 is already recorded

The ledger can legitimately contain 041 without 040, for example when a Development branch originated from an environment where the Dev/UAT-only 040 was excluded. Before the runner correction, it treated the missing 040 receipt as pending and tried to recreate manager policies already installed by 041. The duplicate-policy error rolls back that entire apply transaction, including 040's attempted data conversion; later migrations such as 054/055 do not commit in that run.

The manifest explicitly declares `040.supersededBy = "041"`. Status and apply recognize that relationship only when 038 and the reviewed legacy baseline exist, the applicable 041 ledger receipt matches its immutable filename/checksum and is not a baseline receipt, and the **current 041 verifier passes**. Status performs these reads in a read-only transaction; apply verifies under its existing transaction/advisory lock before later migrations execute. Status/apply report `040 -> 041` separately from pending/applied migrations. No 040 receipt is inserted or changed, and the old synthetic skill auto-approval is not replayed. Existing recorded 040 receipts retain normal checksum checks. Fresh Dev/UAT targets without a 041 receipt retain the original sequence. Production scopes are unchanged and continue to exclude 040.

If receipt or policy verification fails, stop and inspect the safe assertion metadata. Do not drop policies, alter historical SQL/checksums, insert a fake receipt or approve pending caregiver skills to get past this failure. An absent/mismatched 041 receipt cannot be inferred from policy names. A corrective policy migration, if needed, must be reviewed separately.

Operator recovery: commit the runner/manifest correction on the release branch, reload the existing private Development migrator configuration, update `MIGRATION_RELEASE_SHA` to that commit, then run validate, status, apply and status with native exit-code checks. For the reported state, a passing status should show only 054/055 pending plus verified supersession `040 -> 041`. After a successful apply those pending IDs should be gone. An ambiguous connection/commit failure still requires ledger inspection before retrying. No migration SQL or database repair needs to be pasted separately. Reverting the runner correction restores the original pending-040 failure; it does not roll back committed later migrations or change data.

The runner opens one database transaction, takes a transaction-scoped advisory lock, and uses `SET LOCAL ROLE mycaresight_schema_owner`. For each pending migration it executes the immutable SQL, evaluates its declared verifier expectations, and inserts the ledger row in that same transaction. Any SQL error, false verifier assertion, nonzero required count, checksum mismatch, target mismatch, or ledger error rolls back the entire run.

Postgres.js can return multiple Result arrays for a verifier with maintenance commands plus an assertion SELECT. The runner extracts exactly one assertion result set and ignores only results without columns or rows. Multiple assertion SELECTs, including empty SELECTs, fail closed; ordinary single-SELECT verifiers retain the same checks. The final assertion must still contain exactly one row with all required booleans true and counters zero.

If an earlier runner reports `Migration 047 verifier must return exactly one row`, do not edit SQL/checksums or manually mark it applied. That version misinterpreted the driver's multiple results and failed before ledger insertion/commit. Commit the runner correction, update `MIGRATION_RELEASE_SHA` to the new local commit, restore the private migrator URL if the operator shell cleared it, and run status before retrying the normal Development apply. Confirm the expected pending IDs, no drift and the existing baseline. Inspect ledger metadata first if the failure was instead a connection/commit error. The runner does not adopt a reported manual success as a receipt.

If the ledger does not exist, the runner applies only migration 038 and stops. The reviewed `037-baseline-legacy-state` record must exist before it will apply 039 or later migrations. This prevents an automated job from treating the repository inventory checksum as proof that every legacy change ran in a target.

Ledgers that were created manually before this runner may still be owned by `neondb_owner`. Run `scripts/database-bootstrap/002-ledger-owner-repair.sql` once as `neondb_owner`, then require every assertion in `002-verify-ledger-owner-repair.sql` to be true. New ledgers created by the runner are already owned by `mycaresight_schema_owner` because migration 038 executes after the local role change.

## Managed migration rules

Beginning with migration 038:

- add every migration and verifier to `manifest.json`;
- never edit an applied migration; create a new corrective migration;
- use lowercase SHA-256 checksums;
- omit `BEGIN`, `COMMIT`, and `ROLLBACK` because the future runner will own the transaction;
- set local lock and statement timeouts in the migration;
- keep schema migrations environment-neutral;
- keep synthetic fixtures and environment-only seed data outside the managed production sequence;
- use expand-and-contract releases for destructive changes; and
- verify RLS, grants, constraints, and reference-data integrity without returning PHI.

Migration 039 is registered but must remain pending until migration 038 and the
approved legacy baseline have been recorded in the target environment. Its
presence in the manifest is not authorization to skip that gate or apply it to
all branches simultaneously.

Migration 041 is safe to apply after migration 040 or on an environment where
040 was intentionally skipped. It drops both legacy and manager policy names
before recreating one exact policy set, forces RLS on both qualification tables,
and makes no application-data changes. Existing `self_reported` rows remain
pending until an authorized agency manager reviews them.

Migration 042 is intentionally scoped to `production-staging` and `production`.
It reuses the canonical identifiers rehearsed in staging but separates safe
platform defaults from staging-only business/test configuration. Existing
canonical identifiers must match exactly or the migration rolls back. Missing
canonical rows are inserted, unrelated additional rows are not overwritten,
and a second execution is a no-op. License offerings, platform pricing, Feature
Plans, agencies, users, and operational records require separate business or
cutover decisions.

## Agency lead outcomes (047)

Migration 047 registers `closed_signed` / Closed – Signed and `closed_not_signed` / Closed – Not Signed through the existing controlled deployment sequence. It changes the agency stage definitions and matching patient-context lead values atomically, preserves IDs/flags/order/status/timestamps, and records content-free system audit events. The runner validates the registered checksum, runs the verifier, and writes the 047 ledger receipt in the same transaction. Runtime roles gain no access; narrowly scoped owner maintenance policies are removed by the verifier before commit. The verifier holds only aggregate counters in a temporary relation which is dropped on commit.

The operator reports running the earlier `scripts/manual/agency-lead-outcomes/001-rename-labels.sql` in Dev. **Do not undo that change or insert an artificial ledger row.** Run the normal controlled apply after committing this release and configuring its exact target/release SHA. Migration 047 is idempotent: on the already-correct Dev state it performs no data/audit rewrites, verifies the resulting codes/labels and policy cleanup, and adds the normal ledger receipt. If Dev received only the earlier label-only version, it completes the remaining code migration before verifying. A reported manual success never replaces verification. Once the receipt exists, later runner invocations skip 047; filename/checksum drift stops deployment.

With the existing approved migration configuration loaded privately for the intended environment, local operator commands are:

```powershell
npm.cmd run db:migrations:validate
npm.cmd run db:migrations:status
npm.cmd run db:migrations:apply
npm.cmd run db:migrations:status
```

`apply` requires the matching committed `MIGRATION_RELEASE_SHA` and applies **all** pending migrations approved for that environment, not just 047. Review `status` before applying. Do not point a production connection at an uncommitted local checkout or substitute an older SHA. Existing Dev/UAT/staging/Production promotion and approval boundaries remain; their configured workflows already call the runner before deploying the matching artifact. Keep stage/lead writes paused across the migration/application boundary, then refresh open sessions before resuming writes. No new workflow, credential or automatic production deployment is introduced.

These files must run through the runner; do not execute either managed SQL file independently. The historical manual copies are retained only as execution provenance/test fixtures. They are superseded for deployment. This registration covers the outcome change; older manual agency-branch foundation scripts are not retroactively certified or recorded by migration 047 and remain a separate reconciliation gap.

## Client lifecycle migration 048

Migration 048 and its registered verifier run only through the controlled runner. It replaces patient Intake (`pending`) with `in_progress`, adds `on_hold`, preserves Active/Inactive, and defaults new clients to In-Progress. Pending-client updates receive content-free system audit entries; no historical reasons are invented. It adds an agency/status/created-at/ID listing index, `internal_notes.is_status_reason` and a trigger retaining those notes unchanged. Other domains' pending/status values are unchanged.

Use the same committed application/migration SHA, review normal migration status (**apply includes all pending approved migrations**), take the normal recovery point, then apply in Dev before UAT and later environments. Pause client creation/conversion/status writes across migration/deployment: old code can submit pending or mislabel new statuses. Deploy matching code before resuming; refresh open browser sessions. Do not modify migration 044 or bypass the ledger with manual SQL. Codex has not applied these files to any live environment.

Acceptance: direct/converted clients start In-Progress; four status filters/badges agree; On Hold/Inactive require a reason in client Notes; cancel or note/audit failure leaves status unchanged; stale edits fail; another agency cannot mutate the client; reason notes cannot be overwritten/deleted; completed request replay creates no duplicates. Scheduling/EVV/billing records remain unchanged. SQL/verifier/ledger failures roll back data and maintenance policies. After commit prefer a forward fix; old-code rollback needs separately reviewed restoration preserving new history, not an automatic status down-map.

Implementation files for this batch:

- Shared model/form/write path: `src/lib/client-status.ts`, `src/lib/schemas/client-status.ts`, `src/lib/repositories/client-status.ts`, `src/app/actions/client-status.ts`, `src/components/ClientStatusModal.tsx`.
- Client entry points/display: `src/app/actions/patients.ts`, `src/app/actions/leads.ts`, `src/components/AddNewClientModal.tsx`, `src/components/LeadDetailContent.tsx`, `src/components/ClientsContent.tsx`, `src/components/ClientDetailContent.tsx`, `src/app/pages/agency/clients/page.tsx`, `src/lib/map-inserted-patient-to-list-row.ts`, `src/lib/supabase/query/patients.ts`.
- Notes/history: `src/lib/repositories/internal-note-reads.ts`, `src/lib/repositories/internal-note-writes.ts`, `src/components/InternalNotesPanel.tsx`.
- Database/documentation: both migration 048 SQL files, `scripts/database-migrations/manifest.json`, this runbook and `docs/hipaa/compliance-log.md`. Earlier migration SQL/checksums remain unchanged.
- Regression coverage: new `src/_tests_/client-lifecycle.test.ts` and `client-status-action.test.ts`; updated agency-branches, agency-client-list-page, clients-data-table, internal-note-reads, internal-note-panel, database-migration-control, go-live-intake-forms and lead-to-client-conversion-contract tests; status-dialog browser coverage in `e2e-isolated/go-live-intake.browser.ts`.

Performance/accessibility: client result pages remain capped at 50, with existing server-side search/sort/branch filters. The new index supports agency/status ordering; no new whole-list download, polling or notes prefetch is added. Dialog status/reason selection is local until save, with inline field errors, required labels, keyboard focus containment/return and Escape/cancel. Browser review uses synthetic records only. The existing Notes panel remains capped at 500 notes; no 10x load benchmark or live environment end-to-end acceptance was run.

## Client milestone dates and scheduled statuses: migrations 050/051

Migration 050 adds nullable PostgreSQL DATE columns `initial_assessment_date`, `service_start_date` and `service_end_date` to patients. It does not infer dates from creation/update timestamps or change historical patient, visit, time-entry, scheduling or financial rows. The existing `created_at` timestamp stays unchanged and is displayed as Created Date.

Apply through the normal verified runner in Development before testing the matching date-enabled code. The registered UAT, production-staging and production workflows apply pending migrations before deploying their matching SHA. No separate SQL Editor/manual untracked script is needed. Status/apply/status must use the correct environment, expected branch/host/database and isolated migrator role; the verifier returns one row and retains forced RLS and role isolation. Do not edit already-applied migrations 047–049.

Overview uses the existing profile editor for optional Initial Assessment Date and manual Service Start Date. When the manual start is blank, a shared server query returns the earliest actual clock-in/corrected start for an in-progress or completed visit. Unworked scheduled, missed, cancelled and voided visits do not count. It converts that actual instant using the visit's stored time zone; an unknown zone leaves the derived date unknown. An untouched derived date is not copied into the manual column during an unrelated profile edit, so approved visit corrections remain reflected. Manual historical dates take precedence and can be cleared to return to the visit-derived value.

Status Management is a dropdown for all four statuses. On Hold/Inactive changes collect a Service End Date and required reason in the existing dialog. All dates (past/today/future) apply the selected status immediately when saved. The status, latest end date, permanent reason note and metadata-only audits commit atomically. Replays are harmless; a same-status date correction requires a reason and the expected prior end date, preventing stale overwrites. Returning from On Hold/Inactive to Active preserves the original start and clears the current End Date; later closures replace the displayed latest end while previous dates remain in permanent status notes. End Date is a service-stop milestone, not the most recent completed visit's date. No future visits are cancelled and no EVV/billing history is rewritten.

Migration 051 is retained as immutable history and supplies the shared first-actual-service function. Migration 053 retires its scheduled processing routine and app plan-creation grants while preserving saved plans, notes and existing forced RLS. The current editor applies all status changes immediately, including with a future End Date. No worker deployment or heartbeat is required. See [manual status/date operations](client-status-scheduling.md).

The 051 audit baseline compatibility correction is retained: audit owner/RLS flags stay unchanged; patients/notes and new plan tables keep forced RLS. Do not rewrite applied SQL/checksums or enable audit RLS blindly. The manual-only transition is a separate managed migration (053), not a change to the earlier ledger entries.

The partial `visit_time_entries_patient_first_service_idx` orders actual entry times within agency/patient scope. The detail query returns one date, not a visit collection, with no extra browser request or polling; it can scan past invalidated visits to find a qualifying record. Other detail tab payloads remain lazy. Deployed query plans and production/10x traffic benchmarks remain acceptance work.

Acceptance: optional dates remain blank for unknown history; Create Date is read-only; edited dates survive reload; unrelated saves leave automatic starts automatic; recorded/corrected visits use their own calendar zone; repeated holds retain earlier notes; stale edits, note/audit failures and foreign-agency mutations leave status/dates unchanged. Include Clients-list status changes and profile status/date corrections in UAT checks. Refresh open tabs after deployment because old status dialogs do not submit End Date.

Rollback should preserve the added columns/index, scheduled plans, permanent notes and saved dates. Prefer a forward fix. If old application code is restored, keep automatic processing retired and review status/date writes: old code may still expect scheduling. Do not drop dated patient data or change the migration ledger to simulate a rollback.

## Status reason INSERT access: migration 052

Migration 008 grants internal-note INSERT by an explicit column list. Migration 048 added `is_status_reason`, but did not extend that list. A normal On Hold/Inactive change can therefore fail with SQLSTATE 42501 at the permanent-note insert even when the client/status/date are valid. Synthetic fixtures must use the original column grants, not table-wide INSERT/UPDATE, to exercise this path.

Migration 052 adds only `INSERT(is_status_reason)` for `mycaresight_app`, retaining existing forced RLS and the permanent-note retention trigger. Its verifier checks the marker grant and that table-wide INSERT, marker UPDATE and jobs-marker INSERT access are unchanged. A verifier/transaction failure rolls the grant back. Earlier SQL/checksums stay unchanged; apply 052 through normal Development status/apply/status, then the configured UAT and manual staging/production workflows. No manual ledger row or standalone GRANT is required. A scheduler is not needed for today's/past status changes.

For a UAT status-save failure, confirm that the matching deployment applied 052. The read-only catalog check `SELECT has_column_privilege('mycaresight_app','public.internal_notes','is_status_reason','INSERT') AS status_reason_insert_allowed;` exposes no record data. New server diagnostics use `[database]` with fixed stages `client-status-note`, `client-status-update`, `client-status-audit`, etc., and allowlisted SQL/transport codes. A 42501 note-stage event identifies a permission failure; unknown failures stay unclassified. Never share reason text, SQL parameters, client IDs, request payloads or raw errors. Business mutations are not retried automatically.

## Migration test runner ownership

`scripts/database-migrations/*.test.mjs` uses Node's test runner and must not be transformed or collected as a second Jest suite. `jest.config.ts` excludes only those Node-runner files; `src/_tests_/migration-supersession.test.ts` still launches the suite with `node --test`, asserts successful execution and checks its 17 passing cases. The full CI command includes that wrapper. The synthetic 047 runner harness exposes the actual migration-control module exports, overriding only synthetic target configuration and intentional verifier failure, so new CLI imports do not silently drift from a hand-maintained partial mock.

For a local CI check in PowerShell:

```powershell
npm.cmd run test:ci -- --runInBand
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run db:migrations:validate
```

`--runInBand` limits local test concurrency; it does not narrow test selection. These checks use synthetic fixtures/offline migration validation, do not apply migrations to Neon and do not change a ledger. A failed PR check requires committing/pushing the corrected test/configuration files so GitHub tests the new commit; rerunning an unchanged failing commit does not include local fixes. Reverting this test-only correction requires no application or database rollback.

## Audit history protection: migration 059

Managed **059 — append-only audit history** leaves existing audit rows, table ownership, RLS policies/flags and application SELECT/INSERT access unchanged. It removes application/jobs/PUBLIC UPDATE (including column grants), DELETE, TRUNCATE and TRIGGER privileges and adds an ALWAYS statement guard against historical UPDATE/DELETE/TRUNCATE. No row backfill, manual ledger entry or standalone grant script is required.

Use the normal target-verified Development status/apply/status and deployment workflow gates. The migration requires the isolated schema owner, the expected audit-table owner, existing application read/insert grants, and runtime roles that cannot assume schema ownership. Unexpected inherited mutation privileges or verifier failures abort and roll back the migration. Inspect the underlying ownership/grant discrepancy before retrying; do not weaken the verifier or grant ownership to the runtime. These checks execute on each actual deployment target; local synthetic tests do not establish Production parity.

After Development/UAT application, verify one client address create/edit/primary change, one contact save with blank optional phone/email, and normal status/note/document actions that append audit events. Use synthetic records. An authenticated runtime must retain its authorized audit reads and inserts, while direct audit UPDATE/DELETE/TRUNCATE are denied. The migration's verifier tests privileges/guard metadata without changing history. Audit-read tenant scoping remains a separate review item; 059 deliberately does not blanket-enable RLS.

On application rollback, retain 059's guard and restricted grants: existing audit writers append with INSERT. Do not disable the guard or restore runtime mutation privileges to resolve an application error. Retention, repair, restore or an exceptional purge needs a separately reviewed owner-controlled procedure; schema owners remain able to alter DDL, so this is not an independent WORM/administrator-proof archive. The address ownership fix should be corrected forward rather than rolled back to its vulnerable action.

## GitHub enablement gate

Do not extend `db:migrations:apply` to protected staging or production jobs until:

1. the runner tests and offline validation pass;
2. the ledger ownership repair is verified where an existing ledger needs it;
3. a no-op status/apply rehearsal succeeds first in Development and then UAT with exact branch IDs (completed 2026-11-05);
4. the UAT GitHub environment is configured and its first automated no-op run is accepted;
5. each later GitHub environment has a separate migrator URL secret and non-secret expected host, database, and branch ID;
6. each workflow proves database migration completes before deployment of the same SHA;
7. recovery points and failure handling are exercised; and
8. production reviewer controls are revisited after cutover.

The intended promotion policy remains automatic UAT migration after merge, manual environment-gated staging migration, and protected manual production migration. Database migration must complete and verify before the matching application SHA is deployed.

Managed **058 — session idle deadlines** adds a persisted idle-expiration column and compatibility guard to `auth_sessions`. Existing rows retain their effective previous 45-minute deadline, including expired rows; defaults created by older application instances remain compatible. The new runtime must start only after this migration verifies successfully. Use the normal target-verified Development runner and the existing environment deployment migration gates, not an ad hoc SQL script or a manual ledger insert. Future changes to the App Service setting `SESSION_IDLE_TIMEOUT_MINUTES` require only an app restart; they do not require another migration/deployment. See `docs/operations/production-deployment.md` for adoption and rollback semantics. This session prepared and tested the migration using synthetic PostgreSQL fixtures; it did not apply it to a live database.
