SELECT current_user='mycaresight_schema_owner' AS isolated_owner,
  (SELECT count(*)=4 AND bool_and(i.indisvalid AND i.indisready AND NOT i.indisunique)
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND (
      (c.relname='leads_report_created_idx' AND i.indrelid='public.leads'::regclass
        AND pg_get_indexdef(c.oid) LIKE '%(lead_type, created_at, id)%') OR
      (c.relname='leads_report_signed_idx' AND i.indrelid='public.leads'::regclass
        AND pg_get_indexdef(c.oid) LIKE '%(signed_date DESC NULLS LAST, id DESC)%'
        AND pg_get_expr(i.indpred,i.indrelid) LIKE '%lead_type%agency%stage%signed%') OR
      (c.relname='leads_converted_agency_page_idx' AND i.indrelid='public.leads'::regclass
        AND pg_get_indexdef(c.oid) LIKE '%(converted_agency_id, created_at DESC, id DESC)%'
        AND pg_get_expr(i.indpred,i.indrelid) LIKE '%lead_type%agency%') OR
      (c.relname='caregiver_directory_agency_status_idx' AND i.indrelid='public.caregiver_members'::regclass
        AND pg_get_indexdef(c.oid) LIKE '%(agency_id, status, id)%')
    )) AS read_indexes_valid;
