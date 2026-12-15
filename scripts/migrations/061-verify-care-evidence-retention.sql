SELECT
  NOT EXISTS(SELECT 1 FROM pg_constraint WHERE contype='f' AND confdeltype IN ('c','n')
    AND conrelid IN ('public.visit_time_entries'::regclass,'public.visit_approvals'::regclass,
      'public.visit_financials'::regclass,'public.visit_corrections'::regclass)) AS no_destructive_evidence_cascades,
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.internal_notes'::regclass
    AND conname='foundation_note_visit' AND contype='f' AND convalidated
    AND confrelid='public.scheduled_visits'::regclass AND confdeltype='a') AS retained_visit_notes,
  (SELECT count(*)=4 FROM pg_trigger WHERE tgrelid IN ('public.visit_time_entries'::regclass,
    'public.visit_approvals'::regclass,'public.visit_financials'::regclass,'public.visit_corrections'::regclass)
    AND tgname='care_evidence_delete_guard' AND tgenabled='A'
    AND tgfoid='public.protect_care_evidence()'::regprocedure AND tgtype=11) AS retained_evidence_rows,
  (SELECT count(*)=6 FROM pg_trigger WHERE tgrelid IN ('public.visit_time_entries'::regclass,
    'public.visit_approvals'::regclass,'public.visit_financials'::regclass,'public.visit_corrections'::regclass,
    'public.scheduled_visits'::regclass,'public.scheduled_visit_tasks'::regclass)
    AND tgname='care_evidence_truncate_guard' AND tgenabled='A'
    AND tgfoid='public.protect_care_evidence()'::regprocedure AND tgtype=34) AS truncate_guards,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.scheduled_visits'::regclass
    AND tgname='executed_visit_delete_guard' AND tgenabled='A' AND tgtype=11
    AND tgfoid='public.protect_executed_visit_deletion()'::regprocedure) AS historical_visit_guard,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.scheduled_visit_tasks'::regclass
    AND tgname='completed_visit_task_delete_guard' AND tgenabled='A' AND tgtype=11
    AND tgfoid='public.protect_completed_visit_task()'::regprocedure) AS completed_task_guard,
  NOT EXISTS(SELECT 1 FROM unnest(ARRAY['mycaresight_app','mycaresight_jobs']) r(role_name)
    CROSS JOIN unnest(ARRAY['public.scheduled_visits','public.scheduled_visit_tasks','public.visit_time_entries',
      'public.visit_approvals','public.visit_financials','public.visit_corrections']) t(table_name)
    WHERE has_table_privilege(r.role_name,t.table_name,'TRUNCATE')) AS no_runtime_truncate,
  NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid IN ('public.protect_care_evidence()'::regprocedure,
    'public.protect_executed_visit_deletion()'::regprocedure,'public.protect_completed_visit_task()'::regprocedure)
    AND (prosecdef OR has_function_privilege('mycaresight_app',oid,'EXECUTE')
      OR has_function_privilege('mycaresight_jobs',oid,'EXECUTE'))) AS invoker_trigger_only,
  -- Whitespace-normalized source fingerprints detect weakened trigger/helper bodies.
  NOT EXISTS(SELECT 1 FROM (VALUES
    ('public.protect_care_evidence()','2375a141f071a91f647a91d0f7947f9f','v'),
    ('public.protect_completed_visit_task()','5a0b7a70eaf27d4ee01360b5088418af','v'),
    ('public.protect_executed_visit_deletion()','d91b7a4f051a0a7cf8009da3eb9adcb5','v')
  ) expected(signature,body_hash,volatility) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature)
    WHERE p.oid IS NULL OR p.prosecdef OR p.proowner<>'mycaresight_schema_owner'::regrole
      OR p.provolatile::text<>expected.volatility OR NOT coalesce(p.proconfig @> ARRAY['search_path=pg_catalog, public'],false)
      OR md5(regexp_replace(p.prosrc,'[[:space:]]','','g')) IS DISTINCT FROM expected.body_hash) AS retention_function_definitions,
  EXISTS(SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
    WHERE a.attrelid='public.internal_notes'::regclass AND a.attname='care_visit_id' AND a.attgenerated='s'
      AND a.atttypid='uuid'::regtype AND md5(regexp_replace(pg_get_expr(d.adbin,d.adrelid),'[[:space:]]','','g'))='8f41e533953f7b99febc62750bf72648') AS generated_visit_subject,
  EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.internal_notes'::regclass AND c.conname='foundation_note_visit'
    AND c.contype='f' AND c.convalidated AND c.confrelid='public.scheduled_visits'::regclass
    AND c.confdeltype='a' AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable
    AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','care_visit_id']::text[]
    AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n)
      JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS visit_note_tenant_key;
