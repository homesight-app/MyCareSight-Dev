SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL
    OR to_regprocedure('public.sync_user_agency_role()') IS NULL THEN
    RAISE EXCEPTION '064 requires the isolated Neon owner and existing membership synchronization';
  END IF;
  IF to_regprocedure('public.change_person_credential(uuid,uuid,uuid,uuid,text,text,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION '064 found an existing credential routine; review before replacing it';
  END IF;
END $guard$;

-- Invoker permissions and existing identity/membership triggers remain in force.
-- Retain the historical signature; names/email are never identity authority.
CREATE FUNCTION public.change_person_credential(
  requested_agency uuid, target_user uuid, supplied_admin uuid, supplied_coordinator uuid,
  requested_role text, supplied_first_name text, supplied_last_name text, supplied_email text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $function$
DECLARE
  actor_id uuid:=nullif(current_setting('app.current_user_id',true),'')::uuid;
  actor public.user_profiles%ROWTYPE;
  person public.user_profiles%ROWTYPE;
  next_record uuid;
  next_status text;
BEGIN
  IF requested_role NOT IN ('company_owner','care_coordinator') OR requested_role IS NULL
    OR target_user IS NULL OR requested_agency IS NULL OR target_user=actor_id THEN
    RAISE EXCEPTION 'Credential change is not permitted' USING ERRCODE='42501';
  END IF;
  -- Same lock ordering as the consolidated editor; avoid reciprocal-edit deadlocks.
  PERFORM id FROM public.user_profiles WHERE id IN(actor_id,target_user) ORDER BY id FOR UPDATE;
  SELECT * INTO actor FROM public.user_profiles WHERE id=actor_id AND is_active;
  IF actor.id IS NULL OR actor.role NOT IN ('admin','company_owner')
    OR (actor.role='company_owner' AND (actor.agency_id IS DISTINCT FROM requested_agency OR NOT EXISTS(
      SELECT 1 FROM public.user_agency_roles WHERE user_id=actor.id AND agency_id=requested_agency
        AND role='company_owner' AND status='active'))) THEN
    RAISE EXCEPTION 'Credential change is not permitted' USING ERRCODE='42501';
  END IF;
  SELECT * INTO person FROM public.user_profiles WHERE id=target_user AND agency_id=requested_agency
    AND role IN('company_owner','care_coordinator');
  IF person.id IS NULL THEN
    RAISE EXCEPTION 'Agency account was not found' USING ERRCODE='42501';
  END IF;
  IF supplied_admin IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.agency_admins
    WHERE id=supplied_admin AND user_id=target_user AND agency_id=requested_agency) THEN
    RAISE EXCEPTION 'Agency role record was not found' USING ERRCODE='42501';
  END IF;
  IF supplied_coordinator IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.care_coordinators
    WHERE id=supplied_coordinator AND user_id=target_user AND agency_id=requested_agency) THEN
    RAISE EXCEPTION 'Agency role record was not found' USING ERRCODE='42501';
  END IF;
  IF person.role=requested_role THEN RETURN NULL; END IF;
  IF person.is_active AND (NOT EXISTS(SELECT 1 FROM public.user_agency_roles
      WHERE user_id=target_user AND agency_id=requested_agency AND role=person.role AND status='active')
    OR (person.role='company_owner' AND NOT EXISTS(SELECT 1 FROM public.agency_admins
      WHERE user_id=target_user AND agency_id=requested_agency AND status='active'))
    OR (person.role='care_coordinator' AND NOT EXISTS(SELECT 1 FROM public.care_coordinators
      WHERE user_id=target_user AND agency_id=requested_agency AND status='active'))) THEN
    RAISE EXCEPTION 'Agency account membership requires review' USING ERRCODE='42501';
  END IF;
  next_status:=CASE WHEN person.is_active THEN 'active' ELSE 'inactive' END;
  UPDATE public.agency_admins SET status='inactive',updated_at=now()
    WHERE user_id=target_user AND agency_id=requested_agency AND status IS DISTINCT FROM 'inactive';
  UPDATE public.care_coordinators SET status='inactive',updated_at=now()
    WHERE user_id=target_user AND agency_id=requested_agency AND status IS DISTINCT FROM 'inactive';
  UPDATE public.user_profiles SET role=requested_role,updated_at=now()
    WHERE id=target_user AND agency_id=requested_agency;
  IF requested_role='company_owner' THEN
    SELECT id INTO next_record FROM public.agency_admins WHERE user_id=target_user
      AND agency_id=requested_agency ORDER BY created_at,id LIMIT 1 FOR UPDATE;
    IF next_record IS NULL THEN
      INSERT INTO public.agency_admins(user_id,company_owner_id,agency_id,contact_name,contact_email,contact_phone,status)
        VALUES(target_user,target_user,requested_agency,person.full_name,person.email,person.phone,next_status)
        RETURNING id INTO next_record;
    ELSE
      UPDATE public.agency_admins SET status=next_status,contact_name=person.full_name,
        contact_email=person.email,contact_phone=person.phone,updated_at=now() WHERE id=next_record;
    END IF;
    UPDATE public.agencies SET agency_admin_ids=ARRAY(SELECT DISTINCT u FROM
      unnest(coalesce(agency_admin_ids,'{}'::uuid[])||ARRAY[target_user]) u),updated_at=now() WHERE id=requested_agency;
  ELSE
    SELECT id INTO next_record FROM public.care_coordinators WHERE user_id=target_user
      AND agency_id=requested_agency ORDER BY created_at,id LIMIT 1 FOR UPDATE;
    IF next_record IS NULL THEN
      INSERT INTO public.care_coordinators(user_id,agency_id,first_name,last_name,email,status)
        VALUES(target_user,requested_agency,split_part(coalesce(person.full_name,''),' ',1),
          btrim(substr(coalesce(person.full_name,''),length(split_part(coalesce(person.full_name,''),' ',1))+1)),person.email,next_status)
        RETURNING id INTO next_record;
    ELSE
      UPDATE public.care_coordinators SET status=next_status,updated_at=now() WHERE id=next_record;
    END IF;
    UPDATE public.agencies SET agency_admin_ids=array_remove(coalesce(agency_admin_ids,'{}'::uuid[]),target_user),updated_at=now()
      WHERE id=requested_agency;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.user_agency_roles WHERE user_id=target_user
    AND agency_id=requested_agency AND role=requested_role AND status=next_status) THEN
    RAISE EXCEPTION 'Agency role change was not recorded';
  END IF;
  UPDATE public.auth_sessions SET revoked_at=coalesce(revoked_at,now()),
    revoke_reason=coalesce(revoke_reason,'credential_changed') WHERE user_id=target_user AND revoked_at IS NULL;
  INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES(requested_agency,'user_profiles',target_user,'CHANGE_CREDENTIAL',actor.id,
      jsonb_build_object('from_credential',person.role,'to_credential',requested_role));
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION public.change_person_credential(uuid,uuid,uuid,uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.change_person_credential(uuid,uuid,uuid,uuid,text,text,text,text) TO mycaresight_app;
