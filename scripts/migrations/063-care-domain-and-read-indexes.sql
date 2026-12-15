SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '063 requires the isolated Neon schema owner';
  END IF;
END $guard$;
-- Native validation sees all rows. Existing duplicates/invalid values stop the
-- transaction; no deduplication, coercion, date inference or contract replacement.
CREATE UNIQUE INDEX foundation_one_primary_address ON public.patient_addresses(patient_id) WHERE is_primary;
ALTER TABLE public.patient_service_contracts ADD CONSTRAINT foundation_contract_domain CHECK(
  (end_date IS NULL OR end_date>=effective_date)
  AND (bill_rate IS NULL OR (bill_rate>=0 AND bill_rate<='1000000'::numeric))
  AND (weekly_hours_limit IS NULL OR (weekly_hours_limit>=0 AND weekly_hours_limit<=168))
  AND (mileage_bill_rate_per_mile IS NULL OR (mileage_bill_rate_per_mile>=0 AND mileage_bill_rate_per_mile<='1000000'::numeric))
  AND service_type IN ('skilled','non_skilled') AND bill_unit_type IN ('hour','visit','15_min_unit')
  AND status IN ('active','inactive','scheduled')) NOT VALID;
ALTER TABLE public.patient_service_contracts VALIDATE CONSTRAINT foundation_contract_domain;
ALTER TABLE public.visit_series ADD CONSTRAINT foundation_series_domain CHECK(
  (repeat_end IS NULL OR repeat_end>=repeat_start) AND end_day_offset BETWEEN 0 AND 7
  AND service_type IN ('skilled','non_skilled')) NOT VALID;
ALTER TABLE public.visit_series VALIDATE CONSTRAINT foundation_series_domain;
ALTER TABLE public.patient_care_plan_tasks ADD CONSTRAINT foundation_plan_task_domain CHECK(
  day_of_week BETWEEN 1 AND 7 AND (times_per_day IS NULL OR times_per_day>=0)
  AND service_type IN ('skilled','non_skilled')
  AND (schedule_type IS NULL OR schedule_type IN ('never','always','as_needed','specific_times'))) NOT VALID;
ALTER TABLE public.patient_care_plan_tasks VALIDATE CONSTRAINT foundation_plan_task_domain;

-- Existing 056 calendar/directory indexes are deliberately retained and reused.
CREATE INDEX foundation_representative_page ON public.patients_representatives(patient_id,display_order,id);
CREATE INDEX foundation_audit_agency_page ON public.audit_log(agency_id,created_at DESC,id DESC);
CREATE INDEX foundation_audit_actor_page ON public.audit_log(performed_by_user_id,created_at DESC,id DESC);
CREATE INDEX foundation_availability_member ON public.caregiver_availability_slots(caregiver_member_id,created_at,id);
CREATE INDEX foundation_plan_task_page ON public.patient_care_plan_tasks(agency_id,patient_id,service_type,day_of_week,display_order,id);
CREATE INDEX foundation_visit_contract ON public.scheduled_visits(contract_id) WHERE contract_id IS NOT NULL;
CREATE INDEX foundation_series_contract ON public.visit_series(contract_id) WHERE contract_id IS NOT NULL;
CREATE INDEX foundation_visit_address ON public.scheduled_visits(patient_address_id) WHERE patient_address_id IS NOT NULL;
CREATE INDEX foundation_note_visit ON public.internal_notes(agency_id,care_visit_id) WHERE care_visit_id IS NOT NULL;
