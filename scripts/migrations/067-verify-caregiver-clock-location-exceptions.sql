SELECT
  EXISTS (
    SELECT 1 FROM pg_class WHERE oid = 'public.visit_time_entries'::regclass
      AND relowner = 'mycaresight_schema_owner'::regrole AND relrowsecurity AND relforcerowsecurity
  ) AS secured_time_entries,
  (SELECT count(*) = 2 FROM pg_attribute WHERE attrelid = 'public.visit_time_entries'::regclass
    AND attname IN ('clock_in_location_exception', 'clock_out_location_exception')
    AND atttypid = 'text'::regtype AND NOT attnotnull AND NOT attisdropped) AS exception_columns,
  (SELECT count(*) = 2 FROM pg_constraint WHERE conrelid = 'public.visit_time_entries'::regclass
    AND conname IN ('visit_clock_in_location_exception_check', 'visit_clock_out_location_exception_check')
    AND contype = 'c' AND convalidated) AS exception_constraints,
  (SELECT count(*) = 2 FROM pg_trigger WHERE tgrelid = 'public.visit_time_entries'::regclass
    AND tgname IN ('visit_time_entries_protect_caregiver_evidence', 'visit_time_entries_protect_location_exception')
    AND tgenabled IN ('O', 'A')) AS evidence_triggers,
  has_column_privilege('mycaresight_app', 'public.visit_time_entries', 'clock_in_location_exception', 'SELECT')
    AND has_column_privilege('mycaresight_app', 'public.visit_time_entries', 'clock_in_location_exception', 'INSERT')
    AND has_column_privilege('mycaresight_app', 'public.visit_time_entries', 'clock_in_location_exception', 'UPDATE')
    AND has_column_privilege('mycaresight_app', 'public.visit_time_entries', 'clock_out_location_exception', 'SELECT')
    AND has_column_privilege('mycaresight_app', 'public.visit_time_entries', 'clock_out_location_exception', 'UPDATE')
    AS application_access;
