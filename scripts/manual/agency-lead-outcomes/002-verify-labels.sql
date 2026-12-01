-- Read-only aggregate verification using the same authorized maintenance role.
-- RLS filtering raises an error rather than reporting incomplete counts.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL row_security = off;
SELECT count(*) FILTER (WHERE is_won AND NOT is_lost) AS signed_stages_visible,
  count(*) FILTER (WHERE is_lost AND NOT is_won) AS not_signed_stages_visible,
  count(*) FILTER (WHERE (is_won AND (key IS DISTINCT FROM 'closed_signed' OR label IS DISTINCT FROM 'Closed – Signed'))
    OR (is_lost AND (key IS DISTINCT FROM 'closed_not_signed' OR label IS DISTINCT FROM 'Closed – Not Signed'))) AS stages_needing_update,
  count(*) FILTER (WHERE (is_won AND is_lost) OR (is_entry AND (is_won OR is_lost))) AS ambiguous_stages,
  (SELECT count(*) FROM public.leads WHERE lead_type = 'patient' AND stage IN ('closed_won', 'closed_lost')) AS legacy_lead_codes,
  (SELECT count(*) FROM public.leads lead WHERE lead.lead_type = 'patient' AND lead.stage IN ('closed_signed', 'closed_not_signed')
    AND NOT EXISTS (SELECT 1 FROM public.agency_lead_stages stage WHERE stage.agency_id = lead.agency_id AND stage.key = lead.stage
      AND ((lead.stage = 'closed_signed' AND stage.is_won AND NOT stage.is_lost)
        OR (lead.stage = 'closed_not_signed' AND stage.is_lost AND NOT stage.is_won)))) AS unmapped_outcome_leads
FROM public.agency_lead_stages;
COMMIT;
