# Lead report verification

The Admin Leads Summary repair binds native JSON through `sql.json`. Pre-stringifying its chart array causes PostgreSQL `22023` with the installed Postgres.js driver. This was reproduced against synthetic PostgreSQL; Production has not been inspected from this change.

After the normal reviewed deployment:

1. As a platform administrator, open Reports -> Leads Summary. Check the current month, previous month and weekly view against known authorized totals.
2. Select a custom interval longer than seven days. Its chart must cover the full interval in at most seven ranges. Clearing either date must show a local validation message; restoring both dates must reload the report.
3. Check an empty period: zero totals and the empty chart message are valid. An error must not display a successful zero report. Retry should recover after a temporary read failure.
4. As an agency administrator with reporting access, open the agency Lead Pipeline report. Confirm the configured agency stages and counts. Stage/count failures should show local retry feedback, with no totals. An agency without reporting access must retain the existing restricted behavior.
5. Check the existing admin pipeline and revenue reports, which share the repaired audit writer. Revenue pagination and filters retain their current behavior.

If a report still fails, inspect the server log near that request for `[database]` entries with stage `lead-report-read` or `agency-lead-report-read`. Share only the stage, outcome and allowlisted codes/categories. Do not share request headers, cookies, connection strings, raw database errors, SQL, lead details or screenshots of real records. A successful HTTP response alone does not establish a successful server-action result.

The report repair adds no migration or environment setting. It preserves existing authentication, tenant authorization, reporting capability and audit requirements. Do not change permissions or disable audit enforcement to clear an error. The separate Care Operations foundation migration rehearsal remains required for that batch.

Local evidence uses synthetic data: actual repository SQL through the installed database driver, focused tests, and a browser harness with synthetic server-action responses. Summary output is bounded to three aggregate queries, seven chart buckets and the existing thirteen service categories; it does not fetch every lead. No hosted load/latency or Production recovery claim follows from those tests. Reverting the report-specific changes requires no schema or data rollback.
