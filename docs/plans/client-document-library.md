# Consolidated client documents and service-contract attachments

Branch: `feature/client-document-library`. Implemented locally on 2026-12-07; no hosted migration or deployment performed by the agent.

## Approved direction and review

The client Documents tab presents one shared table for direct client uploads, converted-lead files, incident reports and service-contract attachments. Source records retain their existing workflows. Contract attachments appear alongside the existing contract metadata, using its existing editor and Save action.

**Technical Architect**

- Reuse DataTable, Modal, PrimaryButton, the storage adapter and fresh manager authorization. Download by authorized document ID; never trust browser-supplied object ownership.
- Normalize metadata in `client_document_files`; retain existing private Azure objects and containers. A common library does not require a physical container migration.
- Managed migration 057 backfills source metadata, synchronizes legacy entry points through private triggers, adds indexes and enforces registry and incident RLS. Audit changes in the same transaction.

**Business Analyst**

- Users can search, filter by source/type, sort, page, inspect metadata, download, and follow the related record without hunting through separate tabs.
- New contract files wait until Save creates the contract. Partial uploads keep the saved contract ID and remove confirmed files from the retry queue; errors explicitly explain the partial save.
- Removing an incident or contract source retains its attachments in the library. Explicit attachment removal is available for direct client and contract files and retains private bytes for recovery.

**UX Designer**

- Keep Upload Documents, search, filters and Refresh in the shared table toolbar; use sortable headers, clickable document details and existing pagination.
- Reuse the existing contract form and modal instead of introducing another contract workflow. Queued filenames and errors remain visible beside the attachment table.
- Keep loading/errors local to the opened surface. Do not expose a false empty collection while required data is unavailable, or issue document requests for unopened tabs or unsaved contracts.

## Source and storage behavior

| Source | Metadata association | Object container | Library availability |
|---|---|---|---|
| Direct client upload | Client | `patient-documents` | Immediately after verified metadata commit |
| Lead upload | Lead, plus converted client when present | Existing `lead-documents` | After conversion, including files already uploaded |
| Incident report | Incident and client | Existing `patient-documents` | After verified incident attachment commit |
| Contract upload | Contract and client | `patient-documents` | After contract Save and verified attachment commit |

No blobs are copied or moved. Original paths are server-only. The table receives metadata and opaque document IDs, not storage paths or signed URLs. Unknown historical upload dates/sizes display as Unknown rather than invented values. Deleted source records show an unavailable source link while their library attachment remains accessible to authorized client managers.

Legacy patient JSON and lead/incident entry points remain synchronized. New client/contract uploads use normalized metadata rather than growing the patient's JSON document array. Legacy JSON changes only remove legacy-managed rows, preserving normalized uploads. Explicit Remove tombstones metadata and blocks application downloads; it does not delete the underlying private blob. Automated retention purge and a recovery UI are outside this batch.

## Access, integrity and diagnostics

- Every deferred list/commit/removal action verifies the current active manager membership, Client Management capability and client/agency scope. Contracts and incidents must belong to that client. The database adds forced RLS as defense in depth.
- Uploads reuse the existing type, signature and 10 MB server limits. A signed upload proof binds actor, agency, source, bucket and object path. Commit verifies the stored size and locks the path; cleanup refuses already registered objects, including tombstones. No automatic write retry is introduced.
- Downloads resolve the database document ID under the existing storage authorization boundary, check active access and audit before returning bytes. Legacy bucket/path entry points remain independently authorized. Authenticated denied downloads retain identifier-only ACCESS_DENIED evidence in the actor's scope without disclosing another agency. Audit details contain operations, IDs and source categories, never filenames, paths or document contents.
- Incident lookup no longer depends on unrelated client JSON being a valid array. The previous scalar-JSON failure was reproduced in synthetic tests. Safe stage/code diagnostics distinguish authorization, blob lookup and audit failures. The original UAT HTTP 500 is not confirmed resolved until hosted reproduction/retest; its response alone did not establish the cause.
- Existing malware-scanning/PHI acceptance gates still apply. This batch does not implement a scanning provider, expand PHI acceptance, or establish HIPAA compliance. No live document data was copied into fixtures or screenshots.

## Migration and rollout

Migration `057-client-document-library.sql` and its verifier are registered in the existing checksummed manifest. Use the normal migration runner against the verified Development target, then the existing environment deployment workflow. Do not run a separate SQL fragment or insert ledger rows manually.

The transaction validates the isolated owner, backfills existing source metadata and verifies source coverage before recording its receipt. It fails without committing on invalid legacy collections, ambiguous duplicate storage references or unmet authorization prerequisites. Temporary backfill read policies are removed within the same transaction. The permanent owner policy needed by private synchronization remains scoped to the verified actor's agency. Lock timeout is 5 seconds; statement timeout is 120 seconds. Rehearse against the correct target and investigate a failed transaction rather than bypassing its guard.

Acceptance after applying 057 and deploying:

1. Open client Overview and confirm it does not load document collections. Open Documents and verify source/type filters, search, sort, pagination and permission-denied behavior.
2. Upload/download a synthetic incident attachment, then confirm the same file appears in Documents with a working source link. Retest the previously failing hosted download without sharing cookies, headers or file contents.
3. Confirm existing converted-lead files appear, and a new lead conversion retains file availability without copying blobs.
4. Add/edit a contract with multiple files; verify metadata, attachment download and the common library. Test a failed upload and retry without duplicating the contract or confirmed attachments.
5. Remove a direct/contract attachment and verify both ID and legacy-path download entry points refuse it. Check audit evidence and cross-agency denial with synthetic records.

## Performance and validation

Contract download behavior correction: clicking the row icon performs one authorized, bounded attachment lookup. Exactly one file downloads immediately by its opaque ID without a modal; multiple files open the selector; no files show an informational message. The selector reuses that first page for the same client/contract/query opening rather than fetching twice. Refresh and subsequent query changes read afresh. Progress/duplicate-click guards, safe error feedback and stale-response cancellation preserve the existing boundary; no migration is needed.

UX correction: table download actions follow the existing incident-attachment pattern: a compact 16px download icon, no visible label/outlined surface, blue hover, accessible file/contract name and tooltip. Reuses PrimaryButton's ghost/iconOnly options and existing semantic tokens. Document metadata/details modals retain their existing footer actions; the contract table icon still opens its existing attachment selector for contracts with multiple files. No query or workflow changes are part of this correction.

December 8 download action follow-up: every document row exposes a labeled Download button using the existing authorized document-ID flow. Every service contract row exposes Download documents, which opens the shared library for that one contract without loading editor data. Its attachments are requested only after opening; multiple files and existing 25-row pagination remain supported. Buttons cannot also activate row navigation, duplicate clicks are disabled while a download runs, and failures remain local for retry. The contract popup coordinates its interaction lock with document details/removal dialogs before paint to preserve Escape behavior. No SQL, migration, storage account/container, authorization or audit changes are required. The local Azure credential failure still requires the operator's Azure sign-in/data-role setup and a real-file retest.

Only the opened Documents surface fetches the library; contract attachments load for the one opened saved contract. Each page returns at most 25 rows and at most 100 distinct type choices. Search is debounced 400 ms; search, filters, stable sorting and pagination execute on the server. Sort ties include the document ID, including explicit aggregate ordering. Counts and source joins are scoped to one client. No polling, browser persistence or cross-user cache was added. Unselected document collections are excluded from the client detail bundle.

Expected use is tens to hundreds of files per client; the design returns the same bounded payload at ten times that volume. Search/counts still inspect the selected client's matching metadata; very large per-client libraries or deep OFFSET pages may eventually need indexed text search and keyset pagination. No hosted load test, 10x concurrency benchmark, Azure permission acceptance or real concurrent multi-connection cleanup race test was run.

Focused Jest coverage exercises real PostgreSQL semantics through PGlite for migration/verifier, backfill, conversion, filtering, pagination, forced RLS, membership denial, proof/replay checks, retained files, atomic audit failure and removal. Browser coverage mounts the actual table, client incident capture and contract editor/list with synthetic adapters. It verifies uploads/downloads, source links, contract saves, paging, keyboard-driven table controls, and desktop/mobile screenshots. These checks do not replace hosted end-to-end acceptance of Azure credentials, RLS grants and object existence.

Commands: `npm run db:migrations:validate`; focused Jest suites under `src/_tests_/client-document-*` and storage/contract/bundle suites; `npx playwright test --config playwright.client-documents.config.ts`; `npm run typecheck`; `npm run lint`; isolated production build using synthetic localhost settings and no `.env` files. See the implementation handoff for executed results.

Local results: 180 tests passed in 23 focused Jest suites, followed by 41 passing tests in the three affected database/storage suites after the final denial-audit change (one additional test, 181 unique focused cases overall). All four browser scenarios passed; the shared-table scenario passed again after adding keyboard activation of sorting and document details. TypeScript and migration-manifest validation passed. Full lint has zero errors and 11 existing warnings. The isolated production build completed successfully; the final handoff records any later check results. The entire repository regression suite and hosted Azure end-to-end tests were not run because this batch uses focused coverage and synthetic local validation.

## Rollback

Before commit, the migration transaction rolls back on error. After uploads use the new registry, retain the table, synchronized metadata and download API: reverting to the old JSON-only Documents UI would hide registry-only client/contract uploads. Prefer a forward correction or a targeted UI rollback that preserves the new storage boundary. Do not drop registry rows, delete blobs or rewrite historical ledger receipts as a rollback. Keep source metadata and private blobs available for controlled recovery.

## Follow-up review

The second review reproduced a Strict Mode contract deep-link failure and corrected its request cleanup/deduplication. Client document writers now acquire parent locks before path/registry locks. Lead attachment writes/removals lock the lead shared with conversion, protecting the normalized client association. Failed-upload cleanup protects committed lead files as well as client/incident/contract files, including platform leads with no agency registry row. Migration 057 includes a partial lead file-URL lookup index; it remains the one pending managed migration for this feature.

Incident failure recovery deletes only an authorized report whose attachment is still empty, so a lost confirmation cannot erase a committed report. Unknown incident/contract outcomes block immediate resubmission until close/refresh. Result-aware cleanup recognizes an already registered attachment without reuploading it, permits retry after confirmed cleanup, and blocks duplicate contract submissions when cleanup is unavailable. The original best-effort cleanup function and existing editor workflows remain compatible. Source/attachment retention behavior is unchanged.

Focused regressions cover these recovery paths, lock ordering, saved/foreign incident protection, lead conversion locking and platform-file cleanup. Browser coverage now includes an uncertain incident commit and recovery through closing/refreshing the existing modal. A real multi-connection PostgreSQL race benchmark and hosted Azure acceptance are still required separately; synthetic tests verify the locking contract and database outcomes rather than claiming to reproduce a live network or concurrency incident.

Follow-up validation: all 196 cases in the 23 focused suites passed, and an additional audit-before-delete guard passed with the six-test cleanup suite (197 unique focused cases). All five browser scenarios passed. TypeScript, migration validation and `git diff --check` passed; full lint has zero errors and the same 11 pre-existing warnings. The production build uses synthetic local-only configuration; no hosted migration, deployment, real multi-connection benchmark or complete repository regression suite was run. Audit failure now stops cleanup before external deletion, matching the existing license-upload cleanup boundary.

The final isolated production build also passed after the review fixes, including compilation, type/lint checks and generation of all 78 static pages. Temporary build files were removed.
