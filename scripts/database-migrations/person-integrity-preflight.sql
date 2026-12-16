-- READ ONLY, aggregate-only diagnostic. Select the intended Neon branch first.
-- This creates no receipts and performs no repair. 065 performs locked checks.
BEGIN READ ONLY;
WITH grouped AS (
  SELECT agency_id,lower(btrim(email)) email,array_agg(id) ids,
    count(*) n,count(DISTINCT user_profile_id) linked_accounts
  FROM public.agency_key_staff WHERE status='active' AND nullif(btrim(email),'') IS NOT NULL
  GROUP BY agency_id,lower(btrim(email))
), candidates AS (
  SELECT g.*,ARRAY(SELECT id FROM public.user_profiles p WHERE p.agency_id=g.agency_id
    AND lower(btrim(p.email))=g.email AND p.role IN('company_owner','care_coordinator','staff_member')) accounts
  FROM grouped g
), planned AS (
  SELECT c.* FROM candidates c WHERE n>1 OR (cardinality(accounts)>0 AND EXISTS(
    SELECT 1 FROM public.agency_key_staff s WHERE s.id=ANY(c.ids) AND s.user_profile_id IS NULL))
)
SELECT current_database() database_name,current_setting('neon.branch_id',true) connected_branch_id,
  (SELECT count(*)::integer FROM (
    SELECT agency_id,user_profile_id FROM public.agency_key_staff WHERE status='active' AND user_profile_id IS NOT NULL
    GROUP BY agency_id,user_profile_id HAVING count(*)>1
      AND (count(DISTINCT nullif(lower(btrim(email)),''))<>1 OR bool_or(nullif(btrim(email),'') IS NULL))
  ) ambiguous_links) conflicting_linked_contact_groups,
  count(*)::integer candidate_groups,count(*) FILTER(WHERE n>1)::integer duplicate_contact_groups,
  count(*) FILTER(WHERE cardinality(accounts)>0)::integer existing_account_matches,
  count(*) FILTER(WHERE linked_accounts>1 OR cardinality(accounts)>1 OR EXISTS(
    SELECT 1 FROM public.agency_key_staff s WHERE s.id=ANY(planned.ids) AND s.user_profile_id IS NOT NULL
      AND s.user_profile_id IS DISTINCT FROM planned.accounts[1]))::integer conflicting_account_groups,
  count(*) FILTER(WHERE EXISTS(SELECT 1 FROM public.agency_key_staff s WHERE s.id=ANY(planned.ids)
    AND (s.date_of_birth IS NOT NULL OR s.date_of_hire IS NOT NULL OR s.ssn_encrypted IS NOT NULL
      OR s.ssn_last4 IS NOT NULL OR s.ssn_key_id IS NOT NULL OR nullif(s.home_address_street,'') IS NOT NULL
      OR nullif(s.home_address_city,'') IS NOT NULL OR nullif(s.home_address_state,'') IS NOT NULL OR nullif(s.home_address_zip,'') IS NOT NULL)))::integer private_detail_groups,
  count(*) FILTER(WHERE (SELECT count(DISTINCT lower(regexp_replace(btrim(v),'\s+',' ','g')))>1
    FROM (SELECT full_legal_name v FROM public.agency_key_staff WHERE id=ANY(planned.ids)
      UNION ALL SELECT full_name FROM public.user_profiles WHERE id=planned.accounts[1]) n WHERE nullif(btrim(v),'') IS NOT NULL))::integer conflicting_name_groups,
  count(*) FILTER(WHERE (SELECT count(DISTINCT regexp_replace(regexp_replace(v,'[^0-9]','','g'),'^1([0-9]{10})$','\1'))>1
    FROM (SELECT telephone v FROM public.agency_key_staff WHERE id=ANY(planned.ids)
      UNION ALL SELECT phone FROM public.user_profiles WHERE id=planned.accounts[1]) n WHERE nullif(btrim(v),'') IS NOT NULL))::integer conflicting_phone_groups,
  count(*) FILTER(WHERE EXISTS(SELECT f.key FROM public.agency_key_staff s CROSS JOIN LATERAL jsonb_each(to_jsonb(s)) f
    WHERE s.id=ANY(planned.ids) AND f.key IN('ownership_percentage','is_licensed','license_type','professional_license_number','employment_type')
      AND f.value NOT IN('null'::jsonb,'""'::jsonb) GROUP BY f.key HAVING count(DISTINCT f.value)>1))::integer conflicting_other_groups
FROM planned;
COMMIT;
