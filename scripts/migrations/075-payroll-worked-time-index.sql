SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
SET LOCAL search_path = pg_catalog, public;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '075 requires the isolated Neon schema owner';
  END IF;
END $guard$;

CREATE INDEX visit_time_entries_payroll_worked_start_idx ON public.visit_time_entries
  (agency_id, caregiver_member_id, (coalesce(adjusted_start_time,clock_in_time)), scheduled_visit_id)
  WHERE coalesce(adjusted_start_time,clock_in_time) IS NOT NULL;
