-- Managed 057: shared private client file metadata; existing objects are not moved.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='120s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$ BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL
    OR to_regprocedure('public.skill_actor_can_manage_agency(uuid)') IS NULL
    OR to_regprocedure('public.plan_actor_is_platform_staff()') IS NULL THEN
    RAISE EXCEPTION '057 requires the isolated Neon schema owner and agency authorization baseline';
  END IF;
END $guard$;
CREATE TABLE public.client_document_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id),
  patient_id uuid REFERENCES public.patients(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK(source_type IN ('client','lead','incident','contract')),
  source_record_id uuid NOT NULL,
  source_document_id text NOT NULL CHECK(length(source_document_id) BETWEEN 1 AND 2048),
  storage_bucket text NOT NULL CHECK(storage_bucket IN ('patient-documents','lead-documents')),
  storage_path text NOT NULL CHECK(length(storage_path) BETWEEN 1 AND 2048),
  file_name text NOT NULL,
  document_type text,
  size_bytes bigint CHECK(size_bytes>=0),
  uploaded_at timestamptz,
  uploaded_by uuid REFERENCES public.user_profiles(id),
  legacy_managed boolean NOT NULL DEFAULT false,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(source_type,source_record_id,source_document_id),
  UNIQUE(storage_bucket,storage_path),
  CHECK((source_type='lead' AND storage_bucket='lead-documents') OR (source_type<>'lead' AND storage_bucket='patient-documents'))
);
CREATE INDEX client_document_files_patient_page_idx ON public.client_document_files(agency_id,patient_id,uploaded_at DESC,id) WHERE removed_at IS NULL;
CREATE INDEX client_document_files_source_idx ON public.client_document_files(agency_id,patient_id,source_type,source_record_id,id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS patient_incidents_file_path_idx ON public.patient_incidents(file_path) WHERE file_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS lead_documents_file_url_lookup_idx ON public.lead_documents(file_url) WHERE file_url IS NOT NULL;
ALTER TABLE public.client_document_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_document_files FORCE ROW LEVEL SECURITY;
CREATE POLICY client_document_files_owner ON public.client_document_files TO mycaresight_schema_owner USING(true) WITH CHECK(true);
CREATE POLICY client_document_files_read ON public.client_document_files FOR SELECT TO mycaresight_app
  USING(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id));
CREATE POLICY client_document_files_insert ON public.client_document_files FOR INSERT TO mycaresight_app WITH CHECK(
  removed_at IS NULL AND NOT legacy_managed AND patient_id IS NOT NULL
  AND uploaded_by = NULLIF(current_setting('app.current_user_id',true),'')::uuid
  AND (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id))
  AND EXISTS(SELECT 1 FROM public.patients p WHERE p.id=patient_id AND p.agency_id=client_document_files.agency_id)
  AND ((source_type='client' AND source_record_id=patient_id)
    OR (source_type='contract' AND EXISTS(SELECT 1 FROM public.patient_service_contracts c WHERE c.id=source_record_id
      AND c.patient_id=client_document_files.patient_id AND c.agency_id=client_document_files.agency_id AND c.contract_type<>'weekly_hours'))));
CREATE POLICY client_document_files_remove ON public.client_document_files FOR UPDATE TO mycaresight_app
  USING(source_type IN ('client','contract') AND (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id)))
  WITH CHECK(source_type IN ('client','contract') AND (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id)));
REVOKE ALL ON public.client_document_files FROM PUBLIC,mycaresight_app,mycaresight_jobs;
GRANT SELECT,INSERT ON public.client_document_files TO mycaresight_app;
GRANT UPDATE(removed_at) ON public.client_document_files TO mycaresight_app;

-- Decode legacy metadata without dropping entries. Malformed collections abort the migration/write.
CREATE FUNCTION public.client_document_entries(value jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $body$
DECLARE decoded jsonb;
BEGIN
  IF value IS NULL OR value='null'::jsonb THEN RETURN '[]'::jsonb; END IF;
  decoded:=value;
  IF jsonb_typeof(decoded)='string' THEN decoded:=(decoded#>>'{}')::jsonb; END IF;
  IF jsonb_typeof(decoded)<>'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements(decoded) d
    WHERE jsonb_typeof(d)<>'object' OR coalesce(d->>'path','')='' OR coalesce(d->>'id','')='') THEN
    RAISE EXCEPTION 'Invalid legacy client document metadata';
  END IF;
  RETURN decoded;
EXCEPTION WHEN others THEN RAISE EXCEPTION 'Invalid legacy client document metadata';
END $body$;
CREATE FUNCTION public.client_document_date(value text) RETURNS timestamptz LANGUAGE plpgsql SET search_path=pg_catalog,public AS $body$
BEGIN RETURN value::timestamptz; EXCEPTION WHEN others THEN RETURN NULL; END $body$;
REVOKE ALL ON FUNCTION public.client_document_entries(jsonb),public.client_document_date(text) FROM PUBLIC,mycaresight_app,mycaresight_jobs;

-- These policies exist only inside this migration transaction for the backfill.
CREATE POLICY client_document_backfill_owner ON public.patients FOR SELECT TO mycaresight_schema_owner USING(true);
CREATE POLICY client_document_backfill_owner ON public.lead_documents FOR SELECT TO mycaresight_schema_owner USING(true);
INSERT INTO public.client_document_files(agency_id,patient_id,source_type,source_record_id,source_document_id,storage_bucket,storage_path,file_name,document_type,uploaded_at,size_bytes,legacy_managed)
SELECT p.agency_id,p.id,'client',p.id,d->>'id','patient-documents',d->>'path',coalesce(nullif(d->>'name',''),'Document'),nullif(d->>'document_type',''),
  public.client_document_date(d->>'uploaded_at'),CASE WHEN d->>'size' ~ '^[0-9]{1,15}$' THEN (d->>'size')::bigint ELSE NULL END,true
FROM public.patients p CROSS JOIN LATERAL jsonb_array_elements(public.client_document_entries(p.documents)) d;
INSERT INTO public.client_document_files(agency_id,patient_id,source_type,source_record_id,source_document_id,storage_bucket,storage_path,file_name,document_type,uploaded_at)
SELECT p.agency_id,p.id,'incident',i.id,i.id::text,'patient-documents',i.file_path,coalesce(nullif(i.file_name,''),'Incident report'),'Incident report',i.created_at
FROM public.patient_incidents i JOIN public.patients p ON p.id=i.patient_id WHERE coalesce(i.file_path,'')<>'';
INSERT INTO public.client_document_files(agency_id,patient_id,source_type,source_record_id,source_document_id,storage_bucket,storage_path,file_name,document_type,uploaded_at)
SELECT l.agency_id,p.id,'lead',l.id,d.id::text,'lead-documents',d.file_url,coalesce(nullif(d.file_name,''),nullif(d.document_name,''),'Lead document'),d.document_type,d.created_at
FROM public.lead_documents d JOIN public.leads l ON l.id=d.lead_id LEFT JOIN public.patients p ON p.id=l.converted_client_id AND p.agency_id=l.agency_id
WHERE l.agency_id IS NOT NULL AND coalesce(d.file_url,'')<>'';

DO $coverage$ BEGIN
  IF EXISTS(SELECT 1 FROM public.patients p CROSS JOIN LATERAL jsonb_array_elements(public.client_document_entries(p.documents)) d
    WHERE NOT EXISTS(SELECT 1 FROM public.client_document_files f WHERE f.source_type='client' AND f.source_record_id=p.id AND f.source_document_id=d->>'id' AND f.storage_path=d->>'path'))
    OR EXISTS(SELECT 1 FROM public.patient_incidents i JOIN public.patients p ON p.id=i.patient_id WHERE coalesce(i.file_path,'')<>''
      AND NOT EXISTS(SELECT 1 FROM public.client_document_files f WHERE f.source_type='incident' AND f.source_record_id=i.id AND f.storage_path=i.file_path))
    OR EXISTS(SELECT 1 FROM public.lead_documents d JOIN public.leads l ON l.id=d.lead_id WHERE l.agency_id IS NOT NULL AND coalesce(d.file_url,'')<>''
      AND NOT EXISTS(SELECT 1 FROM public.client_document_files f WHERE f.source_type='lead' AND f.source_document_id=d.id::text AND f.storage_path=d.file_url)) THEN
    RAISE EXCEPTION 'Client document backfill verification failed';
  END IF;
END $coverage$;
DROP POLICY client_document_backfill_owner ON public.patients;
DROP POLICY client_document_backfill_owner ON public.lead_documents;
-- Private trigger execution retains the verified actor's tenant scope under forced RLS.
CREATE POLICY patients_document_sync_owner ON public.patients FOR SELECT TO mycaresight_schema_owner
  USING(public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(agency_id));

-- Keep existing upload entry points working atomically. Removal of an incident/contract
-- record retains the file in the client library; explicit attachment removal is separate.
CREATE FUNCTION public.sync_client_document_files() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $body$
DECLARE scope_agency uuid; scope_patient uuid; entry jsonb; entries jsonb; actor uuid;
BEGIN
  actor:=NULLIF(current_setting('app.current_user_id',true),'')::uuid;
  IF TG_TABLE_NAME='patients' THEN
    scope_agency:=NEW.agency_id; scope_patient:=NEW.id;
  ELSIF TG_TABLE_NAME='patient_incidents' THEN
    SELECT agency_id,id INTO scope_agency,scope_patient FROM public.patients WHERE id=NEW.patient_id;
  ELSIF TG_TABLE_NAME='lead_documents' THEN
    SELECT l.agency_id,p.id INTO scope_agency,scope_patient FROM public.leads l LEFT JOIN public.patients p ON p.id=l.converted_client_id AND p.agency_id=l.agency_id WHERE l.id=CASE WHEN TG_OP='DELETE' THEN OLD.lead_id ELSE NEW.lead_id END;
  ELSE
    scope_agency:=NEW.agency_id; scope_patient:=NEW.converted_client_id;
  END IF;
  IF scope_agency IS NULL THEN
    IF TG_TABLE_NAME='patient_incidents' THEN RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501'; END IF;
    RETURN NULL;
  END IF;
  IF NOT (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(scope_agency)) THEN
    RAISE EXCEPTION 'Not authorized to change client attachment metadata' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='patients' THEN
    entries:=public.client_document_entries(NEW.documents);
    UPDATE public.client_document_files f SET removed_at=clock_timestamp() WHERE f.source_type='client' AND f.source_record_id=NEW.id AND f.legacy_managed AND f.removed_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(entries) d WHERE d->>'id'=f.source_document_id);
    FOR entry IN SELECT * FROM jsonb_array_elements(entries) LOOP
      INSERT INTO public.client_document_files(agency_id,patient_id,source_type,source_record_id,source_document_id,storage_bucket,storage_path,file_name,uploaded_at,size_bytes,uploaded_by,legacy_managed)
      VALUES(scope_agency,scope_patient,'client',NEW.id,entry->>'id','patient-documents',entry->>'path',coalesce(nullif(entry->>'name',''),'Document'),public.client_document_date(entry->>'uploaded_at'),CASE WHEN entry->>'size' ~ '^[0-9]{1,15}$' THEN (entry->>'size')::bigint ELSE NULL END,actor,true)
      ON CONFLICT(source_type,source_record_id,source_document_id) DO UPDATE SET file_name=excluded.file_name,storage_path=excluded.storage_path,removed_at=NULL;
    END LOOP;
  ELSIF TG_TABLE_NAME='patient_incidents' THEN
    IF coalesce(NEW.file_path,'')<>'' THEN
      INSERT INTO public.client_document_files(agency_id,patient_id,source_type,source_record_id,source_document_id,storage_bucket,storage_path,file_name,document_type,uploaded_at,uploaded_by)
      VALUES(scope_agency,scope_patient,'incident',NEW.id,NEW.id::text,'patient-documents',NEW.file_path,coalesce(nullif(NEW.file_name,''),'Incident report'),'Incident report',NEW.created_at,actor)
      ON CONFLICT(source_type,source_record_id,source_document_id) DO UPDATE SET file_name=excluded.file_name,storage_path=excluded.storage_path,removed_at=NULL;
    END IF;
  ELSIF TG_TABLE_NAME='lead_documents' THEN
    IF TG_OP='DELETE' THEN
      UPDATE public.client_document_files SET removed_at=clock_timestamp() WHERE source_type='lead' AND source_document_id=OLD.id::text;
    ELSE
      INSERT INTO public.client_document_files(agency_id,patient_id,source_type,source_record_id,source_document_id,storage_bucket,storage_path,file_name,document_type,uploaded_at,uploaded_by)
      VALUES(scope_agency,scope_patient,'lead',NEW.lead_id,NEW.id::text,'lead-documents',NEW.file_url,coalesce(nullif(NEW.file_name,''),nullif(NEW.document_name,''),'Lead document'),NEW.document_type,NEW.created_at,actor)
      ON CONFLICT(source_type,source_record_id,source_document_id) DO UPDATE SET file_name=excluded.file_name,storage_path=excluded.storage_path,removed_at=NULL;
    END IF;
  ELSE
    IF NEW.converted_client_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.patients WHERE id=NEW.converted_client_id AND agency_id=scope_agency) THEN
      RAISE EXCEPTION 'Invalid converted client association';
    END IF;
    UPDATE public.client_document_files SET patient_id=scope_patient WHERE source_type='lead' AND source_record_id=NEW.id AND agency_id=scope_agency;
  END IF;
  RETURN NULL;
END $body$;
REVOKE ALL ON FUNCTION public.sync_client_document_files() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER patients_sync_document_files AFTER INSERT OR UPDATE OF documents ON public.patients FOR EACH ROW EXECUTE FUNCTION public.sync_client_document_files();
CREATE TRIGGER incidents_sync_document_files AFTER INSERT OR UPDATE OF file_path,file_name ON public.patient_incidents FOR EACH ROW EXECUTE FUNCTION public.sync_client_document_files();
CREATE TRIGGER lead_documents_sync_document_files AFTER INSERT OR UPDATE OR DELETE ON public.lead_documents FOR EACH ROW EXECUTE FUNCTION public.sync_client_document_files();
CREATE TRIGGER leads_sync_client_document_files AFTER UPDATE OF converted_client_id ON public.leads FOR EACH ROW EXECUTE FUNCTION public.sync_client_document_files();

CREATE FUNCTION public.audit_client_document_files() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $body$
DECLARE actor uuid:=NULLIF(current_setting('app.current_user_id',true),'')::uuid; target public.client_document_files;
BEGIN
  IF TG_OP='DELETE' THEN target:=OLD;ELSE target:=NEW;END IF;
  IF actor IS NOT NULL THEN
    INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES(target.agency_id,'client_document_files',target.id,CASE WHEN TG_OP='DELETE' THEN 'DELETE' WHEN TG_OP='INSERT' THEN 'CREATE' ELSE 'UPDATE' END,actor,jsonb_build_object('operation','document_metadata_change','source',target.source_type));
  END IF;
  RETURN NULL;
END $body$;
REVOKE ALL ON FUNCTION public.audit_client_document_files() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER client_document_files_audit AFTER INSERT OR UPDATE OR DELETE ON public.client_document_files FOR EACH ROW EXECUTE FUNCTION public.audit_client_document_files();

-- Incident metadata previously relied on callers alone. Scope every direct query,
-- including the old bridge, to the parent client's active agency managers/staff.
ALTER TABLE public.patient_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.patient_incidents FORCE ROW LEVEL SECURITY;
CREATE POLICY patient_incidents_client_scope ON public.patient_incidents TO mycaresight_app
  USING(EXISTS(SELECT 1 FROM public.patients p WHERE p.id=patient_id AND (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(p.agency_id))))
  WITH CHECK(EXISTS(SELECT 1 FROM public.patients p WHERE p.id=patient_id AND (public.plan_actor_is_platform_staff() OR public.skill_actor_can_manage_agency(p.agency_id))));
CREATE FUNCTION public.audit_client_incident_changes() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $body$
DECLARE actor uuid:=NULLIF(current_setting('app.current_user_id',true),'')::uuid; resource uuid; client uuid; tenant uuid;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'Verified actor required for incident changes'; END IF;
  IF TG_OP='DELETE' THEN resource:=OLD.id;client:=OLD.patient_id;ELSE resource:=NEW.id;client:=NEW.patient_id;END IF;
  SELECT agency_id INTO tenant FROM public.patients WHERE id=client;
  IF tenant IS NULL THEN RAISE EXCEPTION 'Not authorized';END IF;
  INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES(tenant,'patient_incidents',resource,CASE WHEN TG_OP='DELETE' THEN 'DELETE' WHEN TG_OP='INSERT' THEN 'CREATE' ELSE 'UPDATE' END,actor,jsonb_build_object('operation','incident_metadata_change'));
  RETURN NULL;
END $body$;
REVOKE ALL ON FUNCTION public.audit_client_incident_changes() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER patient_incidents_document_audit AFTER INSERT OR UPDATE OR DELETE ON public.patient_incidents FOR EACH ROW EXECUTE FUNCTION public.audit_client_incident_changes();
