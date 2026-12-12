SELECT
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.patient_addresses'::regclass AND c.conname='foundation_address_patient'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patients'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_address_patient,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.patients_representatives'::regclass AND c.conname='foundation_representative_patient'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patients'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['patient_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['id']::text[]) AS foundation_representative_patient,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.patient_service_contracts'::regclass AND c.conname='foundation_contract_patient'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patients'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_contract_patient,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.patient_service_contracts'::regclass AND c.conname='foundation_contract_billing'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.billing_codes'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['billing_code_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['id']::text[]) AS foundation_contract_billing,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_series'::regclass AND c.conname='foundation_series_patient'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patients'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_series_patient,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_series'::regclass AND c.conname='foundation_series_caregiver'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.caregiver_members'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','primary_caregiver_member_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_series_caregiver,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_series'::regclass AND c.conname='foundation_series_contract'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patient_service_contracts'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','contract_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','id']::text[]) AS foundation_series_contract,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.scheduled_visits'::regclass AND c.conname='foundation_visit_patient'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patients'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_visit_patient,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.scheduled_visits'::regclass AND c.conname='foundation_visit_caregiver'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.caregiver_members'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','caregiver_member_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_visit_caregiver,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.scheduled_visits'::regclass AND c.conname='foundation_visit_contract'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patient_service_contracts'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','contract_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','id']::text[]) AS foundation_visit_contract,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.scheduled_visits'::regclass AND c.conname='foundation_visit_series'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.visit_series'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','visit_series_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','id']::text[]) AS foundation_visit_series,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.scheduled_visits'::regclass AND c.conname='foundation_visit_address'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patient_addresses'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','patient_address_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','id']::text[]) AS foundation_visit_address,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.scheduled_visit_tasks'::regclass AND c.conname='foundation_visit_task_visit'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.scheduled_visits'::regclass AND c.confdeltype='c'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','scheduled_visit_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_visit_task_visit,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.patient_care_plan_tasks'::regclass AND c.conname='foundation_plan_task_patient'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patients'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_plan_task_patient,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.patient_care_plan_tasks'::regclass AND c.conname='foundation_plan_task_catalog'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.task_catalog'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['task_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['id']::text[]) AS foundation_plan_task_catalog,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.scheduled_visit_tasks'::regclass AND c.conname='foundation_visit_task_catalog'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.task_catalog'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['task_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['id']::text[]) AS foundation_visit_task_catalog,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_time_entries'::regclass AND c.conname='foundation_entry_visit'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.scheduled_visits'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','scheduled_visit_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','id']::text[]) AS foundation_entry_visit,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_time_entries'::regclass AND c.conname='foundation_entry_caregiver'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.caregiver_members'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','caregiver_member_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_entry_caregiver,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_approvals'::regclass AND c.conname='foundation_approval_entry'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.visit_time_entries'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','scheduled_visit_id','visit_time_entry_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','scheduled_visit_id','id']::text[]) AS foundation_approval_entry,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_approvals'::regclass AND c.conname='foundation_approval_caregiver'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.caregiver_members'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','caregiver_member_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_approval_caregiver,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_financials'::regclass AND c.conname='foundation_financial_entry'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.visit_time_entries'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','scheduled_visit_id','visit_time_entry_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','scheduled_visit_id','id']::text[]) AS foundation_financial_entry,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_financials'::regclass AND c.conname='foundation_financial_approval'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.visit_approvals'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','scheduled_visit_id','visit_time_entry_id','visit_approval_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','scheduled_visit_id','visit_time_entry_id','id']::text[]) AS foundation_financial_approval,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_financials'::regclass AND c.conname='foundation_financial_contract'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.patient_service_contracts'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','contract_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','patient_id','id']::text[]) AS foundation_financial_contract,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_financials'::regclass AND c.conname='foundation_financial_caregiver'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.caregiver_members'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','caregiver_member_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_financial_caregiver,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_corrections'::regclass AND c.conname='foundation_correction_visit'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.scheduled_visits'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','scheduled_visit_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_correction_visit,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_corrections'::regclass AND c.conname='foundation_correction_previous_caregiver'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.caregiver_members'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','previous_caregiver_member_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_correction_previous_caregiver,
EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.visit_corrections'::regclass AND c.conname='foundation_correction_current_caregiver'
 AND c.contype='f' AND c.convalidated AND c.confupdtype='a' AND c.confmatchtype='s' AND NOT c.condeferrable AND c.confrelid='public.caregiver_members'::regclass AND c.confdeltype='a'
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum)=ARRAY['agency_id','corrected_caregiver_member_id']::text[]
 AND (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(c.confkey) WITH ORDINALITY k(attnum,n) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum)=ARRAY['agency_id','id']::text[]) AS foundation_correction_current_caregiver;
