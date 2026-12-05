# UAT Web Performance Observability

## High-priority hardening batch — 2026-12-04

Local branch `fix/high-priority-hardening` starts at merged `main` commit
`9c1d8ac`. This batch addresses H1–H5 from the December 1 review. No deployment,
live database connection, credential change, Git push or hosted acceptance is
implied by the local checks.

| Finding | Implementation and affected workflows |
| --- | --- |
| H1: generic profile updates | The previously secured profile bridge still delegates to the personal-profile workflow. Both unused generic profile mutation helpers now fail closed, including runtime role/email/active-field injection. Admin role changes and verified email changes keep their existing purpose-specific workflows. |
| H2: read evidence and atomic writes | Agency Client pages use fresh identity/exact active-membership checks and one required read audit per 50-row page. Caregiver document changes load and lock the persisted array instead of trusting client snapshots. Certification creation, attached document metadata, create-and-link, and document metadata removal commit with their required audits or roll back. The unused legacy arbitrary document-array action/helper fail closed. |
| H3: sensitive diagnostics | Query-bridge failures use the fixed database diagnostic classifier. Duplicate content-bearing license-upload audits and ignored raw-error logs are removed. Certification audits contain fixed operations/counts, not submitted values. The unused caregiver debug helpers are removed. Storage errors/paths are not returned in the updated write paths. |
| H4: eager/full collection reads | The admin agency shell reads one authorized agency and its bounded administrator summary. Selected tab tables, organization subsections, and editors load independently. Certifications, programs, associated deals and caregivers use 50-row server pages with full matching counts and stable ID tie breakers. Search/sort/filter execute on the server. Program progress uses aggregate counters rather than complete item arrays. Expert/agency detail consumers keep the existing default mode. |
| H5: capped report totals | Pipeline, revenue and lead-summary totals aggregate the complete authorized agency-lead scope, including archived rows. Named signed-deal rows are separate 50-row server pages. Existing signed/lost meanings, revenue formulas, summary period boundaries, monthly chart controls and agency-conversion financial summary rules are preserved. `getLeads` retains its safety cap. |

### Bounds, deferred loads and known limits

- Initial admin agency rendering does not wait for certifications, programs,
  leads, documents, personnel, onboarding tokens, feature plans, integration
  credentials, category options or editor data. The default Certifications tab
  subsequently requests its certification and program pages independently.
- Each primary table response contains at most 50 parent rows. List counts and
  financial summaries cover the complete matching scope; the UI never slices or
  re-filters an already paginated server page. Program rows contain three item
  counters, not an unbounded nested item collection. Default name/state/status
  ordering selects the parent page before calculating its item counters; counts
  use scoped `EXISTS` checks. Sorting by progress/item totals necessarily computes
  those aggregates for the matching agency's programs. Active/inactive caregiver
  counts use aggregates; only the selected status page is transferred.
- Agency surface responses are cached only in the mounted component, up to 20
  request keys per surface/record. Leaving the record clears that memory; editor
  close/success and a fresh server-route render invalidate the local surface
  cache, including saves in the existing program-request workflow. Same-record
  refresh keeps an opened editor mounted while its props are refreshed. There is no polling or
  persistent browser storage. Searches debounce for 300 ms on agency surfaces
  and 400 ms on caregiver pages. Stale responses cannot overwrite a later query.
- Lead summary transfers totals, at most the configured service types and seven
  chart buckets. Pipeline groups are limited to the configured stages plus one
  unknown-stage aggregate; revenue transfers 12 monthly aggregates and 50 deals.
  Unknown stages remain included in overall totals. Date boundaries supplied by
  the existing browser period picker retain its local-time interpretation.
- Reference/editor surfaces have an explicit 500-entry support boundary: linked
  lead name choices/documents, configuration/category choices, feature plans,
  integration summaries, program-link options, and each opened certification's
  documents/links. Oversize surfaces return an error, not silently incomplete
  choices or partial success. Larger searchable selectors/document histories
  need a subsequent API/UI batch. Existing Agency Notes/Agency Documents loaders,
  the wider People directory and the other Medium findings are not replaced by
  this batch. Caregiver create/edit forms retain their existing validation layout;
  their broader RHF/shared-schema adoption is separate work.
- Aggregate work still scales with matching database rows. Substring searches
  and computed name/progress sorting can scan/sort the scoped agency population.
  Supporting indexes reduce scope/date/page lookup costs but do not establish a
  hosted latency or concurrency guarantee. Production plans, provider limits,
  cold starts, cancellation budgets and 10x traffic require measurement.

### Storage failure semantics

Database metadata and Azure bytes cannot share a transaction. Required metadata
audits fail closed. License upload compensation uses the existing signed cleanup
proof, object lock and attachment check, so a lost commit response cannot delete
a saved attachment. Caregiver upload failures retain possibly committed private
bytes; refresh authoritative metadata before retrying, then review unattached
objects through an authorized cleanup process. This batch does not create an
automatic orphan cleanup job.

Deletion commits metadata removal and its audit first. License cleanup then
rechecks detached ownership under the canonical object lock and also protects
shared migrated URL aliases. It reuses the existing Azure path normalizer and
does not fetch a Supabase/Vercel URL. Another attachment keeps the shared bytes.
If external cleanup is unavailable, the user receives an explicit partial-result
message to refresh; the private object may remain for reviewed cleanup. No blind
mutation replay or unguarded deletion is added.

### Migration, acceptance and rollback

Migration **056** adds four non-unique indexes for report creation dates, signed
deal pages, converted-agency deal pages and caregiver agency/status scope. It is
registered with its checksum and one-row live verifier in the normal migration
manifest. No historical SQL/checksum, RLS policy, grant, application status, user
credential or row content changes. Use the normal Development migration runner,
then the existing environment-gated deployment/migration workflows for UAT and
production staging; do not manually fabricate a ledger receipt. Transactional
index creation has a five-second lock and sixty-second statement budget. A
timeout requires status inspection and an appropriate retry window.

Before production promotion, use synthetic UAT records to verify:

1. Initial agency shell, Certifications, Leads, Organization subsections and
   editor opening. Unopened surfaces must issue no reads; cached tabs must not
   poll. Certification/program actions still use their existing shared flows.
2. Search, both sort directions, page navigation, status/category filters and
   complete counts with multiple pages. Check progress including not-applicable
   items. Verify the caregiver active/inactive switch and preserved edit/status
   actions; inspect hosted query plans and request timing at realistic volume.
3. Reports beyond 1,000 agency leads, archived rows, null prices/dates and signed
   totals. Changing signed-deal pages must not change headline totals. Exercise
   lead-summary month/week/custom periods and unavailable/retry feedback.
4. Revoked/pending/foreign memberships and inactive/non-admin report identities.
   Verify deployed grants/RLS and append-only read/mutation audit evidence;
   confirm logs/audit details contain no content, filenames, paths or raw errors.
5. Synthetic document upload/delete, creation with attachments and linked
   creation, required-audit failure, concurrent attachments and ambiguous
   results. Verify private storage/cleanup permissions and shared-file retention.

Code rollback should revert the batch together; the additive 056 indexes may
remain. Keep committed audits and the immutable ledger. A rollback reopens the
original access/audit gaps, so prefer a forward repair or disabling the affected
action. Never delete files merely because an upload/commit response was lost.

Local validation results are recorded in `docs/hipaa/compliance-log.md`. Hosted
acceptance, deployed security controls, provider failure injection and load tests
remain operator verification; this work does not certify HIPAA compliance.

This runbook covers the Azure App Service web application named `mycaresight-uat`.
The background-jobs Function App has a separate Application Insights resource and
is outside this procedure.

Use synthetic UAT records only. Performance telemetry must not contain names,
filenames, storage paths, SQL text, request bodies, form values, or document content.

## Deployment configuration

The UAT deployment workflow enables the App Service-managed Node.js Application
Insights agent when `APPLICATIONINSIGHTS_CONNECTION_STRING` is already present on
the web app. The workflow never reads or prints the setting value.

Verify the setting names from Cloud Shell:

```bash
APP_NAME="mycaresight-uat"
RESOURCE_GROUP="$(az webapp list --query "[?name=='${APP_NAME}'].resourceGroup | [0]" -o tsv)"

az webapp config appsettings list \
  --name "$APP_NAME" \
  --resource-group "$RESOURCE_GROUP" \
  --query "[?name=='APPLICATIONINSIGHTS_CONNECTION_STRING' || name=='ApplicationInsightsAgent_EXTENSION_VERSION'].{name:name,present:value!=''}" \
  --output table
```

Expected result:

| Setting | Present |
| --- | --- |
| `APPLICATIONINSIGHTS_CONNECTION_STRING` | `true` |
| `ApplicationInsightsAgent_EXTENSION_VERSION` | `true` |

If the connection string is absent, enable Application Insights for the UAT web
app in Azure before treating this performance gate as complete. Do not paste the
connection string into a terminal transcript, ticket, chat, or repository.

## Telemetry boundaries

The managed agent records inbound server requests and supported outbound
dependencies. The application also emits correlated custom dependency spans for:

- `mycaresight.neon.transaction`
- `mycaresight.azure_blob.upload`
- `mycaresight.azure_blob.delete`
- `mycaresight.azure_blob.sign_url`

Custom spans contain operation status and duration. Upload spans contain only a
size class. They never contain record IDs, tenant IDs, user IDs, URLs, paths,
filenames, SQL text, parameters, exception text, or file contents.

## UAT queries

Run these in the **web application's** Application Insights Logs view.

Page and Server Action latency over the last hour:

```kusto
requests
| where timestamp > ago(1h)
| summarize
    requests=count(),
    failures=countif(success == false),
    p50_ms=percentile(duration / 1ms, 50),
    p95_ms=percentile(duration / 1ms, 95),
    maximum_ms=max(duration / 1ms)
  by operation_Name
| order by p95_ms desc
```

Application-owned Neon and Blob timings:

```kusto
dependencies
| where timestamp > ago(1h)
| where name startswith "mycaresight."
| extend
    component=tostring(customDimensions["mycaresight.component"]),
    operation=tostring(customDimensions["mycaresight.operation"]),
    size_class=tostring(customDimensions["mycaresight.size_class"])
| summarize
    calls=count(),
    failures=countif(success == false),
    p50_ms=percentile(duration / 1ms, 50),
    p95_ms=percentile(duration / 1ms, 95),
    maximum_ms=max(duration / 1ms)
  by component, operation, size_class
| order by p95_ms desc
```

Slow request correlation with custom dependencies:

```kusto
let slowRequests = requests
| where timestamp > ago(1h)
| where duration > 1s
| project operation_Id, request_name=name, request_duration_ms=duration / 1ms;
slowRequests
| join kind=leftouter (
    dependencies
    | where name startswith "mycaresight."
    | project operation_Id, dependency_name=name, dependency_duration_ms=duration / 1ms, success
  ) on operation_Id
| order by request_duration_ms desc, dependency_duration_ms desc
```

## Acceptance check

1. Deploy the web application and confirm the two settings above are present.
2. Use a synthetic account to open Playbooks, navigate elsewhere, and return.
3. Upload one synthetic document in each size class needed for testing.
4. Wait up to five minutes for telemetry ingestion.
5. Run the request and dependency queries.
6. Confirm request rows correlate to Neon and Blob spans through `operation_Id`.
7. Confirm no trace, dependency name, or custom dimension contains submitted data,
   a filename, storage path, SQL statement, database parameter, or provider error.

This evidence identifies where time is spent. It does not by itself approve the
environment for PHI or replace BAA, retention, access-control, and alerting gates.
