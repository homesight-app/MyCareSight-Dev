# Care Operations database foundation

Branch: `hardening/care-operations-foundation`.

This batch strengthens the existing model before extending Care Operations. It
does not consolidate identity tables, retire legacy document/task representations,
change scheduling time-zone semantics, or redesign screens.

## Review and scope

**Technical Architect:** Reuse the existing repository, actor-context and managed
migration boundaries. Enforce tenant/parent relationships and evidence retention
in PostgreSQL. Preserve financial snapshots and existing application checks.
Migration validation must see all historical rows even under forced RLS; owner-only
validation policies exist and are removed inside the migration transaction.

**Business Analyst:** Preserve names-only clients, optional contact information,
multiple concurrent contracts, per-contract caps plus the overall client cap,
overnight/draft visits, and audited corrections/voids. Stop on inconsistent data
instead of assigning ownership, deduplicating, or deleting history automatically.

**UX Designer:** Keep existing screens, forms, lazy tabs and actions. Referenced
addresses receive an actionable delete error through the existing address editor.
Representative updates/deletes require a confirmed affected row, so RLS-denied or
missing rows no longer report a successful save. No new screen, duplicated editor
or initial page request is introduced.

## Managed migrations

| ID | Purpose | Compatibility considerations |
|---|---|---|
| 059a (UAT only) | Guarded one-time repair of unused orphan visit tasks before 060 | Reviewed ceiling: 15 tasks / five absent visits; reject completion, notes, related evidence, agency mismatch or partial foundation state. Audit and runner transaction required. Development and Production are excluded. See [UAT repair rehearsal](../operations/uat-orphan-task-repair.md). |
| 060 | Validated parent/tenant FKs for addresses, representatives, contracts, series, visits, tasks, corrections, and time/approval/financial relationships | Composite keys bind the agency, client and visit; correction caregiver IDs stay in that agency. Reuse the existing caregiver agency/profile FKs. Optional links stay nullable. Historical caregiver and rate snapshots are not forced to match later master-record changes. Incomplete visit tasks retain their existing cascade-on-visit-delete behavior. |
| 061 | Evidence retention and visit-note linkage | Existing destructive DELETE actions on time/approval/financial FKs become RESTRICT. Evidence-row DELETE and TRUNCATE guards retain history; UPDATE-based correction/void flows remain available. A generated `internal_notes.care_visit_id` enforces a real FK for visit subjects without changing other subjects. Executed/historical visits and completed tasks cannot be hard deleted. |
| 062 | Forced RLS on addresses, representatives, care-plan tasks, caregiver members and audit history | Fresh profile and active-membership helpers preserve manager/platform access. Caregivers read their own member and assigned-client children, and retain home-address editing/canonical contact synchronization. Dedicated worker SELECT/INSERT audit paths remain. Audit reads are scoped to authorized platform/agency actors or the actor's own non-agency events. Server capability checks remain mandatory. |
| 063 | Primary-address uniqueness, domain checks and targeted indexes | At most one primary address; no requirement to invent an address for a names-only client. Check existing contract date/rate/hour/unit/service/status rules and task weekdays/schedule types. Do not restore one-active-contract restrictions. Match representative, audit, availability and care-plan lookups and new FK retention lookups. Reuse existing calendar indexes. |

Every migration has a verifier and manifest checksum. Existing 038–059 files and
receipts are unchanged. Apply these only after reviewing preflight results. A
constraint-validation error aborts; it does not repair the offending records.

The second review strengthened the verifiers to check actual policy commands,
roles and expressions, trigger/helper bodies and fixed search paths, note-key
columns/generated expression, domain expressions, and complete index signatures.
Definition fingerprints ignore whitespace only and assume the migration's fixed
search path. Rehearse verifier compatibility during PostgreSQL major upgrades.
The 062 isolation guard now also rejects runtime replication privileges; no role
attribute is changed automatically. The manual test SQL must be regenerated after
these changes. The operator's already-clean data preflight remains applicable.

Second-review verification passed 85 focused cases in four suites, including
deliberately weakened definitions and regenerated manual-bundle execution. The
prior full regression/build evidence below was not repeated for this follow-up.

## Evidence and target boundaries

Read-only catalog checks on December 10, 2026 verified the isolated test branch
`br-dark-paper-akqyvnuq`, database `neondb`: 97 public tables, copied ledger baseline
and receipts through 059. The runtime and migrator configuration point to the same
test endpoint, using their separate application/migrator roles. No credentials or
application records were exported. Original Development, UAT, staging and
Production were not queried or modified by this implementation.

Read-only inspection does not establish that historical data is consistent. The
aggregate preflight and actual migrations still need operator execution on the
test branch. The copied ledger is retained as historical evidence, not rewritten
to describe the test branch.

## Manual test branch procedure

1. Keep the local application pointed at the isolated branch. Do not change
   GitHub/Azure environment secrets. Stop any local worker still configured to use
   another database; this batch does not modify `JOBS_DATABASE_URL`.
2. Generate guarded SQL **offline**, from the canonical migration files:

   ```powershell
   Set-Location 'C:\Dev\MyCareSight-Dev'
   node scripts/database-migrations/create-care-foundation-test-bundle.mjs --branch-id br-dark-paper-akqyvnuq
   if ($LASTEXITCODE -ne 0) { throw 'Test SQL preparation failed.' }
   ```

   This does not load `.env.local`, connect to Neon, apply SQL, or insert receipts.
   The generator refuses the four known shared-environment branch IDs. Its output
   is ignored under `node_modules/.cache/` and bound to the supplied branch ID.
3. In Neon SQL Editor select the **test branch**, `neondb`, and the authorized
   operator role (normally `neondb_owner`). Open and execute the entire generated
   `node_modules/.cache/care-foundation-preflight.sql`. Its READ ONLY transaction
   requires verified read-all visibility; it refuses to return misleading partial
   counts under runtime RLS. It returns check names/counts only and now raises an
   error with aggregate check names/counts if any failure is nonzero. Successful
   query execution alone was not evidence that the older count-only preflight
   passed. Every `failures` value must be zero.
4. When preflight is clean, execute the entire generated
   `node_modules/.cache/care-foundation-test.sql` in that test SQL Editor. It checks
   the actual branch/database, assumes the isolated schema owner, runs 060–063 and
   all four verifiers in one transaction, and commits only if every assertion
   passes. The final statement now reruns all four verifiers against committed
   state: require `verified=true`, `failed_migrations=[]` and the message
   `060-063 verified on the isolated test branch; no ledger receipts created`.
   The older unconditional message alone was not live verifier evidence. A false
   result or any SQL error is not acceptance; missing required schema objects can
   make the final verifier query fail explicitly. After an error, issue
   `ROLLBACK;` before another command if the editor retained a failed transaction.
5. Restart the local application and exercise the acceptance checklist below.
   Do not run the normal migration `apply` against this manually migrated clone:
   its test changes intentionally have no receipts, so the runner would try to
   apply them again. Recreate the disposable clone to repeat a clean rehearsal.

No manual ledger stamping or database-branch merge is involved.

## Acceptance and remaining gates

### Front-end rehearsal on the isolated Neon branch

Latest operator checkpoint, December 14: fresh branch `br-lively-unit-akteec0u`
returned `verified=true`, `failed_migrations=[]` and the expected committed test
result. Schema rehearsal is accepted on that clone; actual front-end acceptance
and regular Development application/ledger receipts remain pending.

Use this checklist after the guarded test SQL has completed successfully. A clean
preflight alone does not apply 060-063. Keep both database URLs pointed at the
isolated test branch, restart the local app so the new settings take effect, and
use only synthetic accounts, records and files. Do not enable a worker until its
separate database target has also been verified. No shared-environment setting
needs to change for this rehearsal.

For this front-end test, set `.env.local` `DATABASE_URL` to the new clone using
`mycaresight_app`, retaining its restricted runtime role; do not use the SQL Editor
owner role for application testing. Point `DATABASE_MIGRATION_URL` at the same
clone using its separate `mycaresight_migrator` role, but do not run normal apply
on a manually migrated clone. Keep the ordinary Development settings privately
available for switching back after acceptance. Restart Next.js after changing
settings and use a fresh private browser session. Keep the worker stopped unless
its separate `JOBS_DATABASE_URL` is also verified against the new test clone with
the job role. Do not change Azure/GitHub/Production settings for this rehearsal.

```powershell
Set-Location 'C:\Dev\MyCareSight-Dev'
npm.cmd run dev
```

Open the localhost address printed by Next.js. Use separate private browser
sessions for platform admin, agency manager and caregiver accounts to avoid
mixing roles. Use synthetic test accounts with the required feature capabilities;
do not grant capabilities or weaken restrictions just to make a test pass.

| Area | Exercise through the existing screens | Pass condition |
|---|---|---|
| Admin reports | Leads Summary: month, week, custom range longer than seven days, empty range; also pipeline and revenue paging | Known synthetic totals match; full custom interval is represented; errors stay local and Retry recovers after the underlying failure is resolved. |
| Agency leads and reports | Create a lead with a branch; edit its configured stage; reopen; convert a Signed lead; open Lead Pipeline with reporting access | Values persist after full reload; conversion opens an In-Progress client with the same branch; agency report stages/counts match its synthetic records. |
| Client overview | Create a names-only client; edit optional phone/email and dates; change status with the required reason | Saved values survive reload; canceled edits do not persist; missing required reasons block status changes. |
| Addresses | Add two addresses, change which is primary, edit an address, then reopen the client | Exactly one primary address remains; profile header uses the current primary address; existing visit links are preserved. An address referenced by a visit cannot be deleted and gives actionable feedback. |
| Representatives | Add, edit and remove a disposable synthetic representative, reloading after each operation | Confirmed changes persist; a missing/unauthorized row cannot be reported as a successful save. |
| Contracts | Create two overlapping active contracts of the same service type; edit each; use each in an eligible visit | Both remain active; each retains its own hours/rates and visit association; existing overall client cap still applies. |
| Scheduling and tasks | Create a one-off visit and a recurring series; edit an unexecuted visit; assign caregiver/tasks; navigate the calendar range | Records and selected client/address/contract/caregiver remain consistent after reload; no duplicate occurrences; only authorized records are available. Worker-driven recurring refill is a separate acceptance step. |
| Caregiver execution | As the assigned synthetic caregiver, open the visit, complete its applicable tasks and clock in/out through the normal workflow | Assigned data loads; completion/time persist; unassigned/other-agency client data is unavailable. Existing visit prerequisites remain in effect. |
| Time and billing | Review the completed visit, approve/reject where supported, exercise an authorized correction/void, then reload | Time, approval and financial history remain; later contract edits do not silently rewrite approved snapshots. |
| Documents | Upload synthetic files through Documents, an incident and a contract; download through each existing entry point | Files appear with the correct source/related record; downloads work only for authorized users. Azure access is separately required; a database rehearsal does not provision it. |
| Retention and isolation | On disposable synthetic records only, attempt available deletion actions for an executed/evidence-bearing visit and reopen it; repeat permitted reads with a second agency/unassigned caregiver | Protected history remains, with deletion disabled or safely rejected; other-tenant records are not exposed. Unexecuted unused draft cleanup remains available. |

For every successful write, navigate away and reload the record before marking it
passed. An optimistic UI update or HTTP 200 alone is not proof of persistence.
Use F12 Network and the local server terminal when a step fails. Record only the
test step, role, HTTP status, safe message and allowlisted diagnostic stage/code;
do not collect cookies, tokens, connection strings or real record details.

The isolated Playwright configurations exercise actual React components with
synthetic action responses. They test rendering, loading/errors, keyboard use,
sorting/filtering/paging and workflow handoffs; they do not authenticate against
Neon or prove the new RLS/FKs work with the complete live schema. Avoid the generic
`npm run test:e2e` command for this rehearsal: its default configuration loads
separate environment settings and has not been target-verified for this test
branch. Actual SQL-backed front-end results, concurrency, worker and hosted
performance checks must be recorded separately before promotion.

The subsequent front-end verification on December 10 passed 62 scenarios across
the high-priority, intake, client-profile, capability/contract, document and branch
suites after updating stale test harnesses. TypeScript, full lint (11 existing
warnings) and whitespace checks passed. No runtime code changed in that pass;
the full Jest suite and production build were not repeated. These browser results
supplement the prior foundation SQL tests but do not complete this Neon rehearsal.

- Check existing agency leads, conversion, client list/detail, address creation,
  edits/primary changes, representatives, care plans and caregiver directories.
- Check overlapping active contracts, weekly-hour caps, contract editing and
  contract/document uploads/downloads using synthetic files.
- Check manager scheduling, recurring worker refill, caregiver assigned visits,
  home address/profile contact editing, verified email changes, clock-in/out,
  approvals, rejection/void, corrections and retained financial snapshots.
- Use separate accounts for platform admin/expert, agency owner/coordinator,
  assigned/unassigned caregivers, inactive and invited/pending memberships.
  Cross-agency IDs must fail without returning another agency's record.
- Do not perform destructive acceptance on shared data. Use disposable synthetic
  records to verify protected deletion and unchanged draft-visit cleanup.
- Rehearse separate-connection races: primary-address changes, parent deletion
  versus evidence/note insertion, recurrence deduplication and approval/void.
- Inspect actual-role query plans/timing at expected and approximately 10x scale.
  Synthetic embedded-PostgreSQL plans establish index usability, not hosted
  capacity, latency, real-network behavior or concurrency evidence.

The automated baseline fixtures use live-verified column types and existing
parent RLS/function definitions. They omit unrelated auth/branch dependencies,
business defaults and nullability to isolate the constraints under test. They
are not a substitute for the complete schema/app rehearsal on Neon.

Automated results: full CI 199 suites / 1,585 tests passed; final focused checks
after the last SQL refinements passed 71 cases in four suites. TypeScript, full
lint (11 existing warnings), manifest/checksums and whitespace checks passed.
The isolated production build with synthetic settings passed, generated 78 pages
and was removed afterward. The full suite was not repeated after the final
SQL-only refinements; those are covered by the final focused run. Browser,
visual/accessibility, real multi-connection and SQL-backed hosted acceptance
were not run. No component layout or interaction behavior changed.

No runtime list-query bounds or page payload sizes change in this batch. Existing
paginated/windowed readers retain their limits; legacy unbounded availability
reads still need a separate window/pagination change when that workflow is expanded.
The new indexes are additive, increase write/storage cost, and need hosted plan
review. RLS adds database authorization work per statement/row; do not infer a
latency improvement from successful index creation alone.

## Promotion and rollback

**UAT on hold, December 14:** the operator's read-only preflight reported
`foundation_visit_task_visit=15`. Classify missing parents versus agency mismatches
and associated evidence before proposing any repair; UAT records are not assumed
disposable because Development data was. The prepared diagnostic is
`node_modules/.cache/care-foundation-uat-task-diagnostic.sql`, bound to UAT/neondb
and returning counts only under an authorized read-all SQL Editor operator.
It was checked against synthetic PostgreSQL for both relationship failures,
associated evidence and wrong-target rejection; the agent has not queried UAT.
Do not run the Development-only repair against UAT or weaken 060 to bypass this
gate. A verified UAT recovery point and separately reviewed remedy are required
before target preflight and promotion can proceed.

Follow-up operator counts classify all 15 as missing-parent tasks across five
missing visits, with no completion/task notes or associated evidence detected.
There are no 060-063 receipts, but the visit-task FK exists unvalidated. UAT is
partially migrated; normal 060 cannot simply recreate that constraint after data
cleanup. The next read-only step is
`node_modules/.cache/care-foundation-uat-schema-inventory.sql`, which returns only
catalog/ledger metadata and definition fingerprints. Verify a retained full-data
UAT recovery branch before proposing data repair or exact-object reconciliation.
Do not reuse the Development cleanup, manually stamp receipts, or drop unknown
constraints/policies to bypass the runner. The agent has not connected to UAT.

**Regular Development completed, December 14:** the normal runner applied
060-063 at release `111ce51b3db0d61190f97858df9c2d4079d1bbbe`. Independent read-only
receipt verification matched all four IDs, environment, actual branch and release
SHA. Final status: 26 ledger rows, no pending migrations, no checksum mismatches,
legacy baseline present. Do not repeat the task cleanup or stamp receipts.
The local runtime and dedicated migrator identities both matched regular
Development. UAT has not been migrated/deployed by the agent; its aggregate
preflight/recovery point and authenticated GitHub workflow access remain required.
The prepared ignored UAT SQL is `node_modules/.cache/care-foundation-uat-preflight.sql`;
it is bound to `br-nameless-thunder-akauizrh` and is READ ONLY.

December 14 release checkpoint: the operator accepted fresh-clone application
testing except an agency Edit Person ownership error explicitly deferred to a
separate branch. No user-editor runtime changes are included in this release.
The full release check passed 203 suites / 1,648 tests, TypeScript, lint (11
existing warnings), manifest/checksums, whitespace and an isolated production
build generating 78 pages. Both local connection roles independently identified
regular Development; normal status showed only 060-063 pending with 22 ledger
rows and no drift. A committed-SHA normal apply is the next Development action.
UAT still requires its own aggregate preflight/recovery check and authenticated
GitHub workflow access; preparing local SQL does not establish those gates passed.

### Development validation failure at foundation_visit_task_visit

#### Executable next steps for the confirmed Development orphans

Operator checkpoint, December 14: supplied recovery branch ID
`br-flat-art-ak46vi0l` and apply result `repair_committed=true`, `audit_events=4`,
`remaining_failed_checks=0`, `foundation_ledger_rows=0`. The cleanup is reported
committed; do not repeat it. A separate preview result was not supplied. This is
operator evidence rather than an independent live check by the agent. Continue
at step 5 below: a fresh full-data test clone and complete migration rehearsal.

1. Stop the local app and local workers so Development is quiet during this
   operator repair. In Neon create a **new full-data recovery branch from regular
   `development`**, using Current data, named
   `development-before-task-cleanup-2026-12-14`. Confirm the parent is regular
   Development (`br-orange-king-ak6x0qwa`), not the partial test branch. Retain this
   recovery branch through acceptance; turn off automatic deletion. Copy its new
   branch ID. Do not change application URLs to the recovery branch.
2. Prepare the guarded SQL offline. The backup ID is an operator assertion;
   neither this tool nor SQL against Development can verify another branch's
   existence, parent or contents. Confirm them in Neon before applying.

   ```powershell
   Set-Location 'C:\Dev\MyCareSight-Dev'
   $recoveryBranchId = Read-Host 'Paste the new Development recovery branch ID'
   node scripts/database-migrations/prepare-development-task-repair.mjs --backup-branch-id $recoveryBranchId
   if ($LASTEXITCODE -ne 0) { throw 'Cleanup SQL preparation failed.' }
   ```

3. In Neon SQL Editor select **regular Development**, database `neondb`, using
   the existing authorized operator role (normally `neondb_owner`). Execute all
   of `node_modules/.cache/development-orphan-tasks-preview.sql`. Expect
   `preview_deleted_tasks=4`, `preview_audit_events=4`, and ROLLBACK. This exercises
   the real delete/audit transaction but retains all rows and rolls back audit
   inserts. Stop on any error; do not skip a guard or continue selected statements.
4. With the recovery branch verified and a clean preview, execute all of
   `node_modules/.cache/development-orphan-tasks-apply.sql` against that same regular
   Development target. It requires exactly the reviewed four orphans/two missing
   visits and no other preflight anomalies; locks parent/task/evidence writers;
   rejects completion, task notes, visit/task-subject notes and related time,
   approvals, financials or corrections; then removes those tasks and inserts one
   non-content audit event per task atomically. Audit failure rolls back removal.
   Expect `repair_committed=true`, `audit_events=4`, `remaining_failed_checks=0`,
   `foundation_ledger_rows=0`. A lock timeout is a stop, not permission to increase
   timeouts or remove locks. If an error leaves an open transaction, issue
   `ROLLBACK;` before another command.
5. Preserve the existing partial test branch for diagnosis. Create a **fresh**
   full-data test clone from repaired Development, generate the manual test files
   with that new branch ID, and run the entire preflight and migration bundle.
   Require the final `verified=true` and `failed_migrations=[]`, then do the local
   front-end rehearsal against that new test target. Do not apply the full bundle
   over the partial 060 state in the old clone.
6. After acceptance, switch both application and migrator URLs back to regular
   Development, commit the reviewed feature revision, and rerun the same
   target-verified migration runner used earlier with that revision's SHA. It
   should apply 060-063 and record them normally. This one-off **data repair** is
   not a schema migration and deliberately creates no adoption/ledger receipts;
   it is not automatically applied to UAT/staging/Production. Those targets need
   their own preflight. Never run this Development-bound cleanup against them.

The repair SQL contains no persistent archive table, application permission/RLS
changes or migration edits. Recovery relies on the retained Neon recovery branch,
not audit data: audit details contain only operation/resource IDs, SQL session and
execution roles, repair ID, backup branch ID and a fixed reason code. The database
operator is recorded explicitly; no application user ID is impersonated. Recovery
after commit requires reviewing the backup records and current parent/FK state;
do not restore the whole Development database automatically over later writes.

Subsequent operator results on December 14 establish four missing-parent tasks
on regular Development, spanning two missing visits, with no completion timestamps,
task notes or related time/approval/financial/correction/visit-note records found
by the aggregate diagnostic. Its 060-063 ledger count is zero and the FK is absent,
consistent with full runner rollback. The isolated test branch independently has
262 tasks, four missing-parent tasks and a present but unvalidated FK. Counts do
not establish that the individual task IDs are identical, or exactly which manual
statements ran. This test branch is not a successful fully validated rehearsal;
partial statement execution or later DDL remains possible. Do not attribute the
failure solely to changes occurring after the branch copy.

The generated manual wrapper had reporting weaknesses: preflight returned counts
without asserting zero, and the post-COMMIT result was a constant success label.
It now raises on nonzero preflight counts and computes its final result from all
four live verifiers plus target identity. An editor that continues statements
after an aborted apply can no longer get a success label from that final query.
Preserved the prior generated SQL under the ignored local cache before generating
the updated versions. No immutable migration/checksum, live schema, task or ledger
receipt was changed. All 64 migration tests passed, including successful final
evidence, unvalidated-FK rejection, rolled-back/missing-schema rejection and clean/
failed aggregate preflight. The partial test branch must not receive a blind
rerun of 060; preserve it for diagnosis and use a fresh clone for a complete
rehearsal after the data repair has been reviewed.

If normal runner apply fails at this 060 constraint, keep the batch pending and
inspect regular Development independently of the disposable clone. The FK binds
`scheduled_visit_tasks(agency_id,scheduled_visit_id)` to
`scheduled_visits(agency_id,id)`. A missing visit or a different agency on the
existing parent reproduces PostgreSQL 23503 during validation. A successful
preflight on a different branch or an earlier snapshot is not proof of a clean
current Development target. If authorized aggregate checks find no violations,
investigate actual-role validation visibility/definition differences instead of
changing rows speculatively.

The runner wraps the pending migrations and their receipts in one transaction;
this failure should roll back 060-063 and temporary owner validation policies.
Verify the resulting ledger/schema state before retrying. Do not stamp receipts,
skip validation, remove the tenant key or delete/reassign historical tasks to
clear the error. Any data repair needs a reviewed explanation, preservation of
completed-task/time/financial evidence and the normal authorized audit boundary.
Before another shared-target application, run its authorized aggregate preflight
against that actual target, not the test-only branch-bound wrapper. Stop on
anomalies and review them first.

On December 12, two synthetic regression cases reproduced the exact constraint
error with existing forced-RLS parent policies. Both confirm that preflight sees
the violation, failed 060 leaves the task intact, and foundation constraints and
temporary validation policies roll back. All 60 cases in the migration suite
passed. No live Development connection or repair was performed; its actual
aggregate counts and any remediation remain pending.

After test acceptance, switch local runtime/migrator URLs back to ordinary
Development and verify its actual branch identity. Commit the reviewed feature
revision. Use the existing runner with `MIGRATION_ENVIRONMENT=development`, the
ordinary Development expected host/database/branch ID, and that full committed
release SHA. The runner applies 060–063 and records new receipts normally.
Never copy the test ledger, reset shared branches, or stamp manual successes.

Promote the same immutable migration files through the existing UAT, staging and
Production workflows. Review a recovery point and target preflight before each
shared-environment application. Migration runs precede code deployment, so test
compatibility with the currently running application as well as this branch.

These transactional migrations use a five-second lock-acquisition timeout and
120-second statement timeout. Index building, constraint validation and the
generated note column can scan/rewrite tables and block writers while the runner
transaction is open. Review table size and use an appropriate deployment window;
do not simply increase timeouts if the lock gate fails.

Before commit a migration failure rolls its transaction back. After successful
application, code rollback does not remove constraints or RLS. Prefer an explicitly
reviewed forward migration to correct a compatibility issue; do not weaken access
or retention controls automatically. Restore a database recovery point only under
the recovery procedure, accounting for writes since that point. The disposable
test branch can be discarded and recreated without changing shared environments.

Deferred scope remains identity consolidation, legacy document/task normalization,
global configuration-code uniqueness, scheduling time-zone/DST review, redundant
index removal, actual-role load/concurrency tests and hosted environment parity.
Recommendation: **PROCEED SELECTIVELY** to isolated test acceptance; expanding
Care Operations and shared-environment promotion remain gated by that evidence.
