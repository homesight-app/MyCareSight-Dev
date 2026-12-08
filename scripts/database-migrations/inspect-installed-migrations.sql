-- READ ONLY: run this complete SELECT in each actual Neon branch's SQL Editor.
-- Generated against the repository manifest through 056.
-- This inspects receipts and checksums, not application records or historical SQL.
-- 040 is Dev/UAT-only and can be superseded by 041 after live verification.
-- 042 is staging/production-only. Both are reported separately below.
-- A matching receipt is evidence of an applied migration, not a live schema verifier.
WITH expected(migration_id, file_name, checksum_sha256) AS (
  VALUES
  ('038', '038-database-migration-ledger.sql', 'd4e26cc89efa3911452856fdb5b55236962f451b99a3b250d6b958667c768a64'),
  ('039', '039-scope-membership-session-revocation.sql', 'ba230db1f8bb2c0190edc51eb2b2887e74a539ea32833787c769d11865499661'),
  ('040', '040-agency-managed-caregiver-credentials.sql', '7d8da1cb3c19bd4512a8cbc9ddf53816bcf1007a7b6ca6c67d701ac07eb208a6'),
  ('041', '041-production-safe-caregiver-credential-policies.sql', 'ec9e9e5f857d9821ad8a1de78a98a85c7668c7237ce829f0ebcad9a5c0b5a122'),
  ('042', '042-production-reference-data.sql', '742c3e3c9f771f8fe8c383230a3be44c3908886808aa6e16e820a5ad47ab7ef3'),
  ('043', '043-agency-lead-documents.sql', '2de5a91c36abcd8e6463034d47d1edc6c9f72dd14bbfd341771a592058e098c0'),
  ('044', '044-client-intake-status.sql', 'eaa39be4fc2479efd3894f65454fe349805adcf69a6d661141bfd1659e04d323'),
  ('045', '045-lead-ownership-and-task-assignment.sql', '6bc1ec60e4477565929ac7ddffce8f12b60be61c92bd8303fbf31c2823b41e61'),
  ('046', '046-manager-visit-edit-history.sql', '52eaa7928db13112e624fda62526618396752e884feca96bd6ca6ccd1ba0c1e8'),
  ('047', '047-agency-lead-outcomes.sql', 'd2e7d29d217d05b89d712160a03a4d57f0e6151d13bebf995004086c0c7183b9'),
  ('048', '048-client-lifecycle-statuses.sql', '70b530dd23d30ae0d61cd7a149c9bfa2b8c106e65cc3684fbc450f90bfe1cb2a'),
  ('049', '049-client-contract-editing.sql', 'ac06c5d06a73b28e874fefa3a1d25642bbaddb478bb7546698c89b511f9e2dad'),
  ('050', '050-client-service-dates.sql', 'd938ca5581bd9e398dde5e051e849b18eed4012a973ccd6fe9806b70097eaf12'),
  ('051', '051-scheduled-client-status.sql', '0ba9abed3a676b27b9932e3e8b78884e2075af878d93b1940169e748484000e2'),
  ('052', '052-client-status-reason-insert-access.sql', 'e8ecdb180ea8db88c1be38865d828e510953f9432f98a01a262e4f694b1567e6'),
  ('053', '053-manual-client-status-only.sql', '611d97dad588754b017058ac330492d53b9eae869314f4edd9d6763cdde1aec0'),
  ('054', '054-verified-user-email-change.sql', '0104d4532a7f700a2197be372f974b3261affe7090b9728e273d5905d745bbbf'),
  ('055', '055-agency-managed-employment.sql', 'd69fbb9d89657a9a5a3501989b0c4472c8c5553944b1a811402c1d5b64412d8c'),
  ('056', '056-high-priority-read-indexes.sql', '85c3f519fc869d14037048244df68ff400cb3d965d434b0570ad2062180f360f')
), inspected AS (
  SELECT expected.migration_id,
    CASE
      WHEN receipt.migration_id IS NULL THEN 'NOT_RECORDED'
      WHEN receipt.file_name <> expected.file_name
        OR receipt.checksum_sha256 <> expected.checksum_sha256
        OR receipt.is_baseline THEN 'RECEIPT_MISMATCH'
      ELSE 'MATCHING_RECEIPT'
    END AS receipt_status,
    receipt.applied_at, receipt.target_environment,
    receipt.metadata->>'neonBranchId' AS recorded_branch_id
  FROM expected
  LEFT JOIN public.schema_migrations receipt USING (migration_id)
)
SELECT
  current_database() AS database_name,
  current_setting('neon.branch_id', true) AS connected_branch_id,
  '056' AS checked_through,
  EXISTS (
    SELECT 1 FROM public.schema_migrations
    WHERE migration_id = '037-baseline-legacy-state'
      AND is_baseline
      AND checksum_sha256 = 'f8bd230efe6008edae5e0e34854fb4f4204f64b56e7862844f65a0db98f327ac'
  ) AS matching_legacy_baseline,
  COALESCE((SELECT jsonb_agg(migration_id ORDER BY migration_id) FROM inspected
    WHERE migration_id NOT IN ('040', '042') AND receipt_status = 'NOT_RECORDED'), '[]'::jsonb) AS missing_common_migrations,
  COALESCE((SELECT jsonb_agg(migration_id ORDER BY migration_id) FROM inspected
    WHERE migration_id NOT IN ('040', '042') AND receipt_status = 'RECEIPT_MISMATCH'), '[]'::jsonb) AS mismatched_common_migrations,
  (SELECT receipt_status FROM inspected WHERE migration_id = '040') AS dev_uat_only_040,
  (SELECT receipt_status FROM inspected WHERE migration_id = '042') AS staging_production_only_042,
  (SELECT jsonb_agg(jsonb_build_object(
    'migration_id', migration_id,
    'receipt_status', receipt_status,
    'applied_at', applied_at,
    'recorded_environment', target_environment,
    'recorded_branch_id', recorded_branch_id
  ) ORDER BY migration_id) FROM inspected) AS migration_receipts;
