-- Managed 054: the runner owns the transaction, verifier and ledger.
-- Authentication metadata only; token purpose is separate from password reset.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL OR current_user<>'mycaresight_schema_owner'
     OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mycaresight_app' AND NOT rolsuper AND NOT rolbypassrls)
     OR pg_has_role('mycaresight_app',current_user,'MEMBER')
     OR pg_has_role('mycaresight_jobs',current_user,'MEMBER') THEN
    RAISE EXCEPTION '054 requires the isolated Neon schema owner and restricted application role';
  END IF;
  IF to_regclass('public.auth_sessions') IS NULL OR to_regclass('public.password_reset_tokens') IS NULL
     OR to_regclass('public.user_profiles_email_lower_unique') IS NULL
     OR to_regprocedure('public.revoke_auth_sessions_after_identity_change()') IS NULL THEN
    RAISE EXCEPTION '054 requires the verified session and unique-login-email baseline';
  END IF;
  IF to_regclass('public.user_email_change_requests') IS NOT NULL THEN RAISE EXCEPTION '054 email-change storage already exists'; END IF;
END $guard$;

CREATE TABLE public.user_email_change_requests(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.user_profiles(id),
  requested_by uuid NOT NULL REFERENCES public.user_profiles(id),
  expected_email text NOT NULL,
  requested_email text NOT NULL CHECK(requested_email=lower(btrim(requested_email)) AND length(requested_email)<=254),
  expected_role text NOT NULL,
  expected_agency_id uuid,
  target_security_hash text NOT NULL CHECK(length(target_security_hash)=64),
  actor_security_hash text NOT NULL CHECK(length(actor_security_hash)=64),
  token_hash text NOT NULL UNIQUE CHECK(length(token_hash)=64),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  delivered_at timestamptz,
  used_at timestamptz,
  cancelled_at timestamptz,
  CHECK(expires_at>created_at),
  CHECK(expected_email<>requested_email)
);
CREATE INDEX user_email_change_requests_user_idx ON public.user_email_change_requests(user_id)
  WHERE used_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX user_email_change_requests_expiry_idx ON public.user_email_change_requests(expires_at);
CREATE INDEX user_email_change_requests_actor_idx ON public.user_email_change_requests(requested_by)
  WHERE used_at IS NULL AND cancelled_at IS NULL;
-- Match the existing auth_sessions/password_reset_tokens boundary: application-only
-- authentication storage, never a browser/domain query or jobs-role capability.
REVOKE ALL ON public.user_email_change_requests FROM PUBLIC,mycaresight_jobs,mycaresight_app;
GRANT SELECT,INSERT ON public.user_email_change_requests TO mycaresight_app;
GRANT UPDATE(delivered_at,used_at,cancelled_at) ON public.user_email_change_requests TO mycaresight_app;

ALTER TABLE public.auth_rate_limit_events DROP CONSTRAINT auth_rate_limit_events_scope_check;
ALTER TABLE public.auth_rate_limit_events ADD CONSTRAINT auth_rate_limit_events_scope_check CHECK(scope IN (
  'login_account','login_ip','reset_account','reset_ip','credential_change_actor','email_change_target','email_change_confirm'
));

-- A security change invalidates pending links permanently, including a later
-- deactivation/reactivation or role reversal. The consumed link is marked used
-- before its verified email UPDATE, all within the same application transaction.
CREATE FUNCTION public.cancel_email_changes_after_security_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $body$
DECLARE first_user uuid; second_user uuid;
BEGIN
  IF TG_TABLE_NAME='user_profiles' THEN
    IF NEW.email IS NOT DISTINCT FROM OLD.email AND NEW.password_hash IS NOT DISTINCT FROM OLD.password_hash
      AND NEW.role IS NOT DISTINCT FROM OLD.role AND NEW.agency_id IS NOT DISTINCT FROM OLD.agency_id
      AND NEW.is_active IS NOT DISTINCT FROM OLD.is_active THEN RETURN NEW; END IF;
    first_user:=NEW.id;
  ELSE
    IF TG_OP='UPDATE' AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
      AND NEW.agency_id IS NOT DISTINCT FROM OLD.agency_id AND NEW.role IS NOT DISTINCT FROM OLD.role
      AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
    IF TG_OP<>'INSERT' THEN first_user:=OLD.user_id; END IF;
    IF TG_OP<>'DELETE' THEN second_user:=NEW.user_id; END IF;
  END IF;
  UPDATE public.user_email_change_requests SET cancelled_at=clock_timestamp()
    WHERE used_at IS NULL AND cancelled_at IS NULL
      AND (user_id IN (first_user,second_user) OR requested_by IN (first_user,second_user));
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION public.cancel_email_changes_after_security_change() FROM PUBLIC,mycaresight_app,mycaresight_jobs;
CREATE TRIGGER user_profiles_cancel_email_changes AFTER UPDATE OF email,password_hash,role,agency_id,is_active
  ON public.user_profiles FOR EACH ROW EXECUTE FUNCTION public.cancel_email_changes_after_security_change();
CREATE TRIGGER memberships_cancel_email_changes AFTER INSERT OR DELETE OR UPDATE OF user_id,agency_id,role,status
  ON public.user_agency_roles FOR EACH ROW EXECUTE FUNCTION public.cancel_email_changes_after_security_change();
