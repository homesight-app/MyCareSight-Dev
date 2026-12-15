# One-time UAT orphan-task repair before Care Operations foundation

The operator confirmed a retained UAT recovery backup on December 14, 2026.
Its branch ID/retention have not been independently verified by the agent. Keep
that backup unchanged. The latest operator-run UAT catalog inventory reports no
foundation receipts, constraints, policies, triggers, functions, indexes or
generated note column. This supersedes the earlier interpretation that a `false`
FK validation result established an existing partial constraint.

The reviewed data inventory is 15 tasks referring to five absent visits, with
zero agency mismatches, completed timestamps, task notes or related
time/approval/financial/correction/internal-note evidence detected.

**Rehearsal accepted (operator-reported, December 14):** The generated bundle on
disposable UAT-copy branch `br-wild-fire-ake2ohxk` returned `verified=true`,
`failed_migrations=[]`, and `059a and 060-063 verified on the isolated test branch;
no ledger receipts created`. Proceed to step 5 below. This does not establish
that actual UAT has been migrated; its workflow receipts and hosted acceptance
remain required. Keep the separate recovery backup unchanged.

## Scope and safeguards

Managed migration **059a** is listed immediately before 060 and applies **only
to UAT**. It does not become pending in Development, staging or Production.
Existing migration files and receipts, including 060-063, are unchanged.

- The normal runner verifies the expected database host/name/branch and uses its
  existing advisory lock, schema-owner role and single transaction.
- Table locks exclude concurrent visit, task, agency, audit and evidence writes
  during inspection/removal. Temporary owner-only RLS policies provide complete
  visibility and are removed before the migration finishes. Runtime grants and
  permanent policies are unchanged.
- Candidates must refer to an absent visit and a real agency. Tasks whose visit
  still exists are retained. Agency mismatches, completed tasks, nonblank task
  notes and any related operational/financial/internal-note evidence stop the
  entire batch. Unexpected incoming task FKs also stop it, preventing cascades.
- The reviewed ceiling is 15 tasks across five missing visits; a larger count
  requires a new review. A clean target is a no-op. The migration refuses existing
  foundation receipts/objects instead of attempting partial-schema reconciliation.
- Each deletion receives an append-only audit event containing resource IDs,
  operation/migration identifiers and SQL session/execution roles, without row
  contents or an impersonated application actor. The migration asserts equal
  candidate/deletion/audit counts and verifies complete parent visibility before
  removing its temporary policies. The SQL verifier checks policy removal and
  the retained append-only audit trigger. Migration 060 supplies the durable FK.
- The runner records 059a normally. A failure in 059a or any later pending
  migration rolls back deletions, audit events, DDL and new receipts together.

## Rehearse before pushing

1. Create a **disposable branch copied from UAT**, separate from the recovery
   backup. Do not reuse the already-migrated Development rehearsal branch.
2. Generate the branch-bound bundle locally. The following prompt requires you
   to actually type/paste the new disposable branch ID and press Enter:

   ```powershell
   Set-Location 'C:\Dev\MyCareSight-Dev'
   $uatRehearsalBranchId = Read-Host 'Paste the NEW disposable UAT-copy branch ID, then press Enter'
   node scripts/database-migrations/create-care-foundation-test-bundle.mjs --branch-id $uatRehearsalBranchId --include-uat-repair
   if ($LASTEXITCODE -ne 0) { throw 'Bundle generation failed. Stop.' }
   ```

3. In Neon SQL Editor, select **that disposable branch / neondb**, using the
   existing authorized operator that can assume `mycaresight_schema_owner`.
   Execute the **entire** generated
   `node_modules/.cache/care-foundation-test.sql` file. It rejects known shared
   targets and checks the exact disposable branch ID. No connection string is
   needed by the generator. Do not execute this manual bundle on actual UAT.
4. The final row must report `verified=true`, `failed_migrations=[]`, and
   `059a and 060-063 verified on the isolated test branch; no ledger receipts created`.
   On any error, preserve the result and stop; do not stamp receipts or rerun on
   a partially modified clone. The old zero-failure preflight is expected to fail
   on the original orphan data; the new bundle includes the guarded repair first.
5. After successful rehearsal, commit these changes, push the current feature
   branch and use the existing **UAT Azure deployment** workflow for that revision.
   Verify its selected ref and UAT environment target. Its normal migration step
   should apply `059a, 060, 061, 062, 063` and then show no pending migrations or
   checksum mismatches before deploying code. Other older pending migrations, if
   any, still execute in manifest order; inspect unexpected status first.
6. Confirm the five actual UAT receipts and perform the agreed synthetic UI
   acceptance checks. The disposable clone deliberately has no new receipts;
   never copy its ledger or run normal apply on that manually migrated clone.

Regular Development already has verified 060-063 receipts and needs no cleanup
or migration replay for this UAT-only change. The agency Edit Person ownership
error remains deferred to its own later branch.

## Recovery and validation limits

Before commit, runner rollback is automatic. After commit, code rollback cannot
restore removed tasks; use the retained recovery branch under a reviewed restore
procedure that accounts for newer writes. Audit events identify removals but do
not contain recovery copies of task contents. Do not reset shared UAT blindly.

Embedded PostgreSQL tests use synthetic fixtures and cover cleanup, evidence
denial, forced RLS, audit failure, later migration failure, manifest order/scope,
and all five verifiers in the generated rehearsal. They do not replace the real
Neon clone rehearsal, actual-role hosted acceptance or concurrent-load testing.
No application screen, endpoint, background scheduler or runtime query changed.
