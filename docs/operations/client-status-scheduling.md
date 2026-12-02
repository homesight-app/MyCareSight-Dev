# Manual client statuses and service dates

Client status changes are manual. All four statuses remain selectable. Saving applies the selected status immediately for any recorded End Date (past, today or future). A future date is information only; it never schedules a later status change.

## User workflow

- Created Date remains the original read-only creation timestamp.
- Initial Assessment Date is optional and entered in the existing Overview editor.
- Service Start Date is optional/manual, with the first actual recorded visit as the fallback when blank.
- Choosing On Hold or Inactive prompts for a Service End Date and required reason. Future dates are accepted, with an explicit message that the selected status takes effect now. There is no Effective Time Zone field because no timed action is scheduled.
- Latest End Date is saved with the status, permanent reason note and metadata audits in the existing transaction. Previous stops remain in Notes; returning from On Hold/Inactive to Active clears the current End Date and preserves the first start/assessment dates. Stale date/status edits are rejected; identical retries are no-ops.
- Dates alone do not change status. The user must explicitly save a status change when appropriate. No visits, EVV, schedules or billing history are cancelled or rewritten.

## Deployment

Use the normal Development runner and configured UAT/staging/production workflows. Migrations 050/051 remain immutable history and still provide date fields and the actual-visit date helper. Migration 052 grants the single status-reason INSERT column. New migration 053 retires automatic status processing and new plan creation without deleting existing plans, reasons or audit history.

No new Azure Function App, worker credentials, Key Vault reference, worker deployment, heartbeat or scheduler flag is required. The app no longer reads schedules/worker health when saving status; client details no longer fetch planned status metadata. The client-status Functions timer and its dedicated deployment workflow are removed. Other background jobs are unchanged.

Migration 053 replaces the old processing routine with an inert rejection and revokes its execute access from jobs/app/PUBLIC. It also revokes app schedule INSERT grants and removes only the retired worker owner policies. It locks health then plan tables to drain older work in the same access order; an older processing body is blocked by forced RLS after those policies are removed. This prevents an older deployed worker or stale application from applying/creating planned changes after 053 commits, even if an old scheduler flag is still true. Existing plans retain their saved state for historical review but cannot execute. Their existing authenticated cancellation API remains for compatibility; it is not part of the new editor.

If an old client-status timer was enabled in Azure, disabling that unused timer is optional operational cleanup; database retirement is the enforcement boundary and must precede release of manual-only behavior. Do not change unrelated JOBS_ENABLED settings or deploy other background jobs for this feature. Refresh open browser tabs: old scheduling dialogs are rejected with a refresh/review message instead of silently applying an earlier future-date intent immediately.

## Verification and recovery

Test past/today/future End Dates, required reasons, same-status corrections, stale writes, reactivation, tenant/active membership restrictions and note/audit failure rollback. Confirm no plan/heartbeat query or background status request occurs. Migration verification checks retired routine ownership/privileges, revoked plan creation, retained forced RLS/history and the first-service helper.

The 051 audit compatibility correction preserves existing audit owner/RLS flags; disabled audit RLS remains a separate hardening review. Migration 052 fixes the original column-specific note grant, without marker UPDATE or table-wide note INSERT. Safe server diagnostics continue to expose fixed stages and allowlisted codes only; never share client details, reasons, dates, SQL parameters or credentials.

Keep the retired tables, reason notes, dates and migration ledger. On an application rollback, do not undo 053's revoke or restore automatic execution. Older scheduling code will fail safely; prefer a forward fix. Re-enabling automatic status behavior would require a separate approved change. Hosted acceptance and live grant/performance checks remain operator-run.
