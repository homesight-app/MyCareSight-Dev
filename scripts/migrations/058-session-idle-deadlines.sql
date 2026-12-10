-- Preserve existing 45-minute deadlines; new runtime sessions use the configured limit.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path = pg_catalog, public;
DO $guard$ BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '058 requires the isolated Neon schema owner';
  END IF;
END $guard$;

ALTER TABLE public.auth_sessions ADD COLUMN idle_expires_at timestamptz;
UPDATE public.auth_sessions
SET idle_expires_at = LEAST(expires_at, last_seen_at + interval '45 minutes');
ALTER TABLE public.auth_sessions
  ALTER COLUMN idle_expires_at SET NOT NULL,
  ALTER COLUMN idle_expires_at SET DEFAULT (now() + interval '45 minutes');

-- Compatibility with a still-running previous application instance. An old
-- activity write gets the previous 45-minute policy, never a resurrected session.
CREATE FUNCTION public.guard_session_idle_deadline() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND
    (NEW.last_seen_at > OLD.last_seen_at OR NEW.idle_expires_at > OLD.idle_expires_at) THEN
    IF OLD.revoked_at IS NOT NULL OR OLD.expires_at <= now() OR OLD.idle_expires_at <= now() THEN
      RAISE EXCEPTION 'An ended session cannot be renewed' USING ERRCODE = '23514';
    END IF;
    IF NEW.last_seen_at > OLD.last_seen_at AND NEW.idle_expires_at IS NOT DISTINCT FROM OLD.idle_expires_at THEN
      NEW.idle_expires_at := NEW.last_seen_at + interval '45 minutes';
    END IF;
  END IF;
  NEW.idle_expires_at := LEAST(NEW.idle_expires_at, NEW.expires_at);
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.guard_session_idle_deadline() FROM PUBLIC, mycaresight_app;
CREATE TRIGGER auth_session_idle_deadline
  BEFORE INSERT OR UPDATE OF last_seen_at, expires_at, idle_expires_at ON public.auth_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_session_idle_deadline();
