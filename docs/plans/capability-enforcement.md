# Care Operations capability enforcement

Approved scope: Service Contracts, Schedule, Non-Skilled Tasks and Skilled Tasks belong to Care Operations. Care Operations requires Client Management. Implemented on `feature/capability-enforcement`, based on merged main `10c2aa6`; the November 29 follow-up moves contracts out of Overview.

## Behavior

| Agency plan | Client record | Four care tabs / direct care and contract actions |
| --- | --- | --- |
| Client Management only | Available | Locked / denied |
| Client Management + Care Operations | Available | Available, subject to existing role, membership and tenant checks |
| Care Operations without Client Management | Unavailable | Denied; existing plan requires operator review |
| Neither | Unavailable | Denied |

Plan editing selects Client Management when Care Operations is enabled and prevents removing the prerequisite until Care Operations is removed. Removing Care Operations retains Client Management. Existing invalid plans are highlighted without changing them on read or on opening the editor. Shared Zod validation rejects invalid creates/updates, and assignment rejects an invalid existing plan.

Runtime capability resolution and transactional assertions both check the active prerequisite. No missing capability is automatically granted. Schedule keeps its existing server enforcement. Non-skilled/skilled server actions now independently verify the active actor, supported role, exact active agency membership, target client/task agency, plan dependency and existing RLS. Batch day rows must belong to the same submitted client. Successful actions and scoped denials append identifier-only audit evidence; failed data writes or audit appends roll back together. Unexpected failures return fixed public errors without raw queries, notes or provider errors.

The client Overview retains profile and contact attributes; its contracted-hours card and separate Set Limit/Set Hours Limit buttons are removed. Contract management now lives in Service Contracts. Medical, representative, document, competency, incident and note workflows, unsaved-task confirmations and the upgrade prompt remain. No authentication/session policy, branch assignment, storage behavior, database schema, grants or RLS policies change.

## Service Contracts follow-up - November 29

- The new locked tab precedes Schedule and uses the existing DataTable with Add Contract in its toolbar, search, service/phase filters, whitelisted column sorting, clickable rows, existing status/delete actions and 25-row server pagination. It lists billing-contract history, matching the former manager. Existing legacy weekly-only records remain stored and available to Schedule; they are not exposed as billing contracts or given new status/edit workflows. The summary contains at most the latest saved limit for each service type; it does not substitute the latest limit for an older schedule week.
- Overview and unrelated tabs make no contract-history or contracted-hours queries. The Contracts shell defers its table request; notes are omitted from page payloads and loaded only when a row editor opens. Billing reference options load only for creation, bounded at 250 (current catalog is small). No polling, browser persistence, global record cache or provider integration is added. A mounted table retains only its current page/summary and last request for deduplication; stale responses do not replace a newer request.
- The list ranks complete authorized timelines before search/filter/pagination, so another page's winning contract still determines Current/Future/Ended correctly. It returns at most 25 records and two summary rows, plus a filtered count. Existing status reconciliation and identifier-only audit append run in the actor transaction, as with the former modal read; this is not a new background job. Every request rechecks active manager/membership, tenant and both capabilities. Old contract/weekly-hours action entry points now check Care Operations too.
- One shared editor serves the tab and Schedule's Manage Contracts entry points. Creation retains contract type, service type, billing code, billing unit, rate, optional weekly hours, dates, notes and mileage. Existing edits retain name, rate, end date, notes and mileage; effective date/service/unit/weekly hours remain immutable. Use a new dated contract for changed limits, preserving historical scheduling. React Hook Form and a shared Zod schema provide inline field errors; server/action errors use Sonner. The existing shared Modal is reused; its broader focus-containment/return limitations are not a new modal redesign.
- Schedule still receives its existing contract/legacy-hours sources, and visit selection, selected-week limits, billing and task math are unchanged. Managing contracts in a modal refreshes those sources without navigating away or clearing a visit draft. Parent close controls pause while its nested editor or operation is active. Full historical schedule payload size and the existing minimal-client dropdown remain separate scale limits.
- No SQL migration is required for this follow-up. Existing contract access policies/index from the earlier migration remain prerequisites. Operator Dev/UAT acceptance should cover client-only locks/direct requests, eligible tab CRUD/history, a schedule week before/after a contract change, the visit editor's contract-management return path, and narrow/keyboard table navigation. No live data or deployment is performed by the agent. Rollback is the local code commit; it restores the former Overview placement and contract entitlement gap without undoing any separately made contract changes.
- Existing unused-adapter gap discovered during synthetic legacy-fixture setup: `createWeeklyHours` spreads `total_hours` into the strict service-contract create schema, which rejects that extra key. This batch does not restore or use the standalone limit-creation UI. The new flow saves `weekly_hours_limit` directly on a billing contract, and existing legacy-row reads remain supported. Any future standalone-limit workflow needs its own reviewed adapter correction.

## Operator rollout

1. In each intended database, run [001-inventory.sql](../../scripts/manual/capability-enforcement/001-inventory.sql) yourself. It is a read-only transaction returning only `plans_requiring_review` and `agencies_affected`, with a 30-second timeout. It writes no grants or plan assignments. No schema migration is required.
2. If either count is nonzero, review Feature Plans and assigned agencies before rollout. Explicitly add Client Management where commercially authorized, or remove Care Operations/reassign the agency to the intended valid plan. Use the existing audited admin workflow; do not bulk-grant a paid capability. If the prerequisite catalog entry is inactive, investigate that configuration separately. Rerun inventory after review.
3. Deploy to Dev/UAT through the normal operator-controlled process. Reload the application so the new lock presentation is loaded. Test with synthetic agencies for client-only, both, neither and a deliberately invalid plan. Confirm Overview remains editable, four locks open the upgrade prompt, direct care-tab URLs return to Overview, unauthorized care/contract reads and writes fail, and eligible contract/task/schedule workflows still work.
4. Complete the Linux/CI build and hosted acceptance before the operator's production rollout. Shipping with invalid plans remaining deliberately denies their Care Operations access; an old browser can still display an old unlocked tab, but the new server rejects its request.

The agent performs no database/cloud action, push, remote merge or deployment. Rollback reverts the code commit. There is no SQL/schema rollback; explicit operator plan edits remain separate audited data changes. Reverting code also restores the prior entitlement gaps and is not a security remediation.

## Implementation and performance boundaries

- Shared dependency definitions: `src/lib/constants/feature-keys.ts`; shared form schema: `src/lib/schemas/feature-plans.ts`.
- Admin plan UI/actions: `PlanManagementContent.tsx`, `app/actions/feature-plans.ts`. Existing form props, audit transaction and cache invalidation remain.
- Runtime enforcement: `lib/feature-access.ts`, `lib/repositories/client-care-plan-access.ts`, relevant `app/actions/query-bridge.ts` wrappers. The prerequisite is checked in the existing bounded agency capability query, not through a per-capability network request.
- Client navigation: extracted presentation-only `ClientDetailTabs.tsx`, existing `ClientDetailContent.tsx`, client page and detail bundle. Unopened/denied care tabs do not fetch care tasks or catalogs. Every direct action reauthorizes; no browser flag grants access.
- Capability lists have six entries. Actor, membership, agency, client and row checks use existing ID/composite-key predicates; no new indexes or N+1 list checks are introduced. Care-plan actions add fixed actor/membership/target/capability checks and one audit append within the actor transaction. They do not retry mutations.
- Existing per-client task/day reads, catalog lists and the unbounded minimal client-navigation dropdown are unchanged. They are not claimed to be paginated or validated at 10x volume. The existing skilled batch update loop is also unchanged. These are separate performance work, not prerequisites for the capability rule. No live load/latency benchmark was run.

## Validation

Focused synthetic coverage exercises shared schemas, actual plan UI/actions, all care-plan action wiring, direct page and bundle rejection, PostgreSQL/RLS isolation, active prerequisites/memberships, mixed-client payload rejection, and data/audit rollback. Isolated Chromium exercises actual plan editor and navigation with synthetic action adapters and all live requests intercepted: keyboard dependency handling, invalid-plan repair, three lock actions, eligible navigation and narrow viewport. Synthetic desktop/narrow screenshots were inspected outside Git.

The existing plan modal's broader focus containment and field-error accessibility gaps are retained and require a separate approved dialog/form pass. This change adds native keyboard-operable section buttons, explicit locked names and current-page semantics without changing the shared modal API. Hosted accounts, assistive-technology audit and live scale behavior require operator acceptance.

Final check counts and build results are recorded in [the compliance log](../hipaa/compliance-log.md).
