SELECT
  EXISTS(SELECT 1 FROM pg_index WHERE indexrelid='public.foundation_one_primary_address'::regclass
    AND indrelid='public.patient_addresses'::regclass AND indisunique AND indisvalid
    AND pg_get_expr(indpred,indrelid)='is_primary'
    AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(indkey::smallint[]) WITH ORDINALITY k(attnum,n)
      JOIN pg_attribute a ON a.attrelid=indrelid AND a.attnum=k.attnum)=ARRAY['patient_id']) AS primary_address_unique,
  (SELECT count(*)=3 FROM pg_constraint WHERE contype='c' AND convalidated
    AND ((conrelid='public.patient_service_contracts'::regclass AND conname='foundation_contract_domain')
      OR (conrelid='public.visit_series'::regclass AND conname='foundation_series_domain')
      OR (conrelid='public.patient_care_plan_tasks'::regclass AND conname='foundation_plan_task_domain'))) AS validated_domains,
  (SELECT count(*)=9 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname IN ('foundation_representative_page','foundation_audit_agency_page',
      'foundation_audit_actor_page','foundation_availability_member','foundation_plan_task_page',
      'foundation_visit_contract','foundation_series_contract','foundation_visit_address','foundation_note_visit')
      AND i.indisvalid AND i.indisready) AS targeted_read_indexes,
  NOT EXISTS(SELECT 1 FROM (VALUES
    ('foundation_contract_domain','70251fb2dd50010fc59304d140822239'),
    ('foundation_plan_task_domain','e7c630d0553014288154d15d3ab1c594'),
    ('foundation_series_domain','a3c22aea8f1b2bc1860266b7e24947a3')
  ) expected(name,definition_hash) LEFT JOIN pg_constraint c ON c.conname=expected.name
    AND c.connamespace='public'::regnamespace AND c.contype='c'
    WHERE c.oid IS NULL OR NOT c.convalidated
      OR md5(regexp_replace(pg_get_expr(c.conbin,c.conrelid),'[[:space:]]','','g')) IS DISTINCT FROM expected.definition_hash) AS exact_domain_definitions,
  NOT EXISTS(SELECT 1 FROM (VALUES
    ('foundation_representative_page','patients_representatives',ARRAY['patient_id','display_order','id'],ARRAY[0,0,0],''),
    ('foundation_audit_agency_page','audit_log',ARRAY['agency_id','created_at','id'],ARRAY[0,3,3],''),
    ('foundation_audit_actor_page','audit_log',ARRAY['performed_by_user_id','created_at','id'],ARRAY[0,3,3],''),
    ('foundation_availability_member','caregiver_availability_slots',ARRAY['caregiver_member_id','created_at','id'],ARRAY[0,0,0],''),
    ('foundation_plan_task_page','patient_care_plan_tasks',ARRAY['agency_id','patient_id','service_type','day_of_week','display_order','id'],ARRAY[0,0,0,0,0,0],''),
    ('foundation_visit_contract','scheduled_visits',ARRAY['contract_id'],ARRAY[0],'(contract_idISNOTNULL)'),
    ('foundation_series_contract','visit_series',ARRAY['contract_id'],ARRAY[0],'(contract_idISNOTNULL)'),
    ('foundation_visit_address','scheduled_visits',ARRAY['patient_address_id'],ARRAY[0],'(patient_address_idISNOTNULL)'),
    ('foundation_note_visit','internal_notes',ARRAY['agency_id','care_visit_id'],ARRAY[0,0],'(care_visit_idISNOTNULL)')
  ) expected(name,table_name,columns,ordering,predicate)
    LEFT JOIN pg_class ix ON ix.relnamespace='public'::regnamespace AND ix.relname=expected.name
    LEFT JOIN pg_index i ON i.indexrelid=ix.oid
    LEFT JOIN pg_am method ON method.oid=ix.relam
    WHERE i.indexrelid IS NULL OR NOT i.indisvalid OR NOT i.indisready OR i.indisunique OR method.amname<>'btree'
      OR i.indrelid<>('public.'||expected.table_name)::regclass OR i.indnkeyatts<>cardinality(expected.columns)
      OR i.indnatts<>i.indnkeyatts
      OR ARRAY(SELECT a.attname::text FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum,n)
        JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum ORDER BY k.n)<>expected.columns
      OR ARRAY(SELECT unnest(i.indoption::smallint[])::integer)<>expected.ordering
      OR coalesce(regexp_replace(pg_get_expr(i.indpred,i.indrelid),'[[:space:]]','','g'),'')<>expected.predicate
  ) AS exact_read_index_definitions;
