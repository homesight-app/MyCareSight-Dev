# Agency person email integrity and credential changes

Changes are on `fix/agency-user-management-isolation`. All fixtures are synthetic.
The agent inspected only regular Development schema metadata. No live repair,
migration apply, Production connection, merge or deployment was performed.

On 2026-12-16 the operator reported successful Development cleanup and supplied
runner output showing 064/065 applied with committed verifier evidence. Final
Development status: 28 ledger rows, no pending migrations, no checksum mismatches
and the legacy baseline recorded. This is operator-provided evidence, not an
independent agent database inspection. Hosted acceptance and each higher
environment's preflight/receipts remain outstanding; retain the recovery branch.

## Behavior

- Email comparison trims surrounding spaces and ignores case within each agency.
  Blank contact emails remain optional and do not identify a person.
- One active officer/contact record represents a person with multiple officer
  roles. An existing login retains its UUID, email, password and agency.
- Existing Organization/onboarding screens project that person into each of
  their assigned role slots. Saves resolve the canonical contact by email/role,
  retain its role array and refuse a stale private-field encryption target.
  Removing the owner responsibility retains the person's other officer roles.
- Adding another contact with the same email returns a duplicate error. Edit
  the existing person or use its Give System Access action instead. Database
  indexes/triggers protect older writers and concurrent requests as well.
- Grant System Access commits its explicit contact UUID link, account, role,
  private copy and audit together. Setup email delivery follows commit.
- Credential changes use the existing editor and compatibility action. Only a
  platform administrator or the active owner of the matching agency may change
  another Agency Admin/Coordinator account. Self changes, foreign accounts,
  forged role-record IDs and inconsistent active memberships are refused.
  An inactive target stays inactive. Sessions are revoked on a real change.

## Managed migrations

**064** restores `change_person_credential` as an invoker function with explicit
runtime execution, fresh authorization, row locks, existing membership triggers,
session revocation and an atomic identifier-only audit. It preserves old role
rows as inactive history and reuses them on subsequent conversions. People
selects only the account's current role so old rows do not display a stale badge.

**065** reconciles only unambiguous same-agency email groups. It unions officer
roles, retains the linked or oldest contact as canonical, fills a missing login
phone where there is one consistent source, and archives extra contact rows as
inactive. It audits source/canonical IDs and retains all original rows, role
record IDs and references. No records are deleted and no new login or privilege
is granted by reconciliation. It then installs active-contact unique indexes
and matching contact/account email guards.

Names, phones, optional employment/licensing fields and account links must not
conflict. Groups with legacy private fields (dates, identifier or home address)
require explicit review; ciphertext is never copied across record IDs. A conflict
raises an aggregate-only error and rolls back the entire pending migration batch.
It does not guess or partially clean the data. Unrelated inactive contacts remain.
Repeated active contacts linked to one account but carrying different or missing
emails are reported separately as `conflicting_linked_contact_groups`; they require
review even when the email-based candidate count is zero.

### Development conflict diagnosis

For the verified regular Development branch only, run
`scripts/database-migrations/person-integrity-development-review.sql` after the
aggregate preflight identifies duplicate contact groups. This is a READ ONLY
query guarded to `br-orange-king-ak6x0qwa`; it performs no repair and creates no
ledger receipt. It returns agency/contact/group IDs, anonymous name-variant
numbers and private-field presence flags, never actual names, emails, dates,
addresses, identifier derivatives or ciphertext. Results are limited to 200 rows
and 100 per group with total/truncation indicators. Empty output does not resolve
single-contact/account conflicts or ambiguous linked-account groups reported by
the aggregate preflight; this report specifically covers duplicate contacts.

For UAT, staging or Production, prepare the same read-only query with that
environment's branch guard using
`node scripts/database-migrations/prepare-person-integrity-review.mjs --environment uat`
(or `production-staging` / `production`). The ignored output is
`node_modules/.cache/person-integrity-uat-review.sql`, with the corresponding
environment name for other targets. This offline helper reuses the existing
bounded query; it does not open a connection, repair data, create receipts or
relax the Development repair's guard. It accepts only the four explicitly
mapped existing targets. Verify the returned branch identity and truncation
flags; identical aggregate counts across environments do not prove identical
records or synthetic-data status. Review actual target IDs and preserve real
person records before preparing any cleanup; retain a target-specific recovery
copy before writes.

Review real identities only in the authorized application/database, without
posting the values in chat or committing them. A later repair must be scoped to
reviewed IDs, preserve private fields and original rows, include audit evidence
and retain a recovery branch. Synthetic Development data does not authorize a
broader cleanup in UAT or Production or relaxing migration 065's checks.

### One-time archive of the reviewed synthetic Development contacts

The operator confirmed the two conflicting Development groups are synthetic and
provided eight unlinked contact IDs across two agencies (groups of three and
five). Three contacts have birth-date/home-address fields; none has an account
link. Prepare a targeted **archive of all eight**, without guessing a canonical
identity, combining roles or transferring private values. Every original row,
private field and reference remains; these test contacts leave the active list.

The operator's identifier/flag-only review is stored locally in ignored
`node_modules/.cache/development-person-review.json`, outside tracked fixtures.
It contains no names, emails, private values or ciphertext. If this local file is
lost, rerun the read-only review and retain the result locally; do not substitute
another dataset without a new review.

1. Create and retain a **new recovery branch copied from regular Development**.
   The generator validates the supplied ID's form and refuses shared/prior known
   targets, but cannot verify the backup exists, its parent or retention.
2. Run `node scripts/database-migrations/prepare-development-person-repair.mjs
   --backup-branch-id <new-recovery-branch-id>`. This offline command loads no
   credentials, executes no SQL and generates preview/apply files in the ignored
   cache. Existing output files are not overwritten; retain/move earlier output
   before generating another repair. Preview and apply share one repair UUID.
3. Copy the complete `node_modules/.cache/development-person-repair-preview.sql`
   into regular Development's Neon SQL Editor as its authorized read-all
   operator. Expected preview: eight archived contacts and eight audit events,
   followed by ROLLBACK. Original rows/statuses/audits remain unchanged.
4. After successful preview, execute the complete corresponding `apply.sql` file
   in the same target. Expected calculated result: `repair_committed=true`,
   `archived_contacts=8`, `audit_events=8`; no 064/065 receipts are created by the
   repair. If output is missing, false or an error occurs, inspect state before
   retrying. An existing repair UUID/audit or recorded 065 is refused.
5. Commit tracked tooling/documentation changes before the normal migration
   runner's clean-worktree check. Run validate/status/apply/status using the
   Development migrator URL and committed SHA. The normal runner applies and
   records pending 064/065; the archive is not a managed migration/receipt.

The SQL requires database `neondb` and branch `br-orange-king-ak6x0qwa`, existing
read-all/update/audit operator privileges, the migration advisory lock and table
locks. It rechecks exact IDs/agencies/group membership/name-variant/presence
flags, refuses new matching accounts and verifies all non-status fields remain
unchanged. Eight identifier-only audit events and the archive commit atomically;
audit errors or any remaining aggregate-preflight conflict roll back the batch.
No roles, grants, RLS, triggers, login credentials or ledger records change.

This is Development test-fixture cleanup only. Do not execute it in UAT, staging
or Production, and do not broaden migration 065 to hide conflicts there. A code
revert cannot unarchive committed records. Use the retained backup, original rows
and repair audit IDs for reviewed recovery that preserves subsequent writes;
do not automatically reactivate contacts after 065 installs the uniqueness guards.

## Rehearsal and release

### Separately reviewed UAT synthetic archive

The operator confirmed UAT's two conflicting groups are synthetic and supplied
a UAT-scoped eight-record diagnostic plus recovery branch `br-wispy-shadow-akp2svtu`.
Store that identifier/flag-only result in ignored
`node_modules/.cache/uat-person-review.json`. Its record IDs/flags match the earlier
Development report, but this is independently supplied UAT evidence; do not infer
another environment's state from matching counts or reuse its generated SQL.

The shared archive implementation now has separate, fixed Development and UAT
builders. The original Development API/CLI/target guard and already generated
SQL remain intact; the UAT entry point is
`node scripts/database-migrations/prepare-uat-person-repair.mjs --backup-branch-id br-wispy-shadow-akp2svtu`.
It generates ignored `uat-person-repair-preview.sql` and
`uat-person-repair-apply.sql`, bound to `neondb` / UAT `br-nameless-thunder-akauizrh`.
No staging/Production archive builder is provided. Shared targets, the opposite
environment's known recovery copy and inconsistent review inputs are refused.

Execute preview then apply in the **actual UAT SQL Editor**, not in its recovery
copy. Expected preview: eight archives/eight audits followed by ROLLBACK. Expected
apply: calculated `repair_committed=true`, `archived_contacts=8`, `audit_events=8`.
All eight test contacts leave the active list; original/private fields and
references remain, and no login/role/ledger changes occur. The audit operation is
`uat_synthetic_person_archive`. All exact-ID, lock, drift, private-field-retention,
new-account-match, audit-rollback and post-preflight checks are shared with the
tested Development implementation. Keep the recovery copy; parentage/existence
and retention remain operator checks that offline generation cannot verify.

After successful repair, commit/push the reviewed code and run the existing UAT
migration/deployment workflow. It applies pending 064/065 and records normal
receipts before deploying code. Do not add receipts manually or run the
Development-only connection-string runner against UAT. Stop on errors or an
ambiguous apply result; use current audit/ledger evidence before any retry.

### Standard environment promotion

1. Retain a recovery branch of the intended database. Rehearse on a separate
   full-data clone, with runtime and migrator connections targeting that clone.
2. Run `scripts/database-migrations/person-integrity-preflight.sql` in that
   clone's Neon SQL editor. It is read-only and returns aggregate counts only.
   Nonzero conflict/private counts require review before promotion; no automatic
   conflict resolution is included. A zero count is not a substitute for rehearsal.
3. Use the normal target-verified migration runner to validate/status/apply/status
   on the rehearsal clone. Both migrations and their live verifiers must pass.
4. Check one table row with all roles, contact and login editing, duplicate Add
   and email-change refusal, Give System Access, both credential directions,
   retained inactive status, re-login after revocation and cross-agency denials.
   Repeat in UAT with synthetic agency identities.
5. Promote the reviewed code through the existing deployment workflows. The normal
   runner records 064/065 for each environment; do not manually add receipts or
   change older checksums. These migrations apply to all managed environments.

The current Add Person, Organization and public onboarding forms retain their
legacy state/manual client validation; server contact creation now uses the
shared Zod schema. React Hook Form/client schema adoption is a separate UI
maintenance item; this change adds no new modal or layout. Email/password
verification and private field encryption are retained. Public onboarding still
uses its existing sequence of writes; errors are now returned instead of being
silently ignored. A full public-onboarding transaction redesign was not included.

## Rollback and limits

### Shared table acceptance

The same feature branch adopts the existing DataTable for People and both
Caregiver surfaces. This adoption adds no migration beyond the separate 064/065
work above. People now uses a server-filtered/sorted 50-row page; caregivers keep
their existing 50-row server pages. In UAT, verify:

- Search, officer-role/credential filters, Active/Inactive, sorting and paging
  return the complete matching set without duplicated or skipped records.
- The toolbar contains one Add action and Refresh. People rows open Edit Person;
  agency caregiver rows open their profile; admin agency caregiver rows open
  their existing settings. Menus continue to operate independently.
- Give System Access, status changes, contact edits and private/security actions
  retain their permissions and refresh the authoritative page after success.
- Private details are requested only when opened; leaving the directory idle
  adds no directory polling. Test with two synthetic agencies and verify foreign
  records cannot appear or be edited through a forged request.
- Caregiver query parameters survive paging and Back/Forward; failed loads offer
  Retry. Narrow toolbars wrap, while wide tables scroll within their container.

The synthetic browser adapters exercise the actual table components without
connecting to a hosted database. They do not replace authenticated UAT acceptance
or hosted capacity checks. Existing manual Add/settings form validation remains
a separate maintenance gap.

### Data reconciliation recovery

A code revert cannot undo reconciled contact links, archived status or role
unions. Use the recovery branch and retained source/audit IDs to prepare a
reviewed restoration that preserves later writes. Do not reset a live database
to an old copy without reconciling subsequent activity. An earlier application
writer may encounter the new duplicate guard; verify rollback compatibility
before deploying that earlier release. Never disable tenant checks or drop
identity guards to make a write succeed.

These changes do not consolidate distinct login accounts, merge caregiver visit/
payroll records, move private personnel records or infer identity from names alone.
Actual Production duplicates and any conflicting private data remain operator
review until the managed migration has run successfully in that environment.
