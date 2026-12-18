SELECT
  EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = to_regclass('public.schedule_assignment_requests_visit_status')
      AND indrelid = 'public.schedule_assignment_requests'::regclass AND indisvalid AND indisready
      AND pg_get_indexdef(indexrelid) LIKE '%USING btree (schedule_id, status)'
  ) AS assignment_request_visit_status_index,
  EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = to_regclass('public.schedule_unassignment_requests_visit_status')
      AND indrelid = 'public.schedule_unassignment_requests'::regclass AND indisvalid AND indisready
      AND pg_get_indexdef(indexrelid) LIKE '%USING btree (schedule_id, status)'
  ) AS unassignment_request_visit_status_index;
