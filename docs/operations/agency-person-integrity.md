# Agency person email integrity and credential changes

Changes are on `fix/agency-user-management-isolation`. All fixtures are synthetic.
The agent inspected only regular Development schema metadata. No live repair,
migration apply, Production connection, merge or deployment was performed.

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

## Rehearsal and release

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
