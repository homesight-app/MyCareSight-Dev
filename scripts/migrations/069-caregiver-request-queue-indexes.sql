SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
SET LOCAL search_path = pg_catalog, public;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '069 requires the isolated Neon schema owner';
  END IF;
END $guard$;

CREATE INDEX schedule_assignment_requests_visit_status
  ON public.schedule_assignment_requests (schedule_id, status);
CREATE INDEX schedule_unassignment_requests_visit_status
  ON public.schedule_unassignment_requests (schedule_id, status);
