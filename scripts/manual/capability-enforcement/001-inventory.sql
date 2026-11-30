-- Read-only counts only. Review existing plans in Feature Plans; this script grants no capability.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
WITH invalid_plans AS (
  SELECT DISTINCT care.plan_id
  FROM public.plan_capabilities care
  WHERE care.capability_key = 'care_operations'
    AND NOT EXISTS (
      SELECT 1 FROM public.plan_capabilities clients
      JOIN public.capability_catalog catalog ON catalog.key = clients.capability_key AND catalog.is_active = true
      WHERE clients.plan_id = care.plan_id AND clients.capability_key = 'client_management'
    )
)
SELECT (SELECT count(*) FROM invalid_plans) AS plans_requiring_review,
       (SELECT count(*) FROM public.agencies agency JOIN invalid_plans invalid ON invalid.plan_id = agency.plan_id) AS agencies_affected;
ROLLBACK;
