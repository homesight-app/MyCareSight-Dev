SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
SET LOCAL search_path = pg_catalog, public;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '074 requires the isolated Neon schema owner';
  END IF;
END $guard$;

CREATE TABLE public.financial_export_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('payroll','billing')),
  request_id uuid NOT NULL,
  date_from date NOT NULL,
  date_to date NOT NULL CHECK (date_to>=date_from AND date_to-date_from<=366),
  created_by uuid NOT NULL DEFAULT nullif(current_setting('app.current_user_id',true),'')::uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  item_count integer NOT NULL CHECK (item_count BETWEEN 1 AND 20000),
  adjustment_count integer NOT NULL CHECK (adjustment_count BETWEEN 0 AND item_count),
  amount numeric(20,2) NOT NULL,
  UNIQUE (agency_id,kind,request_id),
  UNIQUE (agency_id,kind,id)
);

CREATE TABLE public.financial_export_items (
  agency_id uuid NOT NULL,
  kind text NOT NULL,
  batch_id uuid NOT NULL,
  visit_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  service_date date NOT NULL,
  payload jsonb CHECK (payload IS NULL OR jsonb_typeof(payload)='object'),
  PRIMARY KEY (agency_id,kind,visit_id,revision),
  UNIQUE (batch_id,visit_id),
  FOREIGN KEY (agency_id,kind,batch_id) REFERENCES public.financial_export_batches(agency_id,kind,id) ON DELETE RESTRICT,
  FOREIGN KEY (agency_id,visit_id) REFERENCES public.scheduled_visits(agency_id,id) ON DELETE RESTRICT,
  CHECK (revision>1 OR payload IS NOT NULL)
);

CREATE INDEX financial_export_batches_history_idx ON public.financial_export_batches(agency_id,created_at DESC,id DESC);
CREATE INDEX financial_export_items_period_idx ON public.financial_export_items(agency_id,kind,service_date,visit_id);

ALTER TABLE public.financial_export_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_export_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE public.financial_export_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_export_items FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.financial_export_batches,public.financial_export_items FROM PUBLIC;
REVOKE ALL ON public.financial_export_batches,public.financial_export_items FROM mycaresight_app;
GRANT SELECT ON public.financial_export_batches,public.financial_export_items TO mycaresight_app;
GRANT INSERT (agency_id,kind,request_id,date_from,date_to,item_count,adjustment_count,amount) ON public.financial_export_batches TO mycaresight_app;
GRANT INSERT (agency_id,kind,batch_id,visit_id,revision,service_date,payload) ON public.financial_export_items TO mycaresight_app;

CREATE POLICY financial_export_batch_read ON public.financial_export_batches FOR SELECT TO mycaresight_app USING (public.visit_financial_manager_can_read(agency_id));
CREATE POLICY financial_export_batch_append ON public.financial_export_batches FOR INSERT TO mycaresight_app WITH CHECK (public.visit_financial_manager_can_read(agency_id) AND created_by=nullif(current_setting('app.current_user_id',true),'')::uuid);
CREATE POLICY financial_export_item_read ON public.financial_export_items FOR SELECT TO mycaresight_app USING (public.visit_financial_manager_can_read(agency_id));
CREATE POLICY financial_export_item_append ON public.financial_export_items FOR INSERT TO mycaresight_app WITH CHECK (public.visit_financial_manager_can_read(agency_id));
