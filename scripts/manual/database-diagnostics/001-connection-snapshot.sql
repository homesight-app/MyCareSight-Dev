-- Operator-run aggregate system metadata only. No query text, identities, addresses or row contents.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';
SELECT jsonb_build_object(
  'status','inspected','readOnly',true,'snapshotUtc',to_char(current_timestamp AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'maxConnections',current_setting('max_connections')::integer,
  'visibleInstanceEntries',count(*),
  'knownInstanceClientConnections',count(*) FILTER(WHERE backend_type='client backend'),
  'currentDatabaseEntries',count(*) FILTER(WHERE datname=current_database()),
  'currentDatabaseActive',count(*) FILTER(WHERE datname=current_database() AND state='active'),
  'currentDatabaseIdleInTransaction',count(*) FILTER(WHERE datname=current_database() AND state LIKE 'idle in transaction%'),
  'currentDatabaseLockWaits',count(*) FILTER(WHERE datname=current_database() AND wait_event_type='Lock'),
  'entriesWithLimitedVisibility',count(*) FILTER(WHERE state IS NULL OR backend_type IS NULL)
) AS connection_diagnostics
FROM pg_stat_activity;
ROLLBACK;
