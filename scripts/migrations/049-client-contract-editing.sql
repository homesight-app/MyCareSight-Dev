-- Managed migration 049; the normal runner owns transaction, verifier and ledger.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF current_user<>'mycaresight_schema_owner'
    OR pg_has_role('mycaresight_app','mycaresight_schema_owner','MEMBER')
    OR pg_has_role('mycaresight_jobs','mycaresight_schema_owner','MEMBER') THEN
    RAISE EXCEPTION '049 requires isolated schema-owner execution.';
  END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.patient_service_contracts'::regclass,'public.patients'::regclass)
      AND relowner=current_user::regrole)<>2
    OR NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.patient_service_contracts'::regclass AND relrowsecurity AND relforcerowsecurity)
    OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='patient_service_contracts'
      AND policyname IN ('patient_service_contracts_manager_select','patient_service_contracts_manager_insert',
        'patient_service_contracts_manager_update','patient_service_contracts_manager_delete'))<>4
    OR has_table_privilege('mycaresight_app','public.patient_service_contracts','UPDATE') THEN
    RAISE EXCEPTION '049 requires the verified restricted contract baseline.';
  END IF;
  IF EXISTS(SELECT 1 FROM unnest(ARRAY['id','agency_id','patient_id','billing_code_id','created_at']) col
    WHERE has_column_privilege('mycaresight_app','public.patient_service_contracts',col,'UPDATE')) THEN
    RAISE EXCEPTION '049 found unexpected identity or billing-code update access.';
  END IF;
END $guard$;

GRANT UPDATE(contract_type,service_type,bill_unit_type,weekly_hours_limit,effective_date)
  ON public.patient_service_contracts TO mycaresight_app;
CREATE INDEX patients_agency_name_navigation_idx ON public.patients
  (agency_id,(coalesce(last_name,'')),(coalesce(first_name,'')),id);
