-- Aggregate counts only. Run through the generated, target-bound READ ONLY wrapper.
SELECT 'foundation_address_patient' AS check_name,count(*)::bigint AS failures FROM public.patient_addresses child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patients parent WHERE parent.agency_id=child.agency_id AND parent.id=child.patient_id)
UNION ALL
SELECT 'foundation_representative_patient' AS check_name,count(*)::bigint AS failures FROM public.patients_representatives child
 WHERE child.patient_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patients parent WHERE parent.id=child.patient_id)
UNION ALL
SELECT 'foundation_contract_patient' AS check_name,count(*)::bigint AS failures FROM public.patient_service_contracts child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patients parent WHERE parent.agency_id=child.agency_id AND parent.id=child.patient_id)
UNION ALL
SELECT 'foundation_contract_billing' AS check_name,count(*)::bigint AS failures FROM public.patient_service_contracts child
 WHERE child.billing_code_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.billing_codes parent WHERE parent.id=child.billing_code_id)
UNION ALL
SELECT 'foundation_series_patient' AS check_name,count(*)::bigint AS failures FROM public.visit_series child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patients parent WHERE parent.agency_id=child.agency_id AND parent.id=child.patient_id)
UNION ALL
SELECT 'foundation_series_caregiver' AS check_name,count(*)::bigint AS failures FROM public.visit_series child
 WHERE child.agency_id IS NOT NULL AND child.primary_caregiver_member_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.caregiver_members parent WHERE parent.agency_id=child.agency_id AND parent.id=child.primary_caregiver_member_id)
UNION ALL
SELECT 'foundation_series_contract' AS check_name,count(*)::bigint AS failures FROM public.visit_series child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.contract_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patient_service_contracts parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.id=child.contract_id)
UNION ALL
SELECT 'foundation_visit_patient' AS check_name,count(*)::bigint AS failures FROM public.scheduled_visits child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patients parent WHERE parent.agency_id=child.agency_id AND parent.id=child.patient_id)
UNION ALL
SELECT 'foundation_visit_caregiver' AS check_name,count(*)::bigint AS failures FROM public.scheduled_visits child
 WHERE child.agency_id IS NOT NULL AND child.caregiver_member_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.caregiver_members parent WHERE parent.agency_id=child.agency_id AND parent.id=child.caregiver_member_id)
UNION ALL
SELECT 'foundation_visit_contract' AS check_name,count(*)::bigint AS failures FROM public.scheduled_visits child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.contract_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patient_service_contracts parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.id=child.contract_id)
UNION ALL
SELECT 'foundation_visit_series' AS check_name,count(*)::bigint AS failures FROM public.scheduled_visits child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.visit_series_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.visit_series parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.id=child.visit_series_id)
UNION ALL
SELECT 'foundation_visit_address' AS check_name,count(*)::bigint AS failures FROM public.scheduled_visits child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.patient_address_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patient_addresses parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.id=child.patient_address_id)
UNION ALL
SELECT 'foundation_visit_task_visit' AS check_name,count(*)::bigint AS failures FROM public.scheduled_visit_tasks child
 WHERE child.agency_id IS NOT NULL AND child.scheduled_visit_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.scheduled_visits parent WHERE parent.agency_id=child.agency_id AND parent.id=child.scheduled_visit_id)
UNION ALL
SELECT 'foundation_plan_task_patient' AS check_name,count(*)::bigint AS failures FROM public.patient_care_plan_tasks child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patients parent WHERE parent.agency_id=child.agency_id AND parent.id=child.patient_id)
UNION ALL
SELECT 'foundation_plan_task_catalog' AS check_name,count(*)::bigint AS failures FROM public.patient_care_plan_tasks child
 WHERE child.task_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.task_catalog parent WHERE parent.id=child.task_id)
UNION ALL
SELECT 'foundation_visit_task_catalog' AS check_name,count(*)::bigint AS failures FROM public.scheduled_visit_tasks child
 WHERE child.task_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.task_catalog parent WHERE parent.id=child.task_id)
UNION ALL
SELECT 'foundation_entry_visit' AS check_name,count(*)::bigint AS failures FROM public.visit_time_entries child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.scheduled_visit_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.scheduled_visits parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.id=child.scheduled_visit_id)
UNION ALL
SELECT 'foundation_entry_caregiver' AS check_name,count(*)::bigint AS failures FROM public.visit_time_entries child
 WHERE child.agency_id IS NOT NULL AND child.caregiver_member_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.caregiver_members parent WHERE parent.agency_id=child.agency_id AND parent.id=child.caregiver_member_id)
UNION ALL
SELECT 'foundation_approval_entry' AS check_name,count(*)::bigint AS failures FROM public.visit_approvals child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.scheduled_visit_id IS NOT NULL AND child.visit_time_entry_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.visit_time_entries parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.scheduled_visit_id=child.scheduled_visit_id AND parent.id=child.visit_time_entry_id)
UNION ALL
SELECT 'foundation_approval_caregiver' AS check_name,count(*)::bigint AS failures FROM public.visit_approvals child
 WHERE child.agency_id IS NOT NULL AND child.caregiver_member_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.caregiver_members parent WHERE parent.agency_id=child.agency_id AND parent.id=child.caregiver_member_id)
UNION ALL
SELECT 'foundation_financial_entry' AS check_name,count(*)::bigint AS failures FROM public.visit_financials child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.scheduled_visit_id IS NOT NULL AND child.visit_time_entry_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.visit_time_entries parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.scheduled_visit_id=child.scheduled_visit_id AND parent.id=child.visit_time_entry_id)
UNION ALL
SELECT 'foundation_financial_approval' AS check_name,count(*)::bigint AS failures FROM public.visit_financials child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.scheduled_visit_id IS NOT NULL AND child.visit_time_entry_id IS NOT NULL AND child.visit_approval_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.visit_approvals parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.scheduled_visit_id=child.scheduled_visit_id AND parent.visit_time_entry_id=child.visit_time_entry_id AND parent.id=child.visit_approval_id)
UNION ALL
SELECT 'foundation_financial_contract' AS check_name,count(*)::bigint AS failures FROM public.visit_financials child
 WHERE child.agency_id IS NOT NULL AND child.patient_id IS NOT NULL AND child.contract_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.patient_service_contracts parent WHERE parent.agency_id=child.agency_id AND parent.patient_id=child.patient_id AND parent.id=child.contract_id)
UNION ALL
SELECT 'foundation_financial_caregiver' AS check_name,count(*)::bigint AS failures FROM public.visit_financials child
 WHERE child.agency_id IS NOT NULL AND child.caregiver_member_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.caregiver_members parent WHERE parent.agency_id=child.agency_id AND parent.id=child.caregiver_member_id)
UNION ALL
SELECT 'foundation_correction_visit' AS check_name,count(*)::bigint AS failures FROM public.visit_corrections child
 WHERE child.agency_id IS NOT NULL AND child.scheduled_visit_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.scheduled_visits parent WHERE parent.agency_id=child.agency_id AND parent.id=child.scheduled_visit_id)
UNION ALL
SELECT 'foundation_correction_previous_caregiver',count(*)::bigint FROM public.visit_corrections child
 WHERE child.agency_id IS NOT NULL AND child.previous_caregiver_member_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.caregiver_members parent
   WHERE parent.agency_id=child.agency_id AND parent.id=child.previous_caregiver_member_id)
UNION ALL
SELECT 'foundation_correction_current_caregiver',count(*)::bigint FROM public.visit_corrections child
 WHERE child.agency_id IS NOT NULL AND child.corrected_caregiver_member_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.caregiver_members parent
   WHERE parent.agency_id=child.agency_id AND parent.id=child.corrected_caregiver_member_id)
UNION ALL
SELECT 'duplicate_primary_address',count(*)::bigint FROM (SELECT patient_id FROM public.patient_addresses WHERE is_primary GROUP BY patient_id HAVING count(*)>1) duplicates
UNION ALL
SELECT 'invalid_contract_domain',count(*)::bigint FROM public.patient_service_contracts WHERE (end_date<effective_date) OR bill_rate<0 OR bill_rate>1000000 OR weekly_hours_limit<0 OR weekly_hours_limit>168 OR mileage_bill_rate_per_mile<0 OR mileage_bill_rate_per_mile>1000000 OR service_type NOT IN ('skilled','non_skilled') OR bill_unit_type NOT IN ('hour','visit','15_min_unit') OR status NOT IN ('active','inactive','scheduled')
UNION ALL
SELECT 'invalid_series_domain',count(*)::bigint FROM public.visit_series WHERE repeat_end<repeat_start OR end_day_offset NOT BETWEEN 0 AND 7 OR service_type NOT IN ('skilled','non_skilled')
UNION ALL
SELECT 'invalid_plan_task_domain',count(*)::bigint FROM public.patient_care_plan_tasks WHERE day_of_week NOT BETWEEN 1 AND 7 OR times_per_day<0 OR service_type NOT IN ('skilled','non_skilled') OR schedule_type NOT IN ('never','always','as_needed','specific_times')
UNION ALL
SELECT 'orphan_visit_note',count(*)::bigint FROM public.internal_notes note WHERE subject_type='visit' AND NOT EXISTS(SELECT 1 FROM public.scheduled_visits v WHERE v.agency_id=note.agency_id AND v.id=note.subject_id)
ORDER BY check_name;
