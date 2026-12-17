-- READ ONLY: Production preservation review. No repair or ledger writes.
-- Outputs resource IDs, field names, counts and presence/conflict flags only.
-- Private values, names, emails and encrypted identifiers are never returned.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
DO $target$
BEGIN
  IF current_database() <> 'neondb'
    OR current_setting('neon.branch_id', true) IS DISTINCT FROM 'br-raspy-sound-akbjvszs' THEN
    RAISE EXCEPTION 'Select the verified Production database before this read-only review';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'Use the existing authorized read-all database operator for complete review counts';
  END IF;
END $target$;

WITH duplicate_groups AS (
  SELECT agency_id, lower(btrim(email)) AS normalized_email,
    min(id::text) AS duplicate_group_id, count(*) AS contact_count
  FROM public.agency_key_staff
  WHERE status = 'active' AND nullif(btrim(email), '') IS NOT NULL
  GROUP BY agency_id, lower(btrim(email)) HAVING count(*) > 1
), groups AS (
  SELECT *, count(*) OVER () AS total_duplicate_groups
  FROM duplicate_groups ORDER BY agency_id, duplicate_group_id LIMIT 50
), field_counts AS (
  SELECT g.agency_id, g.duplicate_group_id, f.key AS field_name,
    count(DISTINCT f.value) AS value_count
  FROM groups g JOIN public.agency_key_staff s
    ON s.agency_id = g.agency_id AND lower(btrim(s.email)) = g.normalized_email AND s.status = 'active'
  CROSS JOIN LATERAL jsonb_each(to_jsonb(s)) f
  WHERE f.key IN (
    'ownership_percentage', 'is_licensed', 'license_type', 'professional_license_number', 'employment_type',
    'date_of_birth', 'date_of_hire', 'home_address_street', 'home_address_city', 'home_address_state', 'home_address_zip'
  ) AND f.value NOT IN ('null'::jsonb, '""'::jsonb)
  GROUP BY g.agency_id, g.duplicate_group_id, f.key
)
SELECT current_database() AS database_name,
  current_setting('neon.branch_id', true) AS connected_branch_id,
  g.agency_id, g.duplicate_group_id, g.contact_count, g.total_duplicate_groups,
  (g.total_duplicate_groups > 50 OR g.contact_count > 100) AS report_may_be_truncated,
  (SELECT count(*) FROM public.user_profiles p WHERE p.agency_id = g.agency_id
    AND lower(btrim(p.email)) = g.normalized_email
    AND p.role IN ('company_owner', 'care_coordinator', 'staff_member')) AS account_match_count,
  ARRAY(SELECT p.id FROM public.user_profiles p WHERE p.agency_id = g.agency_id
    AND lower(btrim(p.email)) = g.normalized_email
    AND p.role IN ('company_owner', 'care_coordinator', 'staff_member') ORDER BY p.id LIMIT 2) AS matching_account_ids,
  ARRAY(SELECT f.field_name FROM field_counts f WHERE f.agency_id = g.agency_id
    AND f.duplicate_group_id = g.duplicate_group_id AND f.value_count > 1
    AND f.field_name IN ('ownership_percentage', 'is_licensed', 'license_type', 'professional_license_number', 'employment_type')
    ORDER BY f.field_name) AS conflicting_other_fields,
  ARRAY(SELECT f.field_name FROM field_counts f WHERE f.agency_id = g.agency_id
    AND f.duplicate_group_id = g.duplicate_group_id
    AND f.field_name IN ('date_of_birth', 'date_of_hire', 'home_address_street', 'home_address_city', 'home_address_state', 'home_address_zip')
    ORDER BY f.field_name) AS populated_private_fields,
  ARRAY(SELECT f.field_name FROM field_counts f WHERE f.agency_id = g.agency_id
    AND f.duplicate_group_id = g.duplicate_group_id AND f.value_count > 1
    AND f.field_name IN ('date_of_birth', 'date_of_hire', 'home_address_street', 'home_address_city', 'home_address_state', 'home_address_zip')
    ORDER BY f.field_name) AS private_fields_with_multiple_values,
  EXISTS(SELECT 1 FROM public.agency_key_staff s WHERE s.agency_id = g.agency_id AND s.status = 'active'
    AND lower(btrim(s.email)) = g.normalized_email
    AND (s.ssn_encrypted IS NOT NULL OR s.ssn_last4 IS NOT NULL OR s.ssn_key_id IS NOT NULL)) AS private_identifier_review_required,
  (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'contact_id', c.id, 'linked_account_id', c.user_profile_id,
      'private_fields_present', ARRAY(SELECT f.key FROM jsonb_each(to_jsonb(c)) f
        WHERE f.key IN ('date_of_birth', 'date_of_hire', 'ssn_encrypted', 'ssn_last4', 'ssn_key_id',
          'home_address_street', 'home_address_city', 'home_address_state', 'home_address_zip')
          AND f.value NOT IN ('null'::jsonb, '""'::jsonb) ORDER BY f.key)
    ) ORDER BY c.id), '[]'::jsonb)
    FROM (SELECT s.id, s.user_profile_id, s.date_of_birth, s.date_of_hire,
      s.ssn_encrypted, s.ssn_last4, s.ssn_key_id, s.home_address_street, s.home_address_city,
      s.home_address_state, s.home_address_zip
      FROM public.agency_key_staff s WHERE s.agency_id = g.agency_id AND s.status = 'active'
        AND lower(btrim(s.email)) = g.normalized_email ORDER BY s.id LIMIT 100) c
  ) AS contacts
FROM groups g ORDER BY g.agency_id, g.duplicate_group_id;
COMMIT;
