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
   counts under runtime RLS. It returns check names/counts only. Every `failures`
   value must be zero. If not, stop and share only check names and counts.
4. When preflight is clean, execute the entire generated
   `node_modules/.cache/care-foundation-test.sql` in that test SQL Editor. It checks
   the actual branch/database, assumes the isolated schema owner, runs 060–063 and
   all four verifiers in one transaction, and commits only if every assertion
   passes. Expected final result: `060-063 verified on the isolated test branch;
   no ledger receipts created`. After an error, issue `ROLLBACK;` before another
   command if the editor has retained the failed transaction.
5. Restart the local application and exercise the acceptance checklist below.
   Do not run the normal migration `apply` against this manually migrated clone:
   its test changes intentionally have no receipts, so the runner would try to
   apply them again. Recreate the disposable clone to repeat a clean rehearsal.

No manual ledger stamping or database-branch merge is involved.

## Acceptance and remaining gates

### Front-end rehearsal on the isolated Neon branch

Use this checklist after the guarded test SQL has completed successfully. A clean
preflight alone does not apply 060-063. Keep both database URLs pointed at the
isolated test branch, restart the local app so the new settings take effect, and
use only synthetic accounts, records and files. Do not enable a worker until its
separate database target has also been verified. No shared-environment setting
needs to change for this rehearsal.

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
