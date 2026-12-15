-- Row/evidence/audit equality is asserted under complete visibility inside 059a.
-- 060 then establishes the durable, validated parent FK in the same runner batch.
SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mycaresight_schema_owner'
    AND NOT rolsuper AND NOT rolbypassrls) AS isolated_owner,
  NOT EXISTS(SELECT 1 FROM pg_policy WHERE polname IN
    ('uat_orphan_repair_read','uat_orphan_repair_delete','uat_orphan_repair_audit')) AS temporary_access_removed,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.audit_log'::regclass
    AND tgname='audit_history_append_only' AND tgenabled='A') AS append_only_audit_retained;
