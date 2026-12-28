SELECT
  (SELECT count(*)=2 FROM pg_class WHERE oid IN ('public.financial_export_batches'::regclass,'public.financial_export_items'::regclass)
    AND relrowsecurity AND relforcerowsecurity AND relowner='mycaresight_schema_owner'::regrole) AS protected_storage,
  (SELECT count(*)=4 FROM pg_policies WHERE schemaname='public' AND tablename IN ('financial_export_batches','financial_export_items')
    AND cmd IN ('SELECT','INSERT')) AS scoped_policies,
  has_table_privilege('mycaresight_app','public.financial_export_batches','SELECT')
    AND has_table_privilege('mycaresight_app','public.financial_export_items','SELECT')
    AND has_column_privilege('mycaresight_app','public.financial_export_items','payload','INSERT')
    AND NOT has_column_privilege('mycaresight_app','public.financial_export_batches','created_by','INSERT')
    AND NOT has_any_column_privilege('mycaresight_app','public.financial_export_batches','UPDATE')
    AND NOT has_any_column_privilege('mycaresight_app','public.financial_export_items','UPDATE')
    AND NOT has_table_privilege('mycaresight_app','public.financial_export_batches','DELETE,TRUNCATE')
    AND NOT has_table_privilege('mycaresight_app','public.financial_export_items','DELETE,TRUNCATE') AS append_only,
  (SELECT count(*)=2 FROM pg_constraint WHERE conrelid='public.financial_export_items'::regclass AND contype='f' AND confdeltype='r' AND convalidated) AS retained_scoped_evidence,
  to_regclass('public.financial_export_batches_history_idx') IS NOT NULL AND to_regclass('public.financial_export_items_period_idx') IS NOT NULL AS indexed_history;
