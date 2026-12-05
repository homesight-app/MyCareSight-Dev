-- Additive indexes only. The normal managed runner owns the transaction and receipt.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF current_user<>'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '056 requires the isolated Neon schema owner';
  END IF;
END $guard$;
CREATE INDEX leads_report_created_idx ON public.leads(lead_type,created_at,id);
CREATE INDEX leads_report_signed_idx ON public.leads(signed_date DESC NULLS LAST,id DESC)
  WHERE lead_type='agency' AND stage='signed';
CREATE INDEX leads_converted_agency_page_idx ON public.leads(converted_agency_id,created_at DESC,id DESC)
  WHERE lead_type='agency';
CREATE INDEX caregiver_directory_agency_status_idx ON public.caregiver_members(agency_id,status,id);
