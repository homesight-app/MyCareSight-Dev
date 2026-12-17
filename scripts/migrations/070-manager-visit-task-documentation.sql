SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';
SET LOCAL search_path = pg_catalog, public;

DO $guard$
BEGIN
  IF current_user <> 'mycaresight_schema_owner' OR to_regclass('auth.users') IS NOT NULL THEN
    RAISE EXCEPTION '070 requires the isolated Neon schema owner';
  END IF;
END $guard$;

CREATE TABLE public.visit_task_documentation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL,
  scheduled_visit_task_id uuid NOT NULL REFERENCES public.scheduled_visit_tasks(id) ON DELETE RESTRICT,
  caregiver_member_id uuid NOT NULL,
  recorded_by_user_id uuid NOT NULL DEFAULT (NULLIF(current_setting('app.current_user_id',true),'')::uuid),
  recorded_by_role text NOT NULL DEFAULT current_setting('app.current_user_role',true)
    CHECK (recorded_by_role IN ('company_owner','care_coordinator')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  note text CHECK (length(btrim(note)) BETWEEN 1 AND 4000),
  CHECK (completed_at IS NOT NULL OR note IS NOT NULL)
);

CREATE INDEX visit_task_documentation_notes_idx
  ON public.visit_task_documentation(scheduled_visit_task_id, recorded_at DESC, id DESC)
  WHERE note IS NOT NULL;
CREATE UNIQUE INDEX visit_task_documentation_completion_idx
  ON public.visit_task_documentation(scheduled_visit_task_id, completed_at)
  WHERE completed_at IS NOT NULL;
CREATE INDEX visit_task_documentation_task_idx
  ON public.visit_task_documentation(scheduled_visit_task_id);

ALTER TABLE public.visit_task_documentation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visit_task_documentation FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.visit_task_documentation FROM PUBLIC;
GRANT SELECT ON public.visit_task_documentation TO mycaresight_app;
GRANT INSERT (agency_id, scheduled_visit_task_id, caregiver_member_id, completed_at, note)
  ON public.visit_task_documentation TO mycaresight_app;

CREATE POLICY visit_task_documentation_manager_read ON public.visit_task_documentation
  FOR SELECT TO mycaresight_app USING (public.visit_financial_manager_can_read(agency_id));

CREATE POLICY visit_task_documentation_manager_append ON public.visit_task_documentation
  FOR INSERT TO mycaresight_app WITH CHECK (
    public.visit_financial_manager_can_read(agency_id) AND EXISTS (
      SELECT 1 FROM public.scheduled_visit_tasks task
      JOIN public.scheduled_visits visit
        ON visit.id=task.scheduled_visit_id AND visit.agency_id=task.agency_id
      WHERE task.id=scheduled_visit_task_id AND task.agency_id=visit_task_documentation.agency_id
        AND visit.caregiver_member_id=visit_task_documentation.caregiver_member_id
        AND visit.status IN ('in_progress','completed')
        AND (visit_task_documentation.completed_at IS NULL OR (
          task.completed_at=visit_task_documentation.completed_at AND task.completed_at=transaction_timestamp()
        ))
    )
  );

CREATE POLICY scheduled_visit_tasks_manager_complete ON public.scheduled_visit_tasks
  FOR UPDATE TO mycaresight_app USING (
    completed_at IS NULL AND public.visit_financial_manager_can_read(agency_id) AND EXISTS (
      SELECT 1 FROM public.scheduled_visits visit WHERE visit.id=scheduled_visit_id
        AND visit.agency_id=scheduled_visit_tasks.agency_id
        AND visit.caregiver_member_id IS NOT NULL AND visit.status IN ('in_progress','completed')
    )
  ) WITH CHECK (
    completed_at=transaction_timestamp() AND public.visit_financial_manager_can_read(agency_id) AND EXISTS (
      SELECT 1 FROM public.scheduled_visits visit WHERE visit.id=scheduled_visit_id
        AND visit.agency_id=scheduled_visit_tasks.agency_id
        AND visit.caregiver_member_id IS NOT NULL AND visit.status IN ('in_progress','completed')
    )
  );
