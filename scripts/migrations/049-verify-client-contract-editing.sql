SELECT
  current_user='mycaresight_schema_owner' AS isolated_execution_role,
  NOT pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    AND NOT pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') AS runtime_role_isolation,
  (SELECT bool_and(has_column_privilege('mycaresight_app','public.patient_service_contracts',col,'UPDATE'))
    FROM unnest(ARRAY['contract_type','service_type','bill_unit_type','weekly_hours_limit','effective_date']) col) AS editable_columns_granted,
  NOT has_table_privilege('mycaresight_app','public.patient_service_contracts','UPDATE')
    AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['id','agency_id','patient_id','billing_code_id','created_at']) col
      WHERE has_column_privilege('mycaresight_app','public.patient_service_contracts',col,'UPDATE')) AS immutable_columns_protected,
  EXISTS(SELECT 1 FROM pg_class WHERE oid='public.patient_service_contracts'::regclass AND relrowsecurity AND relforcerowsecurity) AS forced_rls_retained,
  (SELECT count(*)=4 FROM pg_policies WHERE schemaname='public' AND tablename='patient_service_contracts'
    AND policyname IN ('patient_service_contracts_manager_select','patient_service_contracts_manager_insert',
      'patient_service_contracts_manager_update','patient_service_contracts_manager_delete')) AS manager_policies_retained,
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='public.patients_agency_name_navigation_idx'::regclass
    AND indrelid='public.patients'::regclass AND indisvalid AND indisready AND indnkeyatts=4) AS navigation_index_ready;
