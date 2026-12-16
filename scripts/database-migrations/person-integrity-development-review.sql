-- READ ONLY: Development duplicate-contact review. No repairs or ledger writes.
-- Outputs resource IDs, counts, anonymous name-variant numbers and presence flags.
-- Inspect actual identities only in the authorized database/application; do not
-- paste names, emails, dates, addresses, identifiers or ciphertext into chat.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
DO $target$
BEGIN
  IF current_setting('neon.branch_id', true) IS DISTINCT FROM 'br-orange-king-ak6x0qwa' THEN
    RAISE EXCEPTION 'Select the verified regular Development branch before this review';
  END IF;
END $target$;

WITH contacts AS (
  SELECT id AS contact_id, agency_id,
    min(id::text) OVER same_email AS duplicate_group_id,
    count(*) OVER same_email AS contacts_in_group,
    row_number() OVER (PARTITION BY agency_id, lower(btrim(email)) ORDER BY id) AS contact_number,
    CASE WHEN nullif(btrim(full_legal_name), '') IS NULL THEN NULL ELSE
      dense_rank() OVER (
        PARTITION BY agency_id, lower(btrim(email))
        ORDER BY nullif(lower(regexp_replace(btrim(full_legal_name), '\s+', ' ', 'g')), '') NULLS LAST
      ) END AS name_variant,
    user_profile_id IS NOT NULL AS linked_to_account,
    date_of_birth IS NOT NULL AS has_birth_date,
    date_of_hire IS NOT NULL AS has_hire_date,
    (ssn_encrypted IS NOT NULL OR ssn_last4 IS NOT NULL OR ssn_key_id IS NOT NULL) AS has_private_identifier,
    (nullif(home_address_street, '') IS NOT NULL OR nullif(home_address_city, '') IS NOT NULL
      OR nullif(home_address_state, '') IS NOT NULL OR nullif(home_address_zip, '') IS NOT NULL) AS has_home_address
  FROM public.agency_key_staff
  WHERE status = 'active' AND nullif(btrim(email), '') IS NOT NULL
  WINDOW same_email AS (PARTITION BY agency_id, lower(btrim(email)))
), duplicates AS (
  SELECT *, count(*) OVER () AS total_duplicate_contacts
  FROM contacts WHERE contacts_in_group > 1
)
SELECT current_database() AS database_name,
  current_setting('neon.branch_id', true) AS connected_branch_id,
  agency_id, duplicate_group_id, contact_id, contacts_in_group,
  name_variant, linked_to_account, has_birth_date, has_hire_date,
  has_private_identifier, has_home_address,
  total_duplicate_contacts,
  (total_duplicate_contacts > 200 OR contacts_in_group > 100) AS review_may_be_truncated
FROM duplicates
WHERE contact_number <= 100
ORDER BY agency_id, duplicate_group_id, contact_id
LIMIT 200;
COMMIT;
