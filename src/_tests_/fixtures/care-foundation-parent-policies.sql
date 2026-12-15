ALTER TABLE public.patients ENABLE ROW LEVEL SECURITY;ALTER TABLE public.patients FORCE ROW LEVEL SECURITY;
CREATE POLICY patients_agency_rls ON public.patients FOR ALL TO mycaresight_app USING(((current_setting('app.current_user_role'::text, true) = ANY (ARRAY['admin'::text, 'expert'::text])) OR ((current_setting('app.current_user_role'::text, true) = ANY (ARRAY['company_owner'::text, 'care_coordinator'::text, 'staff_member'::text])) AND (agency_id = (NULLIF(current_setting('app.current_agency_id'::text, true), ''::text))::uuid)))) WITH CHECK(((current_setting('app.current_user_role'::text, true) = ANY (ARRAY['admin'::text, 'expert'::text])) OR ((current_setting('app.current_user_role'::text, true) = ANY (ARRAY['company_owner'::text, 'care_coordinator'::text, 'staff_member'::text])) AND (agency_id = (NULLIF(current_setting('app.current_agency_id'::text, true), ''::text))::uuid))));
CREATE POLICY patients_document_sync_owner ON public.patients FOR SELECT TO mycaresight_schema_owner USING((plan_actor_is_platform_staff() OR skill_actor_can_manage_agency(agency_id)));
ALTER TABLE public.scheduled_visits ENABLE ROW LEVEL SECURITY;ALTER TABLE public.scheduled_visits FORCE ROW LEVEL SECURITY;
CREATE POLICY scheduled_visits_caregiver_select ON public.scheduled_visits FOR SELECT TO mycaresight_app USING(scheduling_caregiver_can_read(agency_id, caregiver_member_id));
CREATE POLICY scheduled_visits_job_insert ON public.scheduled_visits FOR INSERT TO mycaresight_jobs WITH CHECK(((CURRENT_USER = 'mycaresight_jobs'::name) AND (EXISTS ( SELECT 1
   FROM visit_series series
  WHERE ((series.id = scheduled_visits.visit_series_id) AND (series.agency_id = scheduled_visits.agency_id) AND (series.patient_id = scheduled_visits.patient_id))))));
CREATE POLICY scheduled_visits_job_select ON public.scheduled_visits FOR SELECT TO mycaresight_jobs USING((CURRENT_USER = 'mycaresight_jobs'::name));
CREATE POLICY scheduled_visits_manager_delete ON public.scheduled_visits FOR DELETE TO mycaresight_app USING(visit_financial_manager_can_read(agency_id));
CREATE POLICY scheduled_visits_manager_insert ON public.scheduled_visits FOR INSERT TO mycaresight_app WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM patients p
  WHERE ((p.id = scheduled_visits.patient_id) AND (p.agency_id = scheduled_visits.agency_id)))) AND ((caregiver_member_id IS NULL) OR (EXISTS ( SELECT 1
   FROM caregiver_members c
  WHERE ((c.id = scheduled_visits.caregiver_member_id) AND (c.agency_id = scheduled_visits.agency_id))))) AND ((contract_id IS NULL) OR (EXISTS ( SELECT 1
   FROM patient_service_contracts c
  WHERE ((c.id = scheduled_visits.contract_id) AND (c.agency_id = scheduled_visits.agency_id) AND (c.patient_id = scheduled_visits.patient_id))))) AND ((patient_address_id IS NULL) OR (EXISTS ( SELECT 1
   FROM patient_addresses a
  WHERE ((a.id = scheduled_visits.patient_address_id) AND (a.agency_id = scheduled_visits.agency_id) AND (a.patient_id = scheduled_visits.patient_id))))) AND ((visit_series_id IS NULL) OR (EXISTS ( SELECT 1
   FROM visit_series s
  WHERE ((s.id = scheduled_visits.visit_series_id) AND (s.agency_id = scheduled_visits.agency_id) AND (s.patient_id = scheduled_visits.patient_id)))))));
CREATE POLICY scheduled_visits_manager_select ON public.scheduled_visits FOR SELECT TO mycaresight_app USING(visit_financial_manager_can_read(agency_id));
CREATE POLICY scheduled_visits_manager_update ON public.scheduled_visits FOR UPDATE TO mycaresight_app USING(visit_financial_manager_can_read(agency_id)) WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM patients p
  WHERE ((p.id = scheduled_visits.patient_id) AND (p.agency_id = scheduled_visits.agency_id)))) AND ((caregiver_member_id IS NULL) OR (EXISTS ( SELECT 1
   FROM caregiver_members c
  WHERE ((c.id = scheduled_visits.caregiver_member_id) AND (c.agency_id = scheduled_visits.agency_id))))) AND ((contract_id IS NULL) OR (EXISTS ( SELECT 1
   FROM patient_service_contracts c
  WHERE ((c.id = scheduled_visits.contract_id) AND (c.agency_id = scheduled_visits.agency_id) AND (c.patient_id = scheduled_visits.patient_id)))))));
ALTER TABLE public.visit_series ENABLE ROW LEVEL SECURITY;ALTER TABLE public.visit_series FORCE ROW LEVEL SECURITY;
CREATE POLICY visit_series_caregiver_select ON public.visit_series FOR SELECT TO mycaresight_app USING((EXISTS ( SELECT 1
   FROM scheduled_visits v
  WHERE ((v.visit_series_id = visit_series.id) AND (v.agency_id = visit_series.agency_id) AND scheduling_caregiver_can_read(v.agency_id, v.caregiver_member_id)))));
CREATE POLICY visit_series_job_select ON public.visit_series FOR SELECT TO mycaresight_jobs USING((CURRENT_USER = 'mycaresight_jobs'::name));
CREATE POLICY visit_series_manager_insert ON public.visit_series FOR INSERT TO mycaresight_app WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM patients p
  WHERE ((p.id = visit_series.patient_id) AND (p.agency_id = visit_series.agency_id)))) AND ((primary_caregiver_member_id IS NULL) OR (EXISTS ( SELECT 1
   FROM caregiver_members c
  WHERE ((c.id = visit_series.primary_caregiver_member_id) AND (c.agency_id = visit_series.agency_id))))) AND ((contract_id IS NULL) OR (EXISTS ( SELECT 1
   FROM patient_service_contracts c
  WHERE ((c.id = visit_series.contract_id) AND (c.agency_id = visit_series.agency_id) AND (c.patient_id = visit_series.patient_id)))))));
CREATE POLICY visit_series_manager_select ON public.visit_series FOR SELECT TO mycaresight_app USING(visit_financial_manager_can_read(agency_id));
CREATE POLICY visit_series_manager_update_status ON public.visit_series FOR UPDATE TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (status = 'active'::text))) WITH CHECK((visit_financial_manager_can_read(agency_id) AND (status = 'cancelled'::text)));
ALTER TABLE public.patient_service_contracts ENABLE ROW LEVEL SECURITY;ALTER TABLE public.patient_service_contracts FORCE ROW LEVEL SECURITY;
CREATE POLICY patient_service_contracts_manager_delete ON public.patient_service_contracts FOR DELETE TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM patients patient
  WHERE ((patient.id = patient_service_contracts.patient_id) AND (patient.agency_id = patient_service_contracts.agency_id))))));
CREATE POLICY patient_service_contracts_manager_insert ON public.patient_service_contracts FOR INSERT TO mycaresight_app WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM patients patient
  WHERE ((patient.id = patient_service_contracts.patient_id) AND (patient.agency_id = patient_service_contracts.agency_id))))));
CREATE POLICY patient_service_contracts_manager_select ON public.patient_service_contracts FOR SELECT TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM patients patient
  WHERE ((patient.id = patient_service_contracts.patient_id) AND (patient.agency_id = patient_service_contracts.agency_id))))));
CREATE POLICY patient_service_contracts_manager_update ON public.patient_service_contracts FOR UPDATE TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM patients patient
  WHERE ((patient.id = patient_service_contracts.patient_id) AND (patient.agency_id = patient_service_contracts.agency_id)))))) WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM patients patient
  WHERE ((patient.id = patient_service_contracts.patient_id) AND (patient.agency_id = patient_service_contracts.agency_id))))));
ALTER TABLE public.scheduled_visit_tasks ENABLE ROW LEVEL SECURITY;ALTER TABLE public.scheduled_visit_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY scheduled_visit_tasks_caregiver_select ON public.scheduled_visit_tasks FOR SELECT TO mycaresight_app USING((EXISTS ( SELECT 1
   FROM scheduled_visits v
  WHERE ((v.id = scheduled_visit_tasks.scheduled_visit_id) AND (v.agency_id = scheduled_visit_tasks.agency_id) AND scheduling_caregiver_can_read(v.agency_id, v.caregiver_member_id)))));
CREATE POLICY scheduled_visit_tasks_caregiver_update ON public.scheduled_visit_tasks FOR UPDATE TO mycaresight_app USING((EXISTS ( SELECT 1
   FROM scheduled_visits v
  WHERE ((v.id = scheduled_visit_tasks.scheduled_visit_id) AND (v.agency_id = scheduled_visit_tasks.agency_id) AND caregiver_can_execute_visit(v.agency_id, v.caregiver_member_id))))) WITH CHECK((EXISTS ( SELECT 1
   FROM scheduled_visits v
  WHERE ((v.id = scheduled_visit_tasks.scheduled_visit_id) AND (v.agency_id = scheduled_visit_tasks.agency_id) AND caregiver_can_execute_visit(v.agency_id, v.caregiver_member_id)))));
CREATE POLICY scheduled_visit_tasks_job_insert ON public.scheduled_visit_tasks FOR INSERT TO mycaresight_jobs WITH CHECK(((CURRENT_USER = 'mycaresight_jobs'::name) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = scheduled_visit_tasks.scheduled_visit_id) AND (visit.agency_id = scheduled_visit_tasks.agency_id))))));
CREATE POLICY scheduled_visit_tasks_job_select ON public.scheduled_visit_tasks FOR SELECT TO mycaresight_jobs USING(((CURRENT_USER = 'mycaresight_jobs'::name) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = scheduled_visit_tasks.scheduled_visit_id) AND (visit.agency_id = scheduled_visit_tasks.agency_id))))));
CREATE POLICY scheduled_visit_tasks_manager_delete ON public.scheduled_visit_tasks FOR DELETE TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits v
  WHERE ((v.id = scheduled_visit_tasks.scheduled_visit_id) AND (v.agency_id = scheduled_visit_tasks.agency_id))))));
CREATE POLICY scheduled_visit_tasks_manager_insert ON public.scheduled_visit_tasks FOR INSERT TO mycaresight_app WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits v
  WHERE ((v.id = scheduled_visit_tasks.scheduled_visit_id) AND (v.agency_id = scheduled_visit_tasks.agency_id))))));
CREATE POLICY scheduled_visit_tasks_manager_select ON public.scheduled_visit_tasks FOR SELECT TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits v
  WHERE ((v.id = scheduled_visit_tasks.scheduled_visit_id) AND (v.agency_id = scheduled_visit_tasks.agency_id))))));
ALTER TABLE public.visit_time_entries ENABLE ROW LEVEL SECURITY;ALTER TABLE public.visit_time_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY visit_time_entries_caregiver_insert ON public.visit_time_entries FOR INSERT TO mycaresight_app WITH CHECK(((entry_status = 'pending_review'::text) AND (clock_out_time IS NULL) AND (actual_hours IS NULL) AND (billable_hours IS NULL) AND caregiver_can_execute_visit(agency_id, caregiver_member_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = visit_time_entries.scheduled_visit_id) AND (visit.agency_id = visit_time_entries.agency_id) AND (visit.patient_id = visit_time_entries.patient_id) AND (visit.caregiver_member_id = visit_time_entries.caregiver_member_id))))));
CREATE POLICY visit_time_entries_caregiver_select ON public.visit_time_entries FOR SELECT TO mycaresight_app USING((caregiver_can_execute_visit(agency_id, caregiver_member_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = visit_time_entries.scheduled_visit_id) AND (visit.agency_id = visit_time_entries.agency_id) AND (visit.patient_id = visit_time_entries.patient_id) AND (visit.caregiver_member_id = visit_time_entries.caregiver_member_id))))));
CREATE POLICY visit_time_entries_caregiver_update ON public.visit_time_entries FOR UPDATE TO mycaresight_app USING((caregiver_can_execute_visit(agency_id, caregiver_member_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = visit_time_entries.scheduled_visit_id) AND (visit.agency_id = visit_time_entries.agency_id) AND (visit.patient_id = visit_time_entries.patient_id) AND (visit.caregiver_member_id = visit_time_entries.caregiver_member_id)))))) WITH CHECK((caregiver_can_execute_visit(agency_id, caregiver_member_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = visit_time_entries.scheduled_visit_id) AND (visit.agency_id = visit_time_entries.agency_id) AND (visit.patient_id = visit_time_entries.patient_id) AND (visit.caregiver_member_id = visit_time_entries.caregiver_member_id))))));
CREATE POLICY visit_time_entries_manager_insert ON public.visit_time_entries FOR INSERT TO mycaresight_app WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = visit_time_entries.scheduled_visit_id) AND (visit.agency_id = visit_time_entries.agency_id) AND (visit.patient_id = visit_time_entries.patient_id) AND (visit.caregiver_member_id = visit_time_entries.caregiver_member_id))))));
CREATE POLICY visit_time_entries_manager_select ON public.visit_time_entries FOR SELECT TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits v
  WHERE ((v.id = visit_time_entries.scheduled_visit_id) AND (v.agency_id = visit_time_entries.agency_id) AND (v.patient_id = visit_time_entries.patient_id) AND (v.caregiver_member_id = visit_time_entries.caregiver_member_id))))));
CREATE POLICY visit_time_entries_manager_update ON public.visit_time_entries FOR UPDATE TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = visit_time_entries.scheduled_visit_id) AND (visit.agency_id = visit_time_entries.agency_id) AND (visit.patient_id = visit_time_entries.patient_id) AND (visit.caregiver_member_id = visit_time_entries.caregiver_member_id)))))) WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM scheduled_visits visit
  WHERE ((visit.id = visit_time_entries.scheduled_visit_id) AND (visit.agency_id = visit_time_entries.agency_id) AND (visit.patient_id = visit_time_entries.patient_id) AND (visit.caregiver_member_id = visit_time_entries.caregiver_member_id))))));
ALTER TABLE public.visit_approvals ENABLE ROW LEVEL SECURITY;ALTER TABLE public.visit_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY visit_approvals_manager_insert ON public.visit_approvals FOR INSERT TO mycaresight_app WITH CHECK((visit_financial_manager_can_read(agency_id) AND ((approved_by_user_id)::text = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM visit_time_entries entry
  WHERE ((entry.id = visit_approvals.visit_time_entry_id) AND (entry.agency_id = visit_approvals.agency_id) AND (entry.scheduled_visit_id = visit_approvals.scheduled_visit_id) AND (entry.patient_id = visit_approvals.patient_id) AND (entry.caregiver_member_id = visit_approvals.caregiver_member_id))))));
CREATE POLICY visit_approvals_manager_select ON public.visit_approvals FOR SELECT TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM visit_time_entries e
  WHERE ((e.id = visit_approvals.visit_time_entry_id) AND (e.agency_id = visit_approvals.agency_id) AND (e.scheduled_visit_id = visit_approvals.scheduled_visit_id) AND (e.patient_id = visit_approvals.patient_id) AND (e.caregiver_member_id = visit_approvals.caregiver_member_id))))));
CREATE POLICY visit_approvals_manager_update ON public.visit_approvals FOR UPDATE TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM visit_time_entries entry
  WHERE ((entry.id = visit_approvals.visit_time_entry_id) AND (entry.agency_id = visit_approvals.agency_id) AND (entry.scheduled_visit_id = visit_approvals.scheduled_visit_id) AND (entry.patient_id = visit_approvals.patient_id) AND (entry.caregiver_member_id = visit_approvals.caregiver_member_id)))))) WITH CHECK((visit_financial_manager_can_read(agency_id) AND ((approved_by_user_id)::text = NULLIF(current_setting('app.current_user_id'::text, true), ''::text)) AND (EXISTS ( SELECT 1
   FROM visit_time_entries entry
  WHERE ((entry.id = visit_approvals.visit_time_entry_id) AND (entry.agency_id = visit_approvals.agency_id) AND (entry.scheduled_visit_id = visit_approvals.scheduled_visit_id) AND (entry.patient_id = visit_approvals.patient_id) AND (entry.caregiver_member_id = visit_approvals.caregiver_member_id))))));
ALTER TABLE public.visit_financials ENABLE ROW LEVEL SECURITY;ALTER TABLE public.visit_financials FORCE ROW LEVEL SECURITY;
CREATE POLICY visit_financials_manager_insert ON public.visit_financials FOR INSERT TO mycaresight_app WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM visit_time_entries entry
  WHERE ((entry.id = visit_financials.visit_time_entry_id) AND (entry.agency_id = visit_financials.agency_id) AND (entry.scheduled_visit_id = visit_financials.scheduled_visit_id) AND (entry.patient_id = visit_financials.patient_id) AND (entry.caregiver_member_id = visit_financials.caregiver_member_id)))) AND ((visit_approval_id IS NULL) OR (EXISTS ( SELECT 1
   FROM visit_approvals approval
  WHERE ((approval.id = visit_financials.visit_approval_id) AND (approval.agency_id = visit_financials.agency_id) AND (approval.visit_time_entry_id = visit_financials.visit_time_entry_id)))))));
CREATE POLICY visit_financials_manager_select ON public.visit_financials FOR SELECT TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM visit_time_entries e
  WHERE ((e.id = visit_financials.visit_time_entry_id) AND (e.agency_id = visit_financials.agency_id) AND (e.scheduled_visit_id = visit_financials.scheduled_visit_id) AND (e.patient_id = visit_financials.patient_id) AND (e.caregiver_member_id = visit_financials.caregiver_member_id)))) AND ((visit_approval_id IS NULL) OR (EXISTS ( SELECT 1
   FROM visit_approvals a
  WHERE ((a.id = visit_financials.visit_approval_id) AND (a.agency_id = visit_financials.agency_id) AND (a.visit_time_entry_id = visit_financials.visit_time_entry_id)))))));
CREATE POLICY visit_financials_manager_update ON public.visit_financials FOR UPDATE TO mycaresight_app USING((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM visit_time_entries entry
  WHERE ((entry.id = visit_financials.visit_time_entry_id) AND (entry.agency_id = visit_financials.agency_id) AND (entry.scheduled_visit_id = visit_financials.scheduled_visit_id) AND (entry.patient_id = visit_financials.patient_id) AND (entry.caregiver_member_id = visit_financials.caregiver_member_id)))) AND ((visit_approval_id IS NULL) OR (EXISTS ( SELECT 1
   FROM visit_approvals approval
  WHERE ((approval.id = visit_financials.visit_approval_id) AND (approval.agency_id = visit_financials.agency_id) AND (approval.visit_time_entry_id = visit_financials.visit_time_entry_id))))))) WITH CHECK((visit_financial_manager_can_read(agency_id) AND (EXISTS ( SELECT 1
   FROM visit_time_entries entry
  WHERE ((entry.id = visit_financials.visit_time_entry_id) AND (entry.agency_id = visit_financials.agency_id) AND (entry.scheduled_visit_id = visit_financials.scheduled_visit_id) AND (entry.patient_id = visit_financials.patient_id) AND (entry.caregiver_member_id = visit_financials.caregiver_member_id)))) AND ((visit_approval_id IS NULL) OR (EXISTS ( SELECT 1
   FROM visit_approvals approval
  WHERE ((approval.id = visit_financials.visit_approval_id) AND (approval.agency_id = visit_financials.agency_id) AND (approval.visit_time_entry_id = visit_financials.visit_time_entry_id)))))));
