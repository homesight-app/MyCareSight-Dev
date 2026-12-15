-- Synthetic focused baseline, derived from the verified test-branch catalog.
-- External auth/branch dependencies and unrelated business defaults are omitted.
CREATE TABLE public.agencies(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  business_type text,
  tax_id text,
  primary_license_number text,
  website text,
  physical_street_address text,
  physical_city text,
  physical_state text,
  physical_zip_code text,
  same_as_physical boolean,
  mailing_street_address text,
  mailing_city text,
  mailing_state text,
  mailing_zip_code text,
  agency_admin_ids uuid[],
  dba_name text,
  hours_of_operation text,
  fax_number text,
  date_of_formation date,
  npi text,
  onboarding_status text,
  state_specific_data jsonb,
  phone_number text,
  email text,
  region_service_area text,
  is_on_call boolean,
  previously_licensed boolean,
  prev_license_closed_date date,
  status text,
  legal_entity_name text,
  entity_type text,
  state_of_incorporation text,
  date_of_incorporation date,
  licensed_office_street text,
  licensed_office_city text,
  licensed_office_state text,
  licensed_office_zip text,
  licensed_same_as_physical boolean,
  plan_id uuid,
  primary_contact_first_name text,
  primary_contact_last_name text,
  logo_path text,
  logo_icon_path text,
  primary_color text,
  sidebar_color text
);
CREATE TABLE public.user_profiles(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text,
  full_name text,
  role text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  phone text,
  job_title text,
  department text,
  work_location text,
  start_date date,
  agency_id uuid,
  is_active boolean,
  last_login_at timestamp with time zone,
  password_hash text,
  invite_token text,
  invite_token_expires_at timestamp with time zone
);
CREATE TABLE public.user_agency_roles(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  agency_id uuid,
  role text,
  status text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone
);
CREATE TABLE public.patients(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date_of_birth date,
  gender text,
  age integer,
  street_address text,
  city text,
  state text,
  zip_code text,
  phone_number text,
  email_address text,
  emergency_contact_name text,
  emergency_phone text,
  primary_diagnosis text,
  current_medications text,
  allergies text,
  class text,
  status text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  incident_notes text,
  login_access boolean,
  documents jsonb,
  agency_id uuid,
  first_name text,
  last_name text,
  branch_id uuid,
  initial_assessment_date date,
  service_start_date date,
  service_end_date date
);
CREATE TABLE public.caregiver_members(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_owner_id uuid,
  user_id uuid,
  first_name text,
  last_name text,
  email text,
  phone text,
  role text,
  job_title text,
  status text,
  employee_id text,
  start_date date,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  agency_id uuid,
  address text,
  state text,
  zip_code text,
  skills text[],
  documents jsonb
);
CREATE TABLE public.patient_addresses(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid,
  agency_id uuid,
  label text,
  street_address text,
  city text,
  state text,
  zip_code text,
  is_primary boolean,
  created_at timestamp with time zone,
  updated_at timestamp with time zone
);
CREATE TABLE public.patients_representatives(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid,
  name text,
  relationship text,
  phone_number text,
  email_address text,
  display_order integer,
  created_at timestamp with time zone,
  updated_at timestamp with time zone
);
CREATE TABLE public.billing_codes(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text,
  name text,
  unit_type text,
  rate numeric,
  is_active boolean,
  created_at timestamp with time zone,
  updated_at timestamp with time zone
);
CREATE TABLE public.task_catalog(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text,
  name text,
  description text,
  is_skilled boolean,
  is_active boolean,
  display_order integer,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  category_id uuid
);
CREATE TABLE public.patient_service_contracts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  patient_id uuid,
  contract_name text,
  contract_type text,
  service_type text,
  billing_code_id uuid,
  bill_rate numeric,
  bill_unit_type text,
  weekly_hours_limit numeric,
  effective_date date,
  end_date date,
  status text,
  note text,
  legacy_patient_contracted_hours_id uuid,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  bill_mileage boolean,
  mileage_bill_rate_per_mile numeric
);
CREATE TABLE public.visit_series(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  patient_id uuid,
  primary_caregiver_member_id uuid,
  contract_id uuid,
  service_type text,
  series_name text,
  repeat_frequency text,
  days_of_week smallint[],
  repeat_start date,
  repeat_end date,
  repeat_monthly_rules jsonb,
  notes text,
  status text,
  legacy_schedule_id uuid,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  end_day_offset smallint
);
CREATE TABLE public.scheduled_visits(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  visit_series_id uuid,
  patient_id uuid,
  caregiver_member_id uuid,
  contract_id uuid,
  service_type text,
  visit_date date,
  scheduled_start_time time without time zone,
  scheduled_end_time time without time zone,
  description text,
  notes text,
  visit_type text,
  status text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  is_recurring boolean,
  mileage_miles numeric,
  patient_address_id uuid,
  scheduled_end_date date,
  status_reason text,
  visit_timezone text
);
CREATE TABLE public.scheduled_visit_tasks(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  scheduled_visit_id uuid,
  task_id uuid,
  legacy_task_code text,
  sort_order integer,
  notes text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  completed_at timestamp with time zone
);
CREATE TABLE public.patient_care_plan_tasks(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  patient_id uuid,
  task_id uuid,
  legacy_task_code text,
  day_of_week smallint,
  schedule_type text,
  times_per_day smallint,
  slot_morning text,
  slot_afternoon text,
  slot_evening text,
  slot_night text,
  display_order integer,
  task_note text,
  legacy_patient_adl_day_schedule_id uuid,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  service_type text
);
CREATE TABLE public.visit_time_entries(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  scheduled_visit_id uuid,
  patient_id uuid,
  caregiver_member_id uuid,
  clock_in_time timestamp with time zone,
  clock_out_time timestamp with time zone,
  adjusted_start_time timestamp with time zone,
  adjusted_end_time timestamp with time zone,
  actual_hours numeric(10,2),
  billable_hours numeric(10,2),
  entry_status text,
  adjustment_comment text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  clock_in_latitude double precision,
  clock_in_longitude double precision,
  clock_out_latitude double precision,
  clock_out_longitude double precision,
  caregiver_notes text
);
CREATE TABLE public.visit_approvals(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  scheduled_visit_id uuid,
  visit_time_entry_id uuid,
  patient_id uuid,
  caregiver_member_id uuid,
  approved_by_user_id uuid,
  approval_status text,
  approved_actual_hours numeric(10,2),
  approved_billable_hours numeric(10,2),
  approval_comment text,
  approved_at timestamp with time zone,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  pay_rate numeric(10,2),
  bill_rate numeric(10,2)
);
CREATE TABLE public.visit_financials(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  scheduled_visit_id uuid,
  visit_time_entry_id uuid,
  visit_approval_id uuid,
  patient_id uuid,
  caregiver_member_id uuid,
  contract_id uuid,
  billing_code_id uuid,
  pay_rate numeric(10,2),
  pay_unit_type text,
  pay_amount numeric(10,2),
  bill_rate numeric(10,2),
  bill_unit_type text,
  bill_amount numeric(10,2),
  approved_actual_hours numeric(10,2),
  approved_billable_hours numeric(10,2),
  calculation_basis jsonb,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  service_type text,
  status text,
  coordinator_note text
);
CREATE TABLE public.visit_corrections(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  scheduled_visit_id uuid,
  corrected_by_user_id uuid,
  previous_status text,
  corrected_status text,
  reason text,
  previous_caregiver_member_id uuid,
  corrected_caregiver_member_id uuid,
  actual_start_time timestamp with time zone,
  actual_end_time timestamp with time zone,
  actual_hours numeric(8,2),
  billable_hours numeric(8,2),
  previous_financial_status text,
  created_at timestamp with time zone,
  change_type text,
  care_verified boolean,
  previous_visit_date date,
  corrected_visit_date date,
  previous_scheduled_start_time time without time zone,
  corrected_scheduled_start_time time without time zone,
  previous_scheduled_end_date date,
  corrected_scheduled_end_date date,
  previous_scheduled_end_time time without time zone,
  corrected_scheduled_end_time time without time zone,
  previous_actual_start_time timestamp with time zone,
  previous_actual_end_time timestamp with time zone
);
CREATE TABLE public.internal_notes(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  subject_type text,
  subject_id uuid,
  content text,
  created_by uuid,
  updated_by uuid,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  tagged_patient_id uuid,
  tagged_caregiver_id uuid,
  is_status_reason boolean
);
CREATE TABLE public.audit_log(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid,
  patient_id uuid,
  table_name text,
  record_id uuid,
  action text,
  performed_by_user_id uuid,
  details jsonb,
  created_at timestamp with time zone
);
CREATE TABLE public.caregiver_availability_slots(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  caregiver_member_id uuid,
  agency_id uuid,
  label text,
  is_recurring boolean,
  start_time time without time zone,
  end_time time without time zone,
  repeat_frequency text,
  days_of_week smallint[],
  repeat_start date,
  repeat_end date,
  specific_date date,
  created_at timestamp with time zone,
  updated_at timestamp with time zone
);
ALTER TABLE public.caregiver_members ADD CONSTRAINT fk_caregiver_members_agency_id FOREIGN KEY (agency_id) REFERENCES agencies(id);
ALTER TABLE public.caregiver_members ADD CONSTRAINT fk_caregiver_members_user_id FOREIGN KEY (user_id) REFERENCES user_profiles(id);
ALTER TABLE public.visit_approvals ADD CONSTRAINT visit_approvals_agency_id_fkey FOREIGN KEY (agency_id) REFERENCES agencies(id) ON DELETE CASCADE;
ALTER TABLE public.visit_approvals ADD CONSTRAINT visit_approvals_approved_by_user_id_fkey FOREIGN KEY (approved_by_user_id) REFERENCES user_profiles(id) ON DELETE RESTRICT;
ALTER TABLE public.visit_approvals ADD CONSTRAINT visit_approvals_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE;
ALTER TABLE public.visit_approvals ADD CONSTRAINT visit_approvals_scheduled_visit_id_fkey FOREIGN KEY (scheduled_visit_id) REFERENCES scheduled_visits(id) ON DELETE CASCADE;
ALTER TABLE public.visit_approvals ADD CONSTRAINT visit_approvals_staff_member_id_fkey FOREIGN KEY (caregiver_member_id) REFERENCES caregiver_members(id) ON DELETE RESTRICT;
ALTER TABLE public.visit_approvals ADD CONSTRAINT visit_approvals_visit_time_entry_id_fkey FOREIGN KEY (visit_time_entry_id) REFERENCES visit_time_entries(id) ON DELETE CASCADE;
ALTER TABLE public.visit_corrections ADD CONSTRAINT visit_corrections_agency_id_fkey FOREIGN KEY (agency_id) REFERENCES agencies(id);
ALTER TABLE public.visit_corrections ADD CONSTRAINT visit_corrections_corrected_by_user_id_fkey FOREIGN KEY (corrected_by_user_id) REFERENCES user_profiles(id);
ALTER TABLE public.visit_corrections ADD CONSTRAINT visit_corrections_corrected_caregiver_member_id_fkey FOREIGN KEY (corrected_caregiver_member_id) REFERENCES caregiver_members(id);
ALTER TABLE public.visit_corrections ADD CONSTRAINT visit_corrections_previous_caregiver_member_id_fkey FOREIGN KEY (previous_caregiver_member_id) REFERENCES caregiver_members(id);
ALTER TABLE public.visit_corrections ADD CONSTRAINT visit_corrections_scheduled_visit_id_fkey FOREIGN KEY (scheduled_visit_id) REFERENCES scheduled_visits(id);
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_agency_id_fkey FOREIGN KEY (agency_id) REFERENCES agencies(id) ON DELETE CASCADE;
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_billing_code_id_fkey FOREIGN KEY (billing_code_id) REFERENCES billing_codes(id) ON DELETE SET NULL;
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_contract_id_fkey FOREIGN KEY (contract_id) REFERENCES patient_service_contracts(id) ON DELETE SET NULL;
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE;
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_scheduled_visit_id_fkey FOREIGN KEY (scheduled_visit_id) REFERENCES scheduled_visits(id) ON DELETE CASCADE;
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_staff_member_id_fkey FOREIGN KEY (caregiver_member_id) REFERENCES caregiver_members(id) ON DELETE RESTRICT;
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_visit_approval_id_fkey FOREIGN KEY (visit_approval_id) REFERENCES visit_approvals(id) ON DELETE SET NULL;
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_visit_time_entry_id_fkey FOREIGN KEY (visit_time_entry_id) REFERENCES visit_time_entries(id) ON DELETE CASCADE;
ALTER TABLE public.visit_time_entries ADD CONSTRAINT visit_time_entries_agency_id_fkey FOREIGN KEY (agency_id) REFERENCES agencies(id) ON DELETE CASCADE;
ALTER TABLE public.visit_time_entries ADD CONSTRAINT visit_time_entries_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE;
ALTER TABLE public.visit_time_entries ADD CONSTRAINT visit_time_entries_scheduled_visit_id_fkey FOREIGN KEY (scheduled_visit_id) REFERENCES scheduled_visits(id) ON DELETE CASCADE;
ALTER TABLE public.visit_time_entries ADD CONSTRAINT visit_time_entries_staff_member_id_fkey FOREIGN KEY (caregiver_member_id) REFERENCES caregiver_members(id) ON DELETE RESTRICT;
ALTER TABLE public.user_agency_roles ADD CONSTRAINT user_agency_roles_user_agency_role_key UNIQUE (user_id, agency_id, role);
ALTER TABLE public.visit_approvals ADD CONSTRAINT visit_approvals_visit_time_entry_id_key UNIQUE (visit_time_entry_id);
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_scheduled_visit_id_key UNIQUE (scheduled_visit_id);
ALTER TABLE public.visit_financials ADD CONSTRAINT visit_financials_visit_time_entry_id_key UNIQUE (visit_time_entry_id);
ALTER TABLE public.visit_time_entries ADD CONSTRAINT visit_time_entries_scheduled_visit_id_key UNIQUE (scheduled_visit_id);
CREATE OR REPLACE FUNCTION public.plan_actor_is_platform_staff()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles actor
    WHERE actor.id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      AND actor.is_active = true
      AND actor.role IN ('admin', 'expert')
  )
$function$
;
CREATE OR REPLACE FUNCTION public.skill_actor_is_active()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles actor
    WHERE actor.id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      AND actor.is_active = true
      AND (
        actor.role IN ('admin', 'expert')
        OR EXISTS (
          SELECT 1 FROM public.user_agency_roles membership
          WHERE membership.user_id = actor.id
            AND membership.role = actor.role
            AND membership.status = 'active'
        )
      )
  )
$function$
;
CREATE OR REPLACE FUNCTION public.skill_actor_can_manage_agency(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles actor
    JOIN public.user_agency_roles membership
      ON membership.user_id = actor.id
     AND membership.agency_id = p_agency_id
     AND membership.role = actor.role
     AND membership.status = 'active'
    WHERE actor.id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      AND actor.is_active = true
      AND actor.role IN ('company_owner', 'care_coordinator')
  )
$function$
;
CREATE OR REPLACE FUNCTION public.skill_actor_is_caregiver(p_agency_id uuid, p_caregiver_member_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.caregiver_members caregiver
    JOIN public.user_profiles actor ON actor.id = caregiver.user_id
    JOIN public.user_agency_roles membership
      ON membership.user_id = actor.id
     AND membership.agency_id = caregiver.agency_id
     AND membership.role = 'staff_member'
     AND membership.status = 'active'
    WHERE actor.id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      AND actor.is_active = true AND actor.role = 'staff_member'
      AND caregiver.id = p_caregiver_member_id
      AND caregiver.agency_id = p_agency_id
      AND caregiver.status = 'active'
  )
$function$
;
CREATE OR REPLACE FUNCTION public.visit_financial_manager_can_read(note_agency uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT EXISTS(SELECT 1 FROM public.user_profiles p JOIN public.user_agency_roles m
  ON m.user_id=p.id AND m.agency_id=note_agency AND m.role=p.role AND m.status='active'
  WHERE p.id::text=NULLIF(current_setting('app.current_user_id',true),'') AND p.is_active=true
  AND p.role IN ('company_owner','care_coordinator'))
$function$
;
CREATE OR REPLACE FUNCTION public.scheduling_caregiver_can_read(target_agency uuid, target_caregiver uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS(SELECT 1 FROM public.user_profiles profile
    JOIN public.user_agency_roles membership ON membership.user_id=profile.id
      AND membership.agency_id=target_agency AND membership.role=profile.role AND membership.status='active'
    JOIN public.caregiver_members member ON member.user_id=profile.id AND member.agency_id=target_agency
      AND member.status='active' AND (target_caregiver IS NULL OR member.id=target_caregiver)
    WHERE profile.id::text=NULLIF(current_setting('app.current_user_id',true),'')
      AND profile.is_active=true AND profile.role='staff_member')
$function$
;
CREATE OR REPLACE FUNCTION public.caregiver_can_execute_visit(target_agency uuid, target_caregiver uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS(
    SELECT 1
    FROM public.user_profiles profile
    JOIN public.user_agency_roles membership
      ON membership.user_id=profile.id AND membership.agency_id=target_agency
     AND membership.role=profile.role AND membership.status='active'
    JOIN public.caregiver_members member
      ON member.id=target_caregiver AND member.user_id=profile.id
     AND member.agency_id=target_agency AND member.status='active'
    WHERE profile.id::text=NULLIF(current_setting('app.current_user_id',true),'')
      AND profile.is_active=true AND profile.role='staff_member'
  )
$function$
;
GRANT SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER ON ALL TABLES IN SCHEMA public TO mycaresight_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO mycaresight_jobs;
GRANT INSERT ON audit_log,scheduled_visits,scheduled_visit_tasks TO mycaresight_jobs;
