-- Managed 060. The normal migration runner owns the transaction and ledger receipt.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '060 requires the isolated Neon schema owner';
  END IF;
END $guard$;
-- No rows are repaired or removed. Owner-only validation policies exist solely
-- inside this transaction, including when forced RLS hides historical parents.
DO $validation_scope$ DECLARE relation regclass; BEGIN
  FOR relation IN SELECT c.oid::regclass FROM pg_class c WHERE c.oid IN ('public.patient_addresses'::regclass,'public.patients'::regclass,'public.patients_representatives'::regclass,'public.patient_service_contracts'::regclass,'public.billing_codes'::regclass,'public.visit_series'::regclass,'public.caregiver_members'::regclass,'public.scheduled_visits'::regclass,'public.scheduled_visit_tasks'::regclass,'public.patient_care_plan_tasks'::regclass,'public.task_catalog'::regclass,'public.visit_time_entries'::regclass,'public.visit_approvals'::regclass,'public.visit_financials'::regclass,'public.visit_corrections'::regclass) AND c.relrowsecurity LOOP
    EXECUTE format('CREATE POLICY foundation_validation_owner ON %s FOR SELECT TO mycaresight_schema_owner USING(true)',relation);
  END LOOP;
END $validation_scope$;
ALTER TABLE public.patients ADD CONSTRAINT foundation_patient_scope UNIQUE (agency_id,id);
ALTER TABLE public.caregiver_members ADD CONSTRAINT foundation_caregiver_scope UNIQUE (agency_id,id);
ALTER TABLE public.patient_addresses ADD CONSTRAINT foundation_address_scope UNIQUE (agency_id,patient_id,id);
ALTER TABLE public.patient_service_contracts ADD CONSTRAINT foundation_contract_scope UNIQUE (agency_id,patient_id,id);
ALTER TABLE public.visit_series ADD CONSTRAINT foundation_series_scope UNIQUE (agency_id,patient_id,id);
ALTER TABLE public.scheduled_visits ADD CONSTRAINT foundation_visit_scope UNIQUE (agency_id,patient_id,id);
ALTER TABLE public.scheduled_visits ADD CONSTRAINT foundation_visit_agency UNIQUE (agency_id,id);
ALTER TABLE public.visit_time_entries ADD CONSTRAINT foundation_entry_scope UNIQUE (agency_id,patient_id,scheduled_visit_id,id);
ALTER TABLE public.visit_approvals ADD CONSTRAINT foundation_approval_scope UNIQUE (agency_id,patient_id,scheduled_visit_id,visit_time_entry_id,id);
ALTER TABLE public.patient_addresses ADD CONSTRAINT foundation_address_patient
  FOREIGN KEY (agency_id,patient_id) REFERENCES public.patients(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.patients_representatives ADD CONSTRAINT foundation_representative_patient
  FOREIGN KEY (patient_id) REFERENCES public.patients(id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.patient_service_contracts ADD CONSTRAINT foundation_contract_patient
  FOREIGN KEY (agency_id,patient_id) REFERENCES public.patients(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.patient_service_contracts ADD CONSTRAINT foundation_contract_billing
  FOREIGN KEY (billing_code_id) REFERENCES public.billing_codes(id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_series ADD CONSTRAINT foundation_series_patient
  FOREIGN KEY (agency_id,patient_id) REFERENCES public.patients(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_series ADD CONSTRAINT foundation_series_caregiver
  FOREIGN KEY (agency_id,primary_caregiver_member_id) REFERENCES public.caregiver_members(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_series ADD CONSTRAINT foundation_series_contract
  FOREIGN KEY (agency_id,patient_id,contract_id) REFERENCES public.patient_service_contracts(agency_id,patient_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.scheduled_visits ADD CONSTRAINT foundation_visit_patient
  FOREIGN KEY (agency_id,patient_id) REFERENCES public.patients(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.scheduled_visits ADD CONSTRAINT foundation_visit_caregiver
  FOREIGN KEY (agency_id,caregiver_member_id) REFERENCES public.caregiver_members(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.scheduled_visits ADD CONSTRAINT foundation_visit_contract
  FOREIGN KEY (agency_id,patient_id,contract_id) REFERENCES public.patient_service_contracts(agency_id,patient_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.scheduled_visits ADD CONSTRAINT foundation_visit_series
  FOREIGN KEY (agency_id,patient_id,visit_series_id) REFERENCES public.visit_series(agency_id,patient_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.scheduled_visits ADD CONSTRAINT foundation_visit_address
  FOREIGN KEY (agency_id,patient_id,patient_address_id) REFERENCES public.patient_addresses(agency_id,patient_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.scheduled_visit_tasks ADD CONSTRAINT foundation_visit_task_visit
  FOREIGN KEY (agency_id,scheduled_visit_id) REFERENCES public.scheduled_visits(agency_id,id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.patient_care_plan_tasks ADD CONSTRAINT foundation_plan_task_patient
  FOREIGN KEY (agency_id,patient_id) REFERENCES public.patients(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.patient_care_plan_tasks ADD CONSTRAINT foundation_plan_task_catalog
  FOREIGN KEY (task_id) REFERENCES public.task_catalog(id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.scheduled_visit_tasks ADD CONSTRAINT foundation_visit_task_catalog
  FOREIGN KEY (task_id) REFERENCES public.task_catalog(id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_time_entries ADD CONSTRAINT foundation_entry_visit
  FOREIGN KEY (agency_id,patient_id,scheduled_visit_id) REFERENCES public.scheduled_visits(agency_id,patient_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_time_entries ADD CONSTRAINT foundation_entry_caregiver
  FOREIGN KEY (agency_id,caregiver_member_id) REFERENCES public.caregiver_members(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_approvals ADD CONSTRAINT foundation_approval_entry
  FOREIGN KEY (agency_id,patient_id,scheduled_visit_id,visit_time_entry_id) REFERENCES public.visit_time_entries(agency_id,patient_id,scheduled_visit_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_approvals ADD CONSTRAINT foundation_approval_caregiver
  FOREIGN KEY (agency_id,caregiver_member_id) REFERENCES public.caregiver_members(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_financials ADD CONSTRAINT foundation_financial_entry
  FOREIGN KEY (agency_id,patient_id,scheduled_visit_id,visit_time_entry_id) REFERENCES public.visit_time_entries(agency_id,patient_id,scheduled_visit_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_financials ADD CONSTRAINT foundation_financial_approval
  FOREIGN KEY (agency_id,patient_id,scheduled_visit_id,visit_time_entry_id,visit_approval_id) REFERENCES public.visit_approvals(agency_id,patient_id,scheduled_visit_id,visit_time_entry_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_financials ADD CONSTRAINT foundation_financial_contract
  FOREIGN KEY (agency_id,patient_id,contract_id) REFERENCES public.patient_service_contracts(agency_id,patient_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_financials ADD CONSTRAINT foundation_financial_caregiver
  FOREIGN KEY (agency_id,caregiver_member_id) REFERENCES public.caregiver_members(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_corrections ADD CONSTRAINT foundation_correction_visit
  FOREIGN KEY (agency_id,scheduled_visit_id) REFERENCES public.scheduled_visits(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_corrections ADD CONSTRAINT foundation_correction_previous_caregiver
  FOREIGN KEY (agency_id,previous_caregiver_member_id) REFERENCES public.caregiver_members(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.visit_corrections ADD CONSTRAINT foundation_correction_current_caregiver
  FOREIGN KEY (agency_id,corrected_caregiver_member_id) REFERENCES public.caregiver_members(agency_id,id) ON DELETE NO ACTION NOT VALID;
ALTER TABLE public.patient_addresses VALIDATE CONSTRAINT foundation_address_patient;
ALTER TABLE public.patients_representatives VALIDATE CONSTRAINT foundation_representative_patient;
ALTER TABLE public.patient_service_contracts VALIDATE CONSTRAINT foundation_contract_patient;
ALTER TABLE public.patient_service_contracts VALIDATE CONSTRAINT foundation_contract_billing;
ALTER TABLE public.visit_series VALIDATE CONSTRAINT foundation_series_patient;
ALTER TABLE public.visit_series VALIDATE CONSTRAINT foundation_series_caregiver;
ALTER TABLE public.visit_series VALIDATE CONSTRAINT foundation_series_contract;
ALTER TABLE public.scheduled_visits VALIDATE CONSTRAINT foundation_visit_patient;
ALTER TABLE public.scheduled_visits VALIDATE CONSTRAINT foundation_visit_caregiver;
ALTER TABLE public.scheduled_visits VALIDATE CONSTRAINT foundation_visit_contract;
ALTER TABLE public.scheduled_visits VALIDATE CONSTRAINT foundation_visit_series;
ALTER TABLE public.scheduled_visits VALIDATE CONSTRAINT foundation_visit_address;
ALTER TABLE public.scheduled_visit_tasks VALIDATE CONSTRAINT foundation_visit_task_visit;
ALTER TABLE public.patient_care_plan_tasks VALIDATE CONSTRAINT foundation_plan_task_patient;
ALTER TABLE public.patient_care_plan_tasks VALIDATE CONSTRAINT foundation_plan_task_catalog;
ALTER TABLE public.scheduled_visit_tasks VALIDATE CONSTRAINT foundation_visit_task_catalog;
ALTER TABLE public.visit_time_entries VALIDATE CONSTRAINT foundation_entry_visit;
ALTER TABLE public.visit_time_entries VALIDATE CONSTRAINT foundation_entry_caregiver;
ALTER TABLE public.visit_approvals VALIDATE CONSTRAINT foundation_approval_entry;
ALTER TABLE public.visit_approvals VALIDATE CONSTRAINT foundation_approval_caregiver;
ALTER TABLE public.visit_financials VALIDATE CONSTRAINT foundation_financial_entry;
ALTER TABLE public.visit_financials VALIDATE CONSTRAINT foundation_financial_approval;
ALTER TABLE public.visit_financials VALIDATE CONSTRAINT foundation_financial_contract;
ALTER TABLE public.visit_financials VALIDATE CONSTRAINT foundation_financial_caregiver;
ALTER TABLE public.visit_corrections VALIDATE CONSTRAINT foundation_correction_visit;
ALTER TABLE public.visit_corrections VALIDATE CONSTRAINT foundation_correction_previous_caregiver;
ALTER TABLE public.visit_corrections VALIDATE CONSTRAINT foundation_correction_current_caregiver;
DO $validation_scope$ DECLARE relation regclass; BEGIN
  FOR relation IN SELECT c.oid::regclass FROM pg_class c WHERE c.oid IN ('public.patient_addresses'::regclass,'public.patients'::regclass,'public.patients_representatives'::regclass,'public.patient_service_contracts'::regclass,'public.billing_codes'::regclass,'public.visit_series'::regclass,'public.caregiver_members'::regclass,'public.scheduled_visits'::regclass,'public.scheduled_visit_tasks'::regclass,'public.patient_care_plan_tasks'::regclass,'public.task_catalog'::regclass,'public.visit_time_entries'::regclass,'public.visit_approvals'::regclass,'public.visit_financials'::regclass,'public.visit_corrections'::regclass) AND c.relrowsecurity LOOP
    EXECUTE format('DROP POLICY foundation_validation_owner ON %s',relation);
  END LOOP;
END $validation_scope$;
