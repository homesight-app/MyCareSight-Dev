SELECT EXISTS (
  SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
  WHERE i.indrelid='public.visit_time_entries'::regclass
    AND c.relname='visit_time_entries_payroll_worked_start_idx'
    AND i.indisvalid AND i.indisready AND i.indpred IS NOT NULL
    AND pg_get_indexdef(i.indexrelid) LIKE '%agency_id, caregiver_member_id, COALESCE(adjusted_start_time, clock_in_time), scheduled_visit_id%'
) AS indexed_worked_time;
