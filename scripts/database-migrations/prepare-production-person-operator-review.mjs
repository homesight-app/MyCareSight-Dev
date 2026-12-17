// Offline SQL preparation only. Results are for private operator review in Neon.
// Never opens a connection, reads secrets, or saves actual Production results.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export function buildProductionPersonOperatorReview() {
  const source = readFileSync(resolve(root, 'scripts/database-migrations/person-integrity-production-preservation-review.sql'), 'utf8')
  const start = source.indexOf('WITH duplicate_groups AS (')
  if (start < 0 || !source.includes('BEGIN READ ONLY;') || !source.includes('br-raspy-sound-akbjvszs')
    || !/COMMIT;\s*$/.test(source)) throw new Error('Shared Production review boundary changed; inspect before preparing.')
  const query = source.slice(start).replace(/;\s*COMMIT;\s*$/, '')
  const header = source.slice(source.indexOf('BEGIN READ ONLY;'), start)
  return `-- PRIVATE OPERATOR REVIEW ONLY: actual contact/login names, emails, phones,
-- officer roles and ownership/licensing/employment values will appear in Neon.
-- Keep results in the authorized Production workflow. Do not paste/export them
-- into chat, GitHub, CI, local fixtures or logs. Private DOB/address/government-identifier
-- values, passwords, sessions and ciphertext are NEVER returned.
-- This is READ ONLY and performs no consolidation, deactivation or deletion.
${header}
WITH preservation AS (${query}), operator_rows AS (
  SELECT r.database_name, r.connected_branch_id, r.agency_id,
    to_jsonb(a)->>'name' AS agency_name, r.duplicate_group_id,
    r.contact_count, r.total_duplicate_groups, r.report_may_be_truncated AS base_truncated,
    s.id AS contact_id, s.full_legal_name AS contact_name, s.email AS contact_email,
    s.telephone AS contact_phone, s.status AS contact_status,
    coalesce(to_jsonb(s)->'officer_roles', '[]'::jsonb) AS officer_roles,
    to_jsonb(s)->>'officer_role' AS primary_officer_role,
    jsonb_build_object(
      'ownership_percentage', to_jsonb(s)->'ownership_percentage',
      'is_licensed', to_jsonb(s)->'is_licensed',
      'license_type', to_jsonb(s)->'license_type',
      'professional_license_number', to_jsonb(s)->'professional_license_number',
      'employment_type', to_jsonb(s)->'employment_type'
    ) AS business_fields_for_local_review,
    s.user_profile_id AS linked_account_id,
    linked.full_name AS linked_login_name, linked.email AS linked_login_email,
    linked.role AS linked_login_role, to_jsonb(linked)->'is_active' AS linked_login_active,
    CASE WHEN s.user_profile_id IS NOT NULL AND linked.id IS NULL THEN 'REVIEW_INVALID_ACCOUNT_LINK'
      WHEN linked.id IS NOT NULL THEN 'CONTACT_LINKED_TO_LOGIN'
      WHEN r.account_match_count > 0 THEN 'CONTACT_WITH_EMAIL_MATCH_TO_LOGIN'
      ELSE 'CONTACT_WITHOUT_LOGIN' END AS record_kind,
    r.account_match_count,
    ARRAY(SELECT to_jsonb(p) FROM (
      SELECT p.id AS account_id, p.full_name AS login_name, p.email AS login_email,
        p.role AS login_role, to_jsonb(p)->'is_active' AS login_active
      FROM public.user_profiles p WHERE p.agency_id = r.agency_id
        AND p.id = ANY(r.matching_account_ids) ORDER BY p.id LIMIT 2
    ) p) AS matching_login_accounts,
    c->'private_fields_present' AS private_fields_present,
    r.conflicting_other_fields, r.populated_private_fields,
    r.private_fields_with_multiple_values, r.private_identifier_review_required,
    CASE WHEN cardinality(r.conflicting_other_fields) > 0 THEN 'RESOLVE_BUSINESS_FIELD_CONFLICT'
      WHEN cardinality(r.private_fields_with_multiple_values) > 0 THEN 'RESOLVE_PRIVATE_FIELD_CONFLICT'
      WHEN r.private_identifier_review_required THEN 'REVIEW_ENCRYPTED_IDENTIFIER_THROUGH_AUTHORIZED_EDITOR'
      ELSE 'COMPARE_AND_SELECT_SURVIVING_CONTACT' END AS review_step
  FROM preservation r CROSS JOIN LATERAL jsonb_array_elements(r.contacts) c
  JOIN public.agency_key_staff s ON s.id = (c->>'contact_id')::uuid AND s.agency_id = r.agency_id
  LEFT JOIN public.agencies a ON a.id = r.agency_id
  LEFT JOIN public.user_profiles linked ON linked.id = s.user_profile_id AND linked.agency_id = r.agency_id
)
SELECT operator_rows.*, count(*) OVER () AS total_visible_contact_rows,
  (base_truncated OR count(*) OVER () > 200) AS report_may_be_truncated
FROM operator_rows ORDER BY agency_id, duplicate_group_id, contact_id LIMIT 200;
COMMIT;
`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('This offline helper takes no credentials or arguments.')
    const sql = buildProductionPersonOperatorReview()
    const directory = resolve(root, 'node_modules/.cache')
    const output = resolve(directory, 'person-integrity-production-operator-review.sql')
    mkdirSync(directory, { recursive: true })
    if (existsSync(output)) {
      if (readFileSync(output, 'utf8') !== sql) throw new Error('A different operator report exists; retain/move it before generating again.')
    } else writeFileSync(output, sql, { encoding: 'utf8', flag: 'wx' })
    console.log('Prepared ignored person-integrity-production-operator-review.sql. No connection or SQL execution. Results contain contact identity: review privately in Neon; do not share them.')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
