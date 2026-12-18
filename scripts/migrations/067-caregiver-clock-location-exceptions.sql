-- The managed runner owns the transaction and ledger receipt.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog, public;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL
    OR NOT EXISTS (
      SELECT 1 FROM pg_class WHERE oid = 'public.visit_time_entries'::regclass
        AND relowner = 'mycaresight_schema_owner'::regrole AND relrowsecurity AND relforcerowsecurity
    ) OR NOT EXISTS (
      SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.visit_time_entries'::regclass
        AND tgname = 'visit_time_entries_protect_caregiver_evidence' AND tgenabled IN ('O', 'A')
    ) THEN
    RAISE EXCEPTION '067 requires the isolated Neon owner and caregiver clock evidence safeguards';
  END IF;
END $guard$;

-- Older punches and manager-entered times retain their existing records.
ALTER TABLE public.visit_time_entries
  ADD COLUMN clock_in_location_exception text,
  ADD COLUMN clock_out_location_exception text,
  ADD CONSTRAINT visit_clock_in_location_exception_check CHECK (
    clock_in_location_exception IS NULL OR (
      clock_in_location_exception IN ('permission_denied', 'position_unavailable', 'timed_out', 'unsupported')
      AND clock_in_time IS NOT NULL AND clock_in_latitude IS NULL AND clock_in_longitude IS NULL
    )
  ),
  ADD CONSTRAINT visit_clock_out_location_exception_check CHECK (
    clock_out_location_exception IS NULL OR (
      clock_out_location_exception IN ('permission_denied', 'position_unavailable', 'timed_out', 'unsupported')
      AND clock_out_time IS NOT NULL AND clock_out_latitude IS NULL AND clock_out_longitude IS NULL
    )
  );

GRANT INSERT (clock_in_location_exception),
  UPDATE (clock_in_location_exception, clock_out_location_exception)
  ON public.visit_time_entries TO mycaresight_app;

CREATE FUNCTION public.protect_visit_location_exception() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.clock_in_location_exception IS NOT DISTINCT FROM OLD.clock_in_location_exception
      AND NEW.clock_out_location_exception IS NOT DISTINCT FROM OLD.clock_out_location_exception THEN
      RETURN NEW;
    END IF;
    IF (OLD.clock_in_time IS NOT NULL AND NEW.clock_in_location_exception IS DISTINCT FROM OLD.clock_in_location_exception)
      OR (OLD.clock_out_time IS NOT NULL AND NEW.clock_out_location_exception IS DISTINCT FROM OLD.clock_out_location_exception) THEN
      RAISE EXCEPTION 'Location exceptions are part of the original clock record' USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.clock_in_location_exception IS NULL AND NEW.clock_out_location_exception IS NULL THEN
    RETURN NEW;
  END IF;

  IF public.caregiver_can_execute_visit(NEW.agency_id, NEW.caregiver_member_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'Only the assigned caregiver may record a location exception' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $function$;

REVOKE ALL ON FUNCTION public.protect_visit_location_exception() FROM PUBLIC;
CREATE TRIGGER visit_time_entries_protect_location_exception
  BEFORE INSERT OR UPDATE OF clock_in_location_exception, clock_out_location_exception
  ON public.visit_time_entries FOR EACH ROW EXECUTE FUNCTION public.protect_visit_location_exception();
