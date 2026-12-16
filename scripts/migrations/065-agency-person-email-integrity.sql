SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '065 requires the isolated Neon schema owner';
  END IF;
END $guard$;
LOCK TABLE public.agency_key_staff,public.user_profiles,public.agency_admins,public.care_coordinators IN SHARE ROW EXCLUSIVE MODE;
CREATE INDEX agency_person_account_email_lookup ON public.user_profiles(agency_id,lower(btrim(email)));

-- Reconcile only unambiguous active contacts in the same agency. Never delete a
-- source row, move credentials, or copy ciphertext bound to another record ID.
CREATE TEMP TABLE person_contact_repair ON COMMIT DROP AS
WITH grouped AS (
  SELECT s.agency_id,lower(btrim(s.email)) AS email,
    array_agg(s.id ORDER BY (s.user_profile_id IS NOT NULL) DESC,s.created_at,s.id) AS ids,
    count(DISTINCT s.user_profile_id) AS linked_accounts
  FROM public.agency_key_staff s
  WHERE s.status='active' AND nullif(btrim(s.email),'') IS NOT NULL
  GROUP BY s.agency_id,lower(btrim(s.email))
), candidates AS (
  SELECT g.*,ARRAY(SELECT p.id FROM public.user_profiles p WHERE p.agency_id=g.agency_id
      AND lower(btrim(p.email))=g.email AND p.role IN('company_owner','care_coordinator','staff_member')) AS accounts
  FROM grouped g
)
SELECT * FROM candidates c WHERE cardinality(ids)>1 OR (cardinality(accounts)>0 AND EXISTS(
  SELECT 1 FROM public.agency_key_staff s WHERE s.id=ANY(c.ids) AND s.user_profile_id IS NULL));

DO $repair$
DECLARE
  candidate record;
  canonical public.agency_key_staff%ROWTYPE;
  account public.user_profiles%ROWTYPE;
  merged public.agency_key_staff%ROWTYPE;
  roles text[];
  conflict_count integer:=0;
  has_conflict boolean;
  source_id uuid;
BEGIN
  -- Complete preflight before changing any records. Emit aggregate counts only.
  SELECT count(*)::integer INTO conflict_count FROM (
    SELECT agency_id,user_profile_id FROM public.agency_key_staff
    WHERE status='active' AND user_profile_id IS NOT NULL
    GROUP BY agency_id,user_profile_id HAVING count(*)>1
      AND (count(DISTINCT nullif(lower(btrim(email)),''))<>1 OR bool_or(nullif(btrim(email),'') IS NULL))
  ) ambiguous_links;
  IF conflict_count>0 THEN
    RAISE EXCEPTION '065 requires reviewed person reconciliation; conflicting linked-contact groups: %',conflict_count;
  END IF;
  FOR candidate IN SELECT * FROM person_contact_repair LOOP
    SELECT * INTO canonical FROM public.agency_key_staff WHERE id=candidate.ids[1];
    SELECT * INTO account FROM public.user_profiles WHERE id=candidate.accounts[1];
    has_conflict:=candidate.linked_accounts>1 OR cardinality(candidate.accounts)>1;
    has_conflict:=has_conflict OR EXISTS(SELECT 1 FROM public.agency_key_staff s WHERE s.id=ANY(candidate.ids)
      AND s.user_profile_id IS NOT NULL AND s.user_profile_id IS DISTINCT FROM account.id);
    -- An email match is insufficient when identities or private fields disagree.
    has_conflict:=has_conflict OR (SELECT count(DISTINCT lower(regexp_replace(btrim(v),'\s+',' ','g')))>1
      FROM (SELECT full_legal_name AS v FROM public.agency_key_staff WHERE id=ANY(candidate.ids)
        UNION ALL SELECT account.full_name) n WHERE nullif(btrim(v),'') IS NOT NULL);
    has_conflict:=has_conflict OR (SELECT count(DISTINCT regexp_replace(regexp_replace(v,'[^0-9]','','g'),'^1([0-9]{10})$','\1'))>1
      FROM (SELECT telephone AS v FROM public.agency_key_staff WHERE id=ANY(candidate.ids)
        UNION ALL SELECT account.phone) n WHERE nullif(btrim(v),'') IS NOT NULL);
    has_conflict:=has_conflict OR EXISTS(SELECT 1 FROM public.agency_key_staff s WHERE s.id=ANY(candidate.ids)
      AND (s.date_of_birth IS NOT NULL OR s.date_of_hire IS NOT NULL OR s.ssn_encrypted IS NOT NULL
        OR s.ssn_last4 IS NOT NULL OR s.ssn_key_id IS NOT NULL OR nullif(s.home_address_street,'') IS NOT NULL
        OR nullif(s.home_address_city,'') IS NOT NULL OR nullif(s.home_address_state,'') IS NOT NULL OR nullif(s.home_address_zip,'') IS NOT NULL));
    has_conflict:=has_conflict OR EXISTS(SELECT f.key FROM public.agency_key_staff s
      CROSS JOIN LATERAL jsonb_each(to_jsonb(s)) f WHERE s.id=ANY(candidate.ids)
      AND f.key IN('ownership_percentage','is_licensed','license_type','professional_license_number','employment_type')
      AND f.value NOT IN('null'::jsonb,'""'::jsonb) GROUP BY f.key HAVING count(DISTINCT f.value)>1);
    IF has_conflict THEN conflict_count:=conflict_count+1; END IF;
  END LOOP;
  IF conflict_count>0 THEN
    RAISE EXCEPTION '065 requires reviewed person reconciliation; conflicting contact groups: %',conflict_count;
  END IF;
  FOR candidate IN SELECT * FROM person_contact_repair LOOP
    SELECT * INTO canonical FROM public.agency_key_staff WHERE id=candidate.ids[1];
    SELECT * INTO account FROM public.user_profiles WHERE id=candidate.accounts[1];
    SELECT * INTO merged FROM jsonb_populate_record(NULL::public.agency_key_staff,(SELECT jsonb_object_agg(key,value)
      FROM(SELECT DISTINCT f.key,f.value FROM public.agency_key_staff s CROSS JOIN LATERAL jsonb_each(to_jsonb(s)) f
        WHERE s.id=ANY(candidate.ids) AND f.key IN('full_legal_name','telephone','ownership_percentage','is_licensed','license_type','professional_license_number','employment_type')
          AND f.value NOT IN('null'::jsonb,'""'::jsonb)) fields));
    SELECT coalesce(array_agg(DISTINCT role ORDER BY role) FILTER(WHERE nullif(role,'') IS NOT NULL),'{}'::text[]) INTO roles
      FROM public.agency_key_staff s CROSS JOIN LATERAL unnest(s.officer_roles||ARRAY[s.officer_role]) role WHERE s.id=ANY(candidate.ids);
    UPDATE public.agency_key_staff SET full_legal_name=coalesce(nullif(account.full_name,''),canonical.full_legal_name,merged.full_legal_name),
      telephone=coalesce(nullif(account.phone,''),nullif(canonical.telephone,''),merged.telephone),email=candidate.email,
      user_profile_id=coalesce(account.id,canonical.user_profile_id),officer_roles=roles,
      officer_role=coalesce(nullif(canonical.officer_role,''),roles[1],''),
      ownership_percentage=merged.ownership_percentage,is_licensed=merged.is_licensed,license_type=merged.license_type,
      professional_license_number=merged.professional_license_number,employment_type=merged.employment_type,updated_at=now()
      WHERE id=canonical.id;
    IF account.id IS NOT NULL AND nullif(account.phone,'') IS NULL AND nullif(merged.telephone,'') IS NOT NULL THEN
      UPDATE public.user_profiles SET phone=merged.telephone,updated_at=now() WHERE id=account.id;
    END IF;
    INSERT INTO public.audit_log(agency_id,table_name,record_id,action,details)
      VALUES(candidate.agency_id,'agency_key_staff',canonical.id,'RECONCILE_PERSON_CONTACT',
        jsonb_build_object('operation','agency_person_email_repair','source_ids',to_jsonb(candidate.ids),'account_id',account.id));
    FOREACH source_id IN ARRAY candidate.ids LOOP
      IF source_id<>canonical.id THEN
        UPDATE public.agency_key_staff SET status='inactive',updated_at=now() WHERE id=source_id;
        INSERT INTO public.audit_log(agency_id,table_name,record_id,action,details)
          VALUES(candidate.agency_id,'agency_key_staff',source_id,'ARCHIVE_DUPLICATE_CONTACT',
            jsonb_build_object('operation','agency_person_email_repair','canonical_id',canonical.id));
      END IF;
    END LOOP;
  END LOOP;
END $repair$;

CREATE UNIQUE INDEX agency_person_active_email_unique ON public.agency_key_staff(agency_id,lower(btrim(email)))
  WHERE status='active' AND nullif(btrim(email),'') IS NOT NULL;
CREATE UNIQUE INDEX agency_person_active_account_unique ON public.agency_key_staff(agency_id,user_profile_id)
  WHERE status='active' AND user_profile_id IS NOT NULL;

CREATE FUNCTION public.guard_agency_person_email() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $function$
DECLARE normalized text;
BEGIN
  IF TG_TABLE_NAME='agency_key_staff' THEN
    IF NEW.status<>'active' THEN RETURN NEW; END IF;
    normalized:=nullif(lower(btrim(NEW.email)),'');
    IF normalized IS NULL THEN RETURN NEW; END IF;
    -- Lock the same key in contact and account writes, including concurrent Add.
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.agency_id::text||':person-email:'||normalized,0));
    IF EXISTS(SELECT 1 FROM public.user_profiles p WHERE p.agency_id=NEW.agency_id
      AND lower(btrim(p.email))=normalized AND p.role IN('company_owner','care_coordinator','staff_member')
      AND p.id IS DISTINCT FROM NEW.user_profile_id) THEN
      RAISE EXCEPTION 'PERSON_EMAIL_ALREADY_EXISTS' USING ERRCODE='23505';
    END IF;
  ELSE
    IF NEW.agency_id IS NULL OR NEW.role NOT IN('company_owner','care_coordinator','staff_member') THEN RETURN NEW; END IF;
    normalized:=nullif(lower(btrim(NEW.email)),'');
    IF normalized IS NULL THEN RETURN NEW; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.agency_id::text||':person-email:'||normalized,0));
    IF EXISTS(SELECT 1 FROM public.agency_key_staff s WHERE s.agency_id=NEW.agency_id AND s.status='active'
      AND lower(btrim(s.email))=normalized AND s.user_profile_id IS DISTINCT FROM NEW.id) THEN
      RAISE EXCEPTION 'PERSON_EMAIL_ALREADY_EXISTS' USING ERRCODE='23505';
    END IF;
  END IF;
  RETURN NEW;
END $function$;
REVOKE ALL ON FUNCTION public.guard_agency_person_email() FROM PUBLIC,mycaresight_app;
CREATE TRIGGER agency_person_contact_email_guard BEFORE INSERT OR UPDATE OF agency_id,email,user_profile_id,status
  ON public.agency_key_staff FOR EACH ROW EXECUTE FUNCTION public.guard_agency_person_email();
CREATE TRIGGER agency_person_account_email_guard BEFORE INSERT OR UPDATE OF agency_id,email,role
  ON public.user_profiles FOR EACH ROW EXECUTE FUNCTION public.guard_agency_person_email();
