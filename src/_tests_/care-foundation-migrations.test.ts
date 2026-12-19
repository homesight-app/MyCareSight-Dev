/** @jest-environment node */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const source = (name: string) =>
  readFileSync(`scripts/migrations/${name}.sql`, 'utf8')
const migrations = [
  '060-care-parent-integrity',
  '061-care-evidence-retention',
  '062-care-child-row-security',
  '063-care-domain-and-read-indexes',
]
const uuid = (n: number) =>
  `66000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = uuid(1),
  B = uuid(2),
  P = uuid(3),
  Q = uuid(4),
  C = uuid(5),
  D = uuid(6),
  U = uuid(7),
  V = uuid(8),
  S = uuid(9),
  CONTRACT = uuid(10),
  VISIT = uuid(11),
  ENTRY = uuid(12),
  APPROVAL = uuid(13),
  ADDRESS = uuid(14),
  OWNER = uuid(15),
  COORDINATOR = uuid(16),
  EXPERT = uuid(17),
  INACTIVE = uuid(18),
  FOREIGN = uuid(19)
let db: PGlite
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE ROLE mycaresight_schema_owner NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE mycaresight_app NOSUPERUSER NOBYPASSRLS;
    CREATE ROLE mycaresight_jobs NOSUPERUSER NOBYPASSRLS`)
}, 60000)
afterAll(async () => {
  await db?.close()
})
beforeEach(async () => {
  await db.exec(`RESET ROLE;ALTER ROLE mycaresight_app NOREPLICATION;
    DROP SCHEMA public CASCADE;CREATE SCHEMA public AUTHORIZATION mycaresight_schema_owner;
    GRANT USAGE ON SCHEMA public TO mycaresight_app,mycaresight_jobs;SET ROLE mycaresight_schema_owner`)
  await db.exec(
    readFileSync('src/_tests_/fixtures/care-foundation.sql', 'utf8'),
  )
  await db.exec(`INSERT INTO agencies(id) VALUES('${A}'),('${B}');
    INSERT INTO patients(id,agency_id) VALUES('${P}','${A}'),('${Q}','${B}');
    INSERT INTO user_profiles(id,role,agency_id,is_active) VALUES
      ('${U}','staff_member','${A}',true),('${V}','staff_member','${A}',true),
      ('${OWNER}','company_owner','${A}',true),('${COORDINATOR}','care_coordinator','${A}',true),
      ('${EXPERT}','expert',NULL,true),('${INACTIVE}','company_owner','${A}',false),
      ('${FOREIGN}','company_owner','${B}',true);
    INSERT INTO user_agency_roles(user_id,agency_id,role,status) VALUES
      ('${U}','${A}','staff_member','active'),('${V}','${A}','staff_member','active'),
      ('${OWNER}','${A}','company_owner','active'),('${COORDINATOR}','${A}','care_coordinator','active'),
      ('${INACTIVE}','${A}','company_owner','active'),('${FOREIGN}','${B}','company_owner','active');
    INSERT INTO caregiver_members(id,agency_id,user_id,status) VALUES('${C}','${A}','${U}','active'),('${D}','${B}',NULL,'active');
    INSERT INTO patient_service_contracts(id,agency_id,patient_id,effective_date,status,service_type,bill_unit_type)
      VALUES('${CONTRACT}','${A}','${P}','2026-01-01','active','non_skilled','hour');
    INSERT INTO visit_series(id,agency_id,patient_id,contract_id,repeat_start,end_day_offset,service_type,status)
      VALUES('${S}','${A}','${P}','${CONTRACT}','2026-01-01',1,'non_skilled','active');
    INSERT INTO patient_addresses(id,agency_id,patient_id,is_primary) VALUES('${ADDRESS}','${A}','${P}',true);
    INSERT INTO scheduled_visits(id,agency_id,patient_id,caregiver_member_id,contract_id,patient_address_id,status,visit_date)
      VALUES('${VISIT}','${A}','${P}','${C}','${CONTRACT}','${ADDRESS}','scheduled','2026-12-10');
    INSERT INTO audit_log(agency_id,table_name,action,performed_by_user_id) VALUES
      ('${A}','synthetic','READ','${OWNER}'),('${B}','synthetic','READ','${FOREIGN}'),
      (NULL,'auth','LOGIN','${U}');`)
})
const apply = async (name: string) => {
  try {
    await db.exec(
      `BEGIN;SET LOCAL ROLE mycaresight_schema_owner;${source(name)}COMMIT;`,
    )
  } catch (error) {
    await db.exec('ROLLBACK')
    throw error
  }
}
const through = async (last = 3) => {
  for (const m of migrations.slice(0, last + 1)) await apply(m)
}
const entry = () =>
  db.exec(`INSERT INTO visit_time_entries(id,agency_id,patient_id,scheduled_visit_id,caregiver_member_id)
  VALUES('${ENTRY}','${A}','${P}','${VISIT}','${C}')`)

test('068 refill uses the confirmed template, avoids duplicates and sends over-limit visits to review', async () => {
  await through()
  await db.exec(`RESET ROLE;
    ALTER TABLE visit_series ENABLE ROW LEVEL SECURITY; ALTER TABLE visit_series FORCE ROW LEVEL SECURITY;
    ALTER TABLE scheduled_visits ENABLE ROW LEVEL SECURITY; ALTER TABLE scheduled_visits FORCE ROW LEVEL SECURITY;
    ALTER TABLE scheduled_visit_tasks ENABLE ROW LEVEL SECURITY; ALTER TABLE scheduled_visit_tasks FORCE ROW LEVEL SECURITY;
    ALTER TABLE patients ENABLE ROW LEVEL SECURITY; ALTER TABLE patients FORCE ROW LEVEL SECURITY;
    ALTER TABLE patient_service_contracts ENABLE ROW LEVEL SECURITY; ALTER TABLE patient_service_contracts FORCE ROW LEVEL SECURITY;
    REVOKE UPDATE ON scheduled_visits FROM mycaresight_app;
    ALTER TABLE scheduled_visits ADD COLUMN IF NOT EXISTS visit_timezone text;
    UPDATE patients SET status='active' WHERE id='${P}';
    UPDATE visit_series SET repeat_frequency='daily', repeat_start=current_date-14 WHERE id='${S}';
    INSERT INTO visit_series(id,agency_id,patient_id,contract_id,repeat_start,repeat_frequency,end_day_offset,service_type,status)
      VALUES('${uuid(92)}','${A}','${P}','${CONTRACT}',current_date-14,'daily',0,'non_skilled','active');
    UPDATE patient_service_contracts SET effective_date=current_date-14,contract_type='Private Pay',weekly_hours_limit=1 WHERE id='${CONTRACT}';
    UPDATE scheduled_visits SET visit_series_id='${S}',visit_date=current_date-14,notes='Old visit evidence' WHERE id='${VISIT}';
    CREATE UNIQUE INDEX scheduled_visits_series_date_unique ON scheduled_visits(visit_series_id,visit_date)
      WHERE visit_series_id IS NOT NULL;
    CREATE POLICY scheduled_visits_job_insert ON scheduled_visits FOR INSERT TO mycaresight_jobs WITH CHECK(true);
    CREATE POLICY scheduled_visit_tasks_job_insert ON scheduled_visit_tasks FOR INSERT TO mycaresight_jobs WITH CHECK(true);
    CREATE POLICY fixture_worker_visits ON scheduled_visits FOR SELECT TO mycaresight_jobs USING(true);
    CREATE POLICY fixture_worker_tasks ON scheduled_visit_tasks FOR SELECT TO mycaresight_jobs USING(true);
    CREATE POLICY fixture_worker_series ON visit_series FOR SELECT TO mycaresight_jobs USING(true);`)
  await apply('068-recurring-visit-refill-templates')
  const verifier = await db.query<Record<string,boolean>>(source('068-verify-recurring-visit-refill-templates'))
  expect(Object.values(verifier.rows[0] ?? {}).every(Boolean)).toBe(true)
  await apply('071-recurring-care-plan-task-assignment')
  const modeVerifier = await db.query<Record<string,boolean>>(source('071-verify-recurring-care-plan-task-assignment'))
  expect(Object.values(modeVerifier.rows[0] ?? {}).every(Boolean)).toBe(true)
  await apply('072-recurring-care-plan-task-reconciliation')
  const reconciledVerifier = await db.query<Record<string,boolean>>(source('072-verify-recurring-care-plan-task-reconciliation'))
  expect(Object.values(reconciledVerifier.rows[0] ?? {}).every(Boolean)).toBe(true)
  await apply('073-selected-recurring-care-plan-tasks')
  const selectionVerifier=await db.query<Record<string,boolean>>(source('073-verify-selected-recurring-care-plan-tasks'))
  expect(Object.values(selectionVerifier.rows[0]??{}).every(Boolean)).toBe(true)
  const { rows: [dates] } = await db.query<{ monday: string; tuesday: string; wednesday: string; thursday: string }>(`SELECT
    (date_trunc('week',now() AT TIME ZONE 'America/Los_Angeles')::date+7)::text AS monday,
    (date_trunc('week',now() AT TIME ZONE 'America/Los_Angeles')::date+8)::text AS tuesday,
    (date_trunc('week',now() AT TIME ZONE 'America/Los_Angeles')::date+9)::text AS wednesday,
    (date_trunc('week',now() AT TIME ZONE 'America/Los_Angeles')::date+10)::text AS thursday`)
  await db.query(`INSERT INTO public.visit_series_refill_templates
    (agency_id,patient_id,series_id,effective_from,start_time,end_time,end_day_offset,storage_timezone,visit_timezone,
     patient_address_id,caregiver_member_id,notes,task_codes)
    VALUES($1,$2,$3,$4,'09:00','10:00',0,'UTC','America/Los_Angeles',$5,$6,'Approved plan',ARRAY['Approved checklist task'])`,
    [A,P,S,dates.monday,ADDRESS,C])
  const overnightSeries = uuid(93), overnightContract = uuid(94)
  await db.exec(`INSERT INTO patient_service_contracts(id,agency_id,patient_id,effective_date,status,service_type,bill_unit_type,contract_type)
    VALUES('${overnightContract}','${A}','${P}',current_date-14,'active','non_skilled','hour','Private Pay');
    INSERT INTO visit_series(id,agency_id,patient_id,contract_id,repeat_start,repeat_frequency,end_day_offset,service_type,status)
    VALUES('${overnightSeries}','${A}','${P}','${overnightContract}','${dates.wednesday}','daily',0,'non_skilled','active');`)
  await db.query(`INSERT INTO public.visit_series_refill_templates
    (agency_id,patient_id,series_id,effective_from,start_time,end_time,end_day_offset,storage_timezone,visit_timezone,
     patient_address_id,task_codes)
    VALUES($1,$2,$3,$4,'23:00','23:30',0,'America/Los_Angeles','America/Los_Angeles',$6,ARRAY['Evening task']),
          ($1,$2,$3,$5,'00:00','00:30',0,'America/Los_Angeles','America/Los_Angeles',$6,ARRAY['Morning task'])`,
  [A,P,overnightSeries,dates.wednesday,dates.thursday,ADDRESS])
  const automaticSeries = uuid(95)
  await db.query(`INSERT INTO visit_series(id,agency_id,patient_id,contract_id,repeat_start,repeat_frequency,end_day_offset,service_type,status,task_assignment_mode)
    VALUES($1,$2,$3,$4,$5,'daily',0,'non_skilled','active','care_plan')`,
    [automaticSeries,A,P,overnightContract,dates.monday])
  await db.query(`INSERT INTO public.visit_series_refill_templates
    (agency_id,patient_id,series_id,effective_from,start_time,end_time,end_day_offset,storage_timezone,visit_timezone,patient_address_id,task_codes)
    VALUES($1,$2,$3,$4,'08:00','09:00',0,'America/Los_Angeles','America/Los_Angeles',$5,ARRAY['Ignored fixed task'])`,
    [A,P,automaticSeries,dates.monday,ADDRESS])
  await db.query(`INSERT INTO patient_care_plan_tasks(agency_id,patient_id,service_type,legacy_task_code,day_of_week,schedule_type,times_per_day,slot_morning,slot_afternoon,display_order)
    VALUES ($1,$2,'non_skilled','Meal',1,'specific_times',1,'always',NULL,0),
      ($1,$2,'non_skilled','Meal',2,'specific_times',1,'always',NULL,0),
      ($1,$2,'non_skilled','Bathing',1,'always',1,NULL,NULL,1),
      ($1,$2,'non_skilled','Laundry',2,'always',1,NULL,NULL,1),
      ($1,$2,'non_skilled','Afternoon',1,'specific_times',1,NULL,'always',2),
      ($1,$2,'non_skilled','Optional',1,'as_needed',1,NULL,NULL,3),
      ($1,$2,'non_skilled','Hydration',1,'always',2,NULL,NULL,4),
      ($3,$4,'non_skilled','Other tenant',1,'always',1,NULL,NULL,0)`,[A,P,B,Q])
  const preview = await db.query<{codes:string[]}>(`SELECT public.resolve_recurring_care_tasks($1,$2,'non_skilled',$3,'08:00','09:00',0,'America/Los_Angeles',NULL) AS codes`,[A,P,dates.monday])
  expect(preview.rows[0]?.codes).toEqual(['morning::Meal','any::Bathing','any::Hydration::2::1','any::Hydration::2::2'])
  const selectedSeries=uuid(96)
  await db.query(`INSERT INTO visit_series(id,agency_id,patient_id,contract_id,repeat_start,repeat_frequency,end_day_offset,service_type,status,task_assignment_mode,selected_care_plan_tasks)
    VALUES($1,$2,$3,$4,$5,'daily',0,'non_skilled','active','selected_care_plan',ARRAY['Afternoon'])`,[selectedSeries,A,P,overnightContract,dates.monday])
  await db.query(`INSERT INTO public.visit_series_refill_templates
    (agency_id,patient_id,series_id,effective_from,start_time,end_time,end_day_offset,storage_timezone,visit_timezone,patient_address_id,task_codes)
    VALUES($1,$2,$3,$4,'14:00','15:00',0,'America/Los_Angeles','America/Los_Angeles',$5,ARRAY['Ignored fixed task'])`,[A,P,selectedSeries,dates.monday,ADDRESS])
  await db.query(`INSERT INTO patient_care_plan_tasks(agency_id,patient_id,service_type,legacy_task_code,day_of_week,schedule_type,times_per_day,slot_afternoon,display_order)
    VALUES($1,$2,'non_skilled','Unselected afternoon',1,'specific_times',1,'always',5),($1,$2,'non_skilled','Unselected afternoon',2,'specific_times',1,'always',5)`,[A,P])
  // PGlite retains the simulated session identity. Use a separate snapshot for
  // the worker login so it cannot change the identity of the remaining test fixtures.
  const worker = new PGlite({ loadDataDir: await db.dumpDataDir() })
  try {
    await worker.exec('SET SESSION AUTHORIZATION mycaresight_jobs')
    const refill = async (agency: string, date: string, series = S) => (await worker.query<{
      visit_id: string | null; review_code: string | null
    }>('SELECT * FROM public.refill_visit_occurrence($1,$2,$3)', [agency,series,date])).rows[0]
    expect(await refill(A, dates.monday, uuid(92))).toEqual({ visit_id: null, review_code: 'TEMPLATE_REQUIRED' })
    expect(await refill(B, dates.monday)).toEqual({ visit_id: null, review_code: 'SERIES_UNAVAILABLE' })
    const result = await refill(A, dates.monday)
    expect(result).toEqual({ visit_id: expect.any(String), review_code: null })
    expect(await refill(A, dates.monday)).toEqual({ visit_id: null, review_code: 'ALREADY_SCHEDULED' })
    expect(await refill(A, dates.tuesday)).toEqual({ visit_id: null, review_code: 'WEEKLY_LIMIT_EXCEEDED' })
    const visit = await worker.query(`SELECT visit_timezone,notes,patient_address_id,series_occurrence_date::text
      FROM scheduled_visits WHERE id=$1`, [result?.visit_id])
    expect(visit.rows).toEqual([{ visit_timezone: 'America/Los_Angeles', notes: 'Approved plan', patient_address_id: ADDRESS, series_occurrence_date: dates.monday }])
    expect((await worker.query('SELECT legacy_task_code,notes FROM scheduled_visit_tasks WHERE scheduled_visit_id=$1',[result?.visit_id])).rows)
      .toEqual([{ legacy_task_code: 'Approved checklist task', notes: null }])
    expect((await worker.query('SELECT refill_review_date::text,refill_review_code FROM visit_series WHERE id=$1',[S])).rows)
      .toEqual([{ refill_review_date: dates.tuesday, refill_review_code: 'WEEKLY_LIMIT_EXCEEDED' }])
    expect(await refill(A, dates.wednesday, overnightSeries)).toEqual({ visit_id: expect.any(String), review_code: null })
    expect(await refill(A, dates.thursday, overnightSeries)).toEqual({ visit_id: expect.any(String), review_code: null })
    const sharedUtcDate = await worker.query(`SELECT visit_date::text,series_occurrence_date::text
      FROM scheduled_visits WHERE visit_series_id=$1 ORDER BY series_occurrence_date`, [overnightSeries])
    expect(sharedUtcDate.rows).toEqual([
      { visit_date: dates.thursday, series_occurrence_date: dates.wednesday },
      { visit_date: dates.thursday, series_occurrence_date: dates.thursday },
    ])
    const automaticMonday = await refill(A, dates.monday, automaticSeries)
    const automaticTuesday = await refill(A, dates.tuesday, automaticSeries)
    expect(automaticMonday?.review_code).toBeNull()
    expect(automaticTuesday?.review_code).toBeNull()
    const taskCodes = async (visitId: string | null | undefined) => (await worker.query<{legacy_task_code:string}>(
      'SELECT legacy_task_code FROM scheduled_visit_tasks WHERE scheduled_visit_id=$1 ORDER BY sort_order',[visitId])).rows.map(task=>task.legacy_task_code)
    expect(await taskCodes(automaticMonday?.visit_id)).toEqual(preview.rows[0]?.codes)
    expect(await taskCodes(automaticTuesday?.visit_id)).toEqual(['morning::Meal','any::Laundry'])
    const selectedMonday=await refill(A,dates.monday,selectedSeries),selectedTuesday=await refill(A,dates.tuesday,selectedSeries)
    expect(selectedMonday?.review_code).toBeNull()
    expect(selectedTuesday?.review_code).toBeNull()
    expect(await taskCodes(selectedMonday?.visit_id)).toEqual(['afternoon::Afternoon'])
    expect(await taskCodes(selectedTuesday?.visit_id)).toEqual([])
    expect(await refill(A, dates.monday, automaticSeries)).toEqual({ visit_id:null,review_code:'ALREADY_SCHEDULED' })
  } finally {
    await worker.close()
  }
})

test('067 retains legacy punches and protects the separate location reasons for check-in and check-out', async () => {
  await entry()
  await db.exec(`CREATE TABLE public.visit_adjustment_history(id uuid PRIMARY KEY);
    UPDATE visit_time_entries SET clock_in_time = '2026-12-10T16:00:00Z' WHERE id = '${ENTRY}'`)
  await apply('046-manager-visit-edit-history')
  await db.exec(`ALTER TABLE visit_time_entries ENABLE ROW LEVEL SECURITY;
    ALTER TABLE visit_time_entries FORCE ROW LEVEL SECURITY;
    CREATE POLICY synthetic_time_scope ON visit_time_entries TO mycaresight_app
      USING (visit_financial_manager_can_read(agency_id) OR caregiver_can_execute_visit(agency_id, caregiver_member_id));
    CREATE POLICY synthetic_time_owner ON visit_time_entries TO mycaresight_schema_owner USING (true);`)
  await apply('067-caregiver-clock-location-exceptions')
  const verification = await db.query<Record<string, boolean>>(source('067-verify-caregiver-clock-location-exceptions'))
  expect(verification.rows[0]).toEqual({ secured_time_entries: true, exception_columns: true,
    exception_constraints: true, evidence_triggers: true, application_access: true })
  const legacy = await db.query(`SELECT clock_in_location_exception FROM visit_time_entries WHERE id = '${ENTRY}'`)
  expect(legacy.rows).toEqual([{ clock_in_location_exception: null }])

  const newVisit = uuid(90), newEntry = uuid(91)
  await db.exec(`INSERT INTO scheduled_visits(id,agency_id,patient_id,caregiver_member_id,status,visit_date)
    VALUES('${newVisit}','${A}','${P}','${C}','scheduled','2026-12-11');
    INSERT INTO visit_time_entries(id,agency_id,patient_id,scheduled_visit_id,caregiver_member_id)
    VALUES('${newEntry}','${A}','${P}','${newVisit}','${C}');`)
  await actor(OWNER, 'company_owner')
  await expect(db.query(`UPDATE visit_time_entries SET clock_in_location_exception = 'timed_out' WHERE id = '${newEntry}'`))
    .rejects.toThrow(/only the assigned caregiver/i)
  await actor(U, 'staff_member')
  await expect(db.query(`UPDATE visit_time_entries SET clock_in_time = now(), clock_in_location_exception = 'timed_out',
    clock_in_latitude = 0, clock_in_longitude = 0 WHERE id = '${newEntry}'`)).rejects.toThrow(/visit_clock_in_location_exception_check/i)
  await db.query(`UPDATE visit_time_entries SET clock_in_time = now(), clock_in_location_exception = 'permission_denied' WHERE id = '${newEntry}'`)
  await db.query(`UPDATE visit_time_entries SET clock_out_time = now(), clock_out_location_exception = 'timed_out' WHERE id = '${newEntry}'`)
  await expect(db.query(`UPDATE visit_time_entries SET clock_in_location_exception = null WHERE id = '${newEntry}'`))
    .rejects.toThrow(/original clock record/i)
  await actor(OWNER, 'company_owner')
  const manager = await db.query(`SELECT clock_in_location_exception, clock_out_location_exception FROM visit_time_entries WHERE id = '${newEntry}'`)
  expect(manager.rows).toEqual([{ clock_in_location_exception: 'permission_denied', clock_out_location_exception: 'timed_out' }])
  await actor(FOREIGN, 'company_owner', B)
  expect((await db.query(`SELECT id FROM visit_time_entries WHERE id = '${newEntry}'`)).rows).toHaveLength(0)
})

const actor = async (id: string, role: string, agency: string | null = A) => {
  await db.exec(`SET ROLE mycaresight_app;SELECT set_config('app.current_user_id','${id}',false),
    set_config('app.current_user_role','${role}',false),set_config('app.current_agency_id','${agency ?? ''}',false)`)
}
const asOwner = () => db.exec('SET ROLE mycaresight_schema_owner')

test('all four managed migrations/verifiers run with existing rows and the actual parent RLS policy definitions', async () => {
  await apply('059-append-only-audit-history')
  await db.exec(
    readFileSync(
      'src/_tests_/fixtures/care-foundation-parent-policies.sql',
      'utf8',
    ),
  )
  await through()
  for (const m of migrations) {
    const [id, ...parts] = m.split('-')
    const result = await db.query<Record<string, boolean>>(
      source(`${id}-verify-${parts.join('-')}`),
    )
    expect(result.rows).toHaveLength(1)
    expect(
      Object.entries(result.rows[0]).filter(([, value]) => value !== true),
    ).toEqual([])
  }
})

test.each([
  ['missing parent visit', A, uuid(999)],
  ['different parent agency', B, VISIT],
])('060 rejects an existing task with %s and rolls back without removing history', async (_reason, agency, visit) => {
  await db.exec(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id) VALUES('${agency}','${visit}')`)
  await db.exec(readFileSync('src/_tests_/fixtures/care-foundation-parent-policies.sql', 'utf8'))
  await db.exec('RESET ROLE')
  const preflight = await db.query<{ check_name: string; failures: number }>(
    readFileSync('scripts/database-migrations/care-foundation-preflight.sql', 'utf8'),
  )
  expect(Number(preflight.rows.find(row => row.check_name === 'foundation_visit_task_visit')?.failures)).toBe(1)
  await asOwner()
  await expect(apply(migrations[0])).rejects.toMatchObject({ code: '23503', constraint: 'foundation_visit_task_visit' })
  await db.exec('RESET ROLE')
  expect((await db.query("SELECT conname FROM pg_constraint WHERE conname LIKE 'foundation_%'")).rows).toEqual([])
  expect((await db.query("SELECT polname FROM pg_policy WHERE polname='foundation_validation_owner'")).rows).toEqual([])
  expect(Number((await db.query<{ count: number }>('SELECT count(*) FROM scheduled_visit_tasks')).rows[0].count)).toBe(1)
})

test.each([
  `UPDATE patient_addresses SET agency_id='${B}' WHERE id='${ADDRESS}'`,
  `UPDATE patient_service_contracts SET patient_id='${Q}' WHERE id='${CONTRACT}'`,
  `UPDATE visit_series SET primary_caregiver_member_id='${D}' WHERE id='${S}'`,
  `UPDATE scheduled_visits SET caregiver_member_id='${D}' WHERE id='${VISIT}'`,
  `UPDATE scheduled_visits SET patient_id='${Q}' WHERE id='${VISIT}'`,
  `UPDATE scheduled_visits SET contract_id='${uuid(99)}' WHERE id='${VISIT}'`,
  `INSERT INTO patient_care_plan_tasks(agency_id,patient_id) VALUES('${B}','${P}')`,
  `INSERT INTO patients_representatives(patient_id) VALUES('${uuid(99)}')`,
  `INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id) VALUES('${B}','${VISIT}')`,
  `INSERT INTO visit_corrections(agency_id,scheduled_visit_id,previous_caregiver_member_id)
    VALUES('${A}','${VISIT}','${D}')`,
  `INSERT INTO visit_corrections(agency_id,scheduled_visit_id,corrected_caregiver_member_id)
    VALUES('${A}','${VISIT}','${D}')`,
])(
  'tenant/parent mismatch is rejected by native FKs: %s',
  async (statement) => {
    await through(0)
    await expect(db.exec(statement)).rejects.toMatchObject({ code: '23503' })
  },
)

test('invalid existing parent data aborts the entire integrity migration without editing any rows', async () => {
  await db.exec(
    `UPDATE patient_addresses SET agency_id='${B}' WHERE id='${ADDRESS}'`,
  )
  await expect(apply(migrations[0])).rejects.toMatchObject({ code: '23503' })
  expect(
    (
      await db.query(
        `SELECT agency_id FROM patient_addresses WHERE id='${ADDRESS}'`,
      )
    ).rows,
  ).toEqual([{ agency_id: B }])
  expect(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM pg_constraint WHERE conname LIKE 'foundation_%'",
      )
    ).rows,
  ).toEqual([{ n: 0 }])
})

test('time/approval/financial graph rejects a foreign client or mismatched visit even if every individual ID exists', async () => {
  await through(0)
  await entry()
  await expect(
    db.exec(`INSERT INTO visit_approvals(agency_id,patient_id,scheduled_visit_id,visit_time_entry_id,caregiver_member_id)
    VALUES('${A}','${Q}','${VISIT}','${ENTRY}','${C}')`),
  ).rejects.toMatchObject({ code: '23503' })
  await expect(
    db.exec(`INSERT INTO visit_financials(agency_id,patient_id,scheduled_visit_id,visit_time_entry_id,caregiver_member_id)
    VALUES('${B}','${P}','${VISIT}','${ENTRY}','${D}')`),
  ).rejects.toMatchObject({ code: '23503' })
  await db.exec(`INSERT INTO visit_approvals(id,agency_id,patient_id,scheduled_visit_id,visit_time_entry_id,caregiver_member_id)
    VALUES('${APPROVAL}','${A}','${P}','${VISIT}','${ENTRY}','${C}');
    INSERT INTO visit_financials(agency_id,patient_id,scheduled_visit_id,visit_time_entry_id,visit_approval_id,caregiver_member_id,pay_rate)
    VALUES('${A}','${P}','${VISIT}','${ENTRY}','${APPROVAL}','${C}',25)`)
  // A later caregiver assignment must not rewrite existing approved financial snapshots.
  await db.exec(`INSERT INTO caregiver_members(id,agency_id,status) VALUES('${uuid(90)}','${A}','active');
    UPDATE scheduled_visits SET caregiver_member_id='${uuid(90)}' WHERE id='${VISIT}'`)
  expect(
    (
      await db.query(
        'SELECT pay_rate,caregiver_member_id FROM visit_financials',
      )
    ).rows,
  ).toEqual([{ pay_rate: '25.00', caregiver_member_id: C }])
})

test('delete protection retains evidence and its parent chain; ordinary audited updates/voids still work', async () => {
  await through(1)
  await entry()
  for (const statement of [
    `DELETE FROM visit_time_entries WHERE id='${ENTRY}'`,
    `DELETE FROM scheduled_visits WHERE id='${VISIT}'`,
    `DELETE FROM patients WHERE id='${P}'`,
    `DELETE FROM agencies WHERE id='${A}'`,
    `DELETE FROM patient_service_contracts WHERE id='${CONTRACT}'`,
    'TRUNCATE visit_time_entries CASCADE',
    'TRUNCATE scheduled_visits CASCADE',
  ]) {
    await expect(db.exec(statement)).rejects.toThrow()
  }
  await db.exec(
    `UPDATE visit_time_entries SET entry_status='rejected' WHERE id='${ENTRY}'`,
  )
  expect(
    (await db.query('SELECT entry_status FROM visit_time_entries')).rows,
  ).toEqual([{ entry_status: 'rejected' }])
})

test('an unused future draft can be deleted with its incomplete tasks', async () => {
  await through(1)
  await db.exec(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id) VALUES('${A}','${VISIT}');
    DELETE FROM scheduled_visits WHERE id='${VISIT}'`)
  expect((await db.query('SELECT id FROM scheduled_visit_tasks')).rows).toEqual(
    [],
  )
})

test.each(['completed', 'in_progress', 'missed', 'voided'])(
  'historical visit status %s cannot be hard deleted even without time rows',
  async (status) => {
    await through(1)
    await db.query('UPDATE scheduled_visits SET status=$1', [status])
    await expect(db.exec('DELETE FROM scheduled_visits')).rejects.toMatchObject(
      { code: '55000' },
    )
  },
)

test('completed tasks and visit notes prevent parent deletion; non-visit note subjects are unchanged', async () => {
  await through(1)
  await db.exec(
    `INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id,completed_at) VALUES('${A}','${VISIT}',now())`,
  )
  await expect(db.exec('DELETE FROM scheduled_visits')).rejects.toMatchObject({
    code: '55000',
  })
  await db.exec(
    `INSERT INTO internal_notes(agency_id,subject_type,subject_id) VALUES('${A}','visit','${VISIT}')`,
  )
  await expect(db.exec('DELETE FROM scheduled_visits')).rejects.toThrow()
  await expect(
    db.exec(
      `INSERT INTO internal_notes(agency_id,subject_type,subject_id) VALUES('${B}','visit','${VISIT}')`,
    ),
  ).rejects.toMatchObject({ code: '23503' })
  await db.exec(
    `INSERT INTO internal_notes(agency_id,subject_type,subject_id) VALUES('${A}','patient','${P}')`,
  )
})

test('duplicate primary addresses and invalid historical domains halt without destructive cleanup', async () => {
  await through(2)
  await db.exec(
    `INSERT INTO patient_addresses(agency_id,patient_id,is_primary) VALUES('${A}','${P}',true)`,
  )
  await expect(apply(migrations[3])).rejects.toMatchObject({ code: '23505' })
  expect(
    (
      await db.query(
        'SELECT count(*)::int AS n FROM patient_addresses WHERE is_primary',
      )
    ).rows,
  ).toEqual([{ n: 2 }])
})

test('domains preserve concurrent active contracts, optional caps and overnight recurring visits', async () => {
  await through()
  await db.exec(`INSERT INTO patient_service_contracts(agency_id,patient_id,effective_date,status,service_type,bill_unit_type)
    VALUES('${A}','${P}','2026-01-01','active','non_skilled','hour');
    UPDATE visit_series SET end_day_offset=1,repeat_end=NULL`)
  expect(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM patient_service_contracts WHERE status='active'",
      )
    ).rows,
  ).toEqual([{ n: 2 }])
  for (const statement of [
    'UPDATE patient_service_contracts SET bill_rate=-1',
    "UPDATE patient_service_contracts SET bill_rate='NaN'::numeric",
    'UPDATE patient_service_contracts SET weekly_hours_limit=169',
    "UPDATE patient_service_contracts SET end_date='2025-01-01'",
    'UPDATE visit_series SET end_day_offset=8',
    `INSERT INTO patient_care_plan_tasks(agency_id,patient_id,day_of_week) VALUES('${A}','${P}',0)`,
  ]) {
    await expect(db.exec(statement)).rejects.toMatchObject({ code: '23514' })
  }
  await expect(
    db.exec(
      `INSERT INTO patient_addresses(agency_id,patient_id,is_primary) VALUES('${A}','${P}',true)`,
    ),
  ).rejects.toMatchObject({ code: '23505' })
})

const security = async () => {
  await apply('059-append-only-audit-history')
  await db.exec(
    readFileSync(
      'src/_tests_/fixtures/care-foundation-parent-policies.sql',
      'utf8',
    ),
  )
  await through(2)
}
test.each([
  [OWNER, 'company_owner'],
  [COORDINATOR, 'care_coordinator'],
  [EXPERT, 'expert'],
])(
  'authorized manager/platform role %s reads and changes client children',
  async (id, role) => {
    await security()
    await actor(id, role, role === 'expert' ? null : A)
    expect((await db.query('SELECT id FROM patient_addresses')).rows).toEqual([
      { id: ADDRESS },
    ])
    await db.exec(`INSERT INTO patients_representatives(patient_id,name) VALUES('${P}','Synthetic representative');
    INSERT INTO patient_care_plan_tasks(agency_id,patient_id,day_of_week,service_type) VALUES('${A}','${P}',1,'non_skilled');
    UPDATE patient_addresses SET city='Synthetic' WHERE id='${ADDRESS}'`)
  },
)

test('caregivers see their own member and assigned client children, without manager writes or recursive policies', async () => {
  await security()
  await actor(U, 'staff_member')
  expect((await db.query('SELECT id FROM caregiver_members')).rows).toEqual([
    { id: C },
  ])
  expect((await db.query('SELECT id FROM patient_addresses')).rows).toEqual([
    { id: ADDRESS },
  ])
  expect(
    (await db.query("UPDATE patient_addresses SET city='Denied' RETURNING id"))
      .rows,
  ).toEqual([])
  await db.exec(
    "UPDATE caregiver_members SET address='Synthetic home' WHERE id='" +
      C +
      "'",
  )
  await expect(
    db.exec(`UPDATE caregiver_members SET status='inactive' WHERE id='${C}'`),
  ).rejects.toMatchObject({ code: '42501' })
  await expect(
    db.exec(
      `UPDATE caregiver_members SET email='unverified@example.test' WHERE id='${C}'`,
    ),
  ).rejects.toMatchObject({ code: '42501' })
  await actor(V, 'staff_member')
  expect((await db.query('SELECT id FROM patient_addresses')).rows).toEqual([])
  expect((await db.query('SELECT id FROM caregiver_members')).rows).toEqual([])
})

test('caregiver canonical contact mirroring and the isolated-owner verification trigger path remain compatible', async () => {
  await security()
  await asOwner()
  await db.exec(
    `UPDATE user_profiles SET full_name='Synthetic Person',phone='5555550100',email='verified@example.test' WHERE id='${U}'`,
  )
  await actor(U, 'staff_member')
  await db.exec(`UPDATE caregiver_members r SET first_name=split_part(p.full_name,' ',1),
    last_name=btrim(substr(p.full_name,strpos(p.full_name,' ')+1)),phone=p.phone,email=p.email
    FROM user_profiles p WHERE p.id='${U}' AND r.user_id=p.id`)
  expect(
    (await db.query('SELECT first_name,email FROM caregiver_members')).rows,
  ).toEqual([{ first_name: 'Synthetic', email: 'verified@example.test' }])
})

test('the existing worker can materialize same-agency recurring visits/tasks without a portal actor', async () => {
  await security()
  await db.exec('SET ROLE mycaresight_jobs')
  await db.exec(`INSERT INTO scheduled_visits(id,agency_id,patient_id,visit_series_id,caregiver_member_id,
    contract_id,patient_address_id,visit_date,is_recurring,status)
    VALUES('${uuid(91)}','${A}','${P}','${S}','${C}','${CONTRACT}','${ADDRESS}','2026-12-11',true,'scheduled');
    INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id) VALUES('${A}','${uuid(91)}')`)
  expect(
    (await db.query(`SELECT id FROM scheduled_visits WHERE id='${uuid(91)}'`))
      .rows,
  ).toEqual([{ id: uuid(91) }])
  await expect(
    db.exec(`INSERT INTO scheduled_visits(agency_id,patient_id,visit_series_id,visit_date,is_recurring,status)
    VALUES('${B}','${Q}','${S}','2026-12-12',true,'unassigned')`),
  ).rejects.toThrow()
})

test('representative, audit and availability lookup indexes serve bounded synthetic reads at a larger row count', async () => {
  await through()
  await db.exec(`INSERT INTO patients_representatives(patient_id,display_order,name)
    SELECT '${Q}',n,'Synthetic' FROM generate_series(1,10000) n;
    INSERT INTO patients_representatives(patient_id,display_order,name) VALUES('${P}',1,'Synthetic');
    INSERT INTO caregiver_availability_slots(caregiver_member_id,created_at)
    SELECT '${D}',now() FROM generate_series(1,10000);
    INSERT INTO caregiver_availability_slots(caregiver_member_id,created_at) VALUES('${C}',now());
    INSERT INTO audit_log(agency_id,table_name,action,created_at)
    SELECT '${A}','synthetic','READ',now() FROM generate_series(1,10000);
    ANALYZE patients_representatives;ANALYZE caregiver_availability_slots;ANALYZE audit_log;`)
  for (const [query, index] of [
    [
      `SELECT id FROM patients_representatives WHERE patient_id='${P}' ORDER BY display_order,id LIMIT 25`,
      'foundation_representative_page',
    ],
    [
      `SELECT id FROM caregiver_availability_slots WHERE caregiver_member_id='${C}' ORDER BY created_at,id LIMIT 25`,
      'foundation_availability_member',
    ],
    [
      `SELECT id FROM audit_log WHERE agency_id='${A}' ORDER BY created_at DESC,id DESC LIMIT 25`,
      'foundation_audit_agency_page',
    ],
  ]) {
    const plan = await db.query(`EXPLAIN(FORMAT JSON) ${query}`)
    expect(JSON.stringify(plan.rows)).toContain(index)
  }
}, 30000)

test.each(['invited', 'pending', 'inactive'])(
  'a %s membership does not grant access even with matching client claims',
  async (status) => {
    await security()
    await asOwner()
    await db.query('UPDATE user_agency_roles SET status=$1 WHERE user_id=$2', [
      status,
      OWNER,
    ])
    await actor(OWNER, 'company_owner')
    expect((await db.query('SELECT id FROM patient_addresses')).rows).toEqual(
      [],
    )
    await expect(
      db.exec(
        `INSERT INTO patient_care_plan_tasks(agency_id,patient_id) VALUES('${A}','${P}')`,
      ),
    ).rejects.toMatchObject({ code: '42501' })
  },
)

test('inactive accounts, foreign agencies and missing actor context fail closed', async () => {
  await security()
  for (const [id, role, agency] of [
    [INACTIVE, 'company_owner', A],
    [FOREIGN, 'company_owner', B],
    ['', 'admin', A],
  ]) {
    await actor(id, role, agency)
    expect((await db.query('SELECT id FROM patient_addresses')).rows).toEqual(
      [],
    )
    expect(
      (await db.query('SELECT id FROM patients_representatives')).rows,
    ).toEqual([])
  }
})

test('audit reads are scoped, auth inserts without actor context still work, and append-only protection remains', async () => {
  await db.exec(`INSERT INTO audit_log(agency_id,table_name,action,performed_by_user_id)
    VALUES('${B}','synthetic','READ','${U}')`)
  await security()
  await actor(OWNER, 'company_owner')
  expect((await db.query('SELECT agency_id FROM audit_log')).rows).toEqual([
    { agency_id: A },
  ])
  await actor(U, 'staff_member')
  expect((await db.query('SELECT action FROM audit_log')).rows).toEqual([
    { action: 'LOGIN' },
  ])
  await actor('', '')
  await db.exec(
    "INSERT INTO audit_log(table_name,action) VALUES('auth','LOGIN_FAILURE')",
  )
  expect((await db.query('SELECT id FROM audit_log')).rows).toEqual([])
  await expect(db.exec('DELETE FROM audit_log')).rejects.toThrow()
  await db.exec('SET ROLE mycaresight_jobs')
  await db.exec(
    "INSERT INTO audit_log(table_name,action) VALUES('jobs','COMPLETE')",
  )
  expect((await db.query('SELECT id FROM audit_log')).rows).toEqual([])
  expect(
    (await db.query('SELECT id FROM caregiver_members')).rows,
  ).toHaveLength(2)
})

const build = (method: string, branch: string) =>
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {${method}} from ${JSON.stringify(pathToFileURL(resolve('scripts/database-migrations/create-care-foundation-test-bundle.mjs')).href)};
   process.stdout.write(${method}(${JSON.stringify(branch)}));`,
    ],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  )

test.each([
  'br-orange-king-ak6x0qwa',
  'br-nameless-thunder-akauizrh',
  'br-cool-math-akloyox0',
  'br-raspy-sound-akbjvszs',
  "br-test'; DROP TABLE patients; --",
  '',
])(
  'offline preparation refuses a shared target or invalid branch: %s',
  (branch) => {
    expect(() => build('buildCareFoundationTestBundle', branch)).toThrow()
  },
)

test('the generated manual-test bundle verifies the original managed SQL and never writes a ledger receipt', async () => {
  await apply('059-append-only-audit-history')
  await db.exec(
    readFileSync(
      'src/_tests_/fixtures/care-foundation-parent-policies.sql',
      'utf8',
    ),
  )
  await db.exec(`CREATE TABLE schema_migrations(migration_id text PRIMARY KEY);
    INSERT INTO schema_migrations VALUES('057'),('058'),('059');
    SELECT set_config('neon.branch_id','br-synthetic-care',false)`)
  const bundle = build('buildCareFoundationTestBundle', 'br-synthetic-care')
  const [{ database }] = (
    await db.query<{ database: string }>(
      'SELECT current_database() AS database',
    )
  ).rows
  // PGlite's fixed database name is different; leave the branch/role/ledger and
  // verifier guards intact while executing all unmodified managed migrations.
  const executed = await db.exec(
    bundle.replace(
      "current_database()<>'neondb'",
      `current_database()<>'${database}'`,
    ).replace("current_database()='neondb'", `current_database()='${database}'`),
  )
  expect(executed.at(-1)?.rows).toEqual([{
    verified: true, failed_migrations: [],
    test_result: '060-063 verified on the isolated test branch; no ledger receipts created',
  }])
  expect(
    (
      await db.query(
        'SELECT migration_id FROM schema_migrations ORDER BY migration_id',
      )
    ).rows,
  ).toEqual([
    { migration_id: '057' },
    { migration_id: '058' },
    { migration_id: '059' },
  ])
  expect(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM pg_policy WHERE polname='foundation_validation_owner'",
      )
    ).rows,
  ).toEqual([{ n: 0 }])
})

test('the final manual summary cannot report success for an unvalidated visit-task FK with historical orphans', async () => {
  await apply('059-append-only-audit-history')
  await through()
  await db.exec(`RESET ROLE;
    ALTER TABLE scheduled_visit_tasks DROP CONSTRAINT foundation_visit_task_visit;
    INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id) VALUES('${A}','${uuid(999)}');
    ALTER TABLE scheduled_visit_tasks ADD CONSTRAINT foundation_visit_task_visit
      FOREIGN KEY(agency_id,scheduled_visit_id) REFERENCES scheduled_visits(agency_id,id) ON DELETE CASCADE NOT VALID;
    SELECT set_config('neon.branch_id','br-synthetic-care',false)`)
  const [{ database }] = (await db.query<{ database: string }>('SELECT current_database() AS database')).rows
  const bundle = build('buildCareFoundationTestBundle', 'br-synthetic-care')
  const summary = bundle.slice(bundle.lastIndexOf('WITH committed_checks AS ('))
    .replace("current_database()='neondb'", `current_database()='${database}'`)
  const result = await db.query<{ verified: boolean; failed_migrations: string[]; test_result: string }>(summary)
  expect(result.rows).toEqual([{
    verified: false, failed_migrations: ['060'],
    test_result: 'NOT VERIFIED: inspect the target and failed migrations; do not promote or stamp receipts',
  }])
})

test('running the final manual summary after a rolled-back 060 cannot report success', async () => {
  await db.exec(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id) VALUES('${A}','${uuid(999)}')`)
  await expect(apply(migrations[0])).rejects.toMatchObject({ code: '23503' })
  await db.exec("RESET ROLE;SELECT set_config('neon.branch_id','br-synthetic-care',false)")
  const [{ database }] = (await db.query<{ database: string }>('SELECT current_database() AS database')).rows
  const bundle = build('buildCareFoundationTestBundle', 'br-synthetic-care')
  const summary = bundle.slice(bundle.lastIndexOf('WITH committed_checks AS ('))
    .replace("current_database()='neondb'", `current_database()='${database}'`)
  // The retained live verifier raises on missing required functions. An error
  // is fail-closed too: it must never fall through to a constant success label.
  await expect(db.query(summary)).rejects.toThrow('protect_care_evidence')
})

test('the generated read-only preflight raises on an orphan count instead of implying success', async () => {
  await db.exec(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id) VALUES('${A}','${uuid(999)}');
    RESET ROLE;SELECT set_config('neon.branch_id','br-synthetic-care',false)`)
  const [{ database }] = (await db.query<{ database: string }>('SELECT current_database() AS database')).rows
  const preflight = build('buildCareFoundationPreflight', 'br-synthetic-care')
    .replace("current_database()<>'neondb'", `current_database()<>'${database}'`)
  await expect(db.exec(preflight)).rejects.toThrow(/Preflight failed.*foundation_visit_task_visit.*1/)
  await db.exec('ROLLBACK')
  expect(Number((await db.query<{ count: number }>('SELECT count(*) FROM scheduled_visit_tasks')).rows[0].count)).toBe(1)
})

test('the generated read-only preflight succeeds with zero-count evidence on a consistent target', async () => {
  await db.exec("RESET ROLE;SELECT set_config('neon.branch_id','br-synthetic-care',false)")
  const [{ database }] = (await db.query<{ database: string }>('SELECT current_database() AS database')).rows
  const preflight = build('buildCareFoundationPreflight', 'br-synthetic-care')
    .replace("current_database()<>'neondb'", `current_database()<>'${database}'`)
  const results = await db.exec(preflight)
  const counts = results.flatMap(result => result.rows).filter(row => 'check_name' in row)
  expect(counts.length).toBeGreaterThan(0)
  expect(counts.every(row => Number(row.failures) === 0)).toBe(true)
})

test('wrong-target manual SQL aborts before changing schema or ledger', async () => {
  const bundle = build('buildCareFoundationTestBundle', 'br-synthetic-care')
  await expect(db.exec(bundle)).rejects.toThrow('Wrong database')
  await db.exec('ROLLBACK')
  expect(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM pg_constraint WHERE conname LIKE 'foundation_%'",
      )
    ).rows,
  ).toEqual([{ n: 0 }])
})

test('aggregate preflight counts discrepancies without returning records and requires read-all visibility', async () => {
  await db.exec(
    `UPDATE patient_addresses SET agency_id='${B}' WHERE id='${ADDRESS}'`,
  )
  const query = readFileSync(
    'scripts/database-migrations/care-foundation-preflight.sql',
    'utf8',
  )
  const result = await db.query<{ check_name: string; failures: number }>(query)
  expect(
    result.rows.every(
      (row) => Object.keys(row).join(',') === 'check_name,failures',
    ),
  ).toBe(true)
  expect(
    result.rows.find((row) => row.check_name === 'foundation_address_patient')
      ?.failures,
  ).toBe(1)
  expect(
    result.rows.filter((row) => row.failures > 0).map((row) => row.check_name),
  ).toEqual(['foundation_address_patient', 'foundation_visit_address'])
  expect(build('buildCareFoundationPreflight', 'br-synthetic-care')).toContain(
    'BEGIN READ ONLY;',
  )
  expect(build('buildCareFoundationPreflight', 'br-synthetic-care')).toContain(
    'rolbypassrls',
  )
})

test.each([
  [
    '062',
    'care-child-row-security',
    'exact_child_policy_definitions',
    `DROP POLICY care_addresses_read ON patient_addresses;
     CREATE POLICY care_addresses_read ON patient_addresses FOR SELECT TO mycaresight_app USING(true)`,
  ],
  [
    '062',
    'care-child-row-security',
    'exact_child_policy_definitions',
    'ALTER POLICY care_addresses_read ON patient_addresses TO PUBLIC',
  ],
  [
    '062',
    'care-child-row-security',
    'actor_function_definitions',
    `CREATE OR REPLACE FUNCTION protect_caregiver_self_update() RETURNS trigger LANGUAGE plpgsql
     SECURITY INVOKER SET search_path=pg_catalog,public AS $body$ BEGIN RETURN NEW; END $body$`,
  ],
  [
    '061',
    'care-evidence-retention',
    'retention_function_definitions',
    `CREATE OR REPLACE FUNCTION protect_care_evidence() RETURNS trigger LANGUAGE plpgsql
     SECURITY INVOKER SET search_path=pg_catalog,public AS $body$ BEGIN RETURN OLD; END $body$`,
  ],
  ['061', 'care-evidence-retention', 'retention_function_definitions',
    'ALTER FUNCTION protect_care_evidence() RESET search_path'],
  ['062', 'care-child-row-security', 'actor_function_definitions',
    'ALTER FUNCTION protect_caregiver_self_update() RESET search_path'],
  [
    '061',
    'care-evidence-retention',
    'generated_visit_subject',
    `ALTER TABLE internal_notes DROP COLUMN care_visit_id CASCADE;
     ALTER TABLE internal_notes ADD COLUMN care_visit_id uuid;
     ALTER TABLE internal_notes ADD CONSTRAINT foundation_note_visit
       FOREIGN KEY(agency_id,care_visit_id) REFERENCES scheduled_visits(agency_id,id)`,
  ],
  [
    '061',
    'care-evidence-retention',
    'visit_note_tenant_key',
    `ALTER TABLE internal_notes DROP CONSTRAINT foundation_note_visit;
     ALTER TABLE internal_notes ADD CONSTRAINT foundation_note_visit
       FOREIGN KEY(care_visit_id) REFERENCES scheduled_visits(id)`,
  ],
  [
    '063',
    'care-domain-and-read-indexes',
    'exact_domain_definitions',
    `ALTER TABLE patient_service_contracts DROP CONSTRAINT foundation_contract_domain;
     ALTER TABLE patient_service_contracts ADD CONSTRAINT foundation_contract_domain CHECK(true)`,
  ],
  [
    '063',
    'care-domain-and-read-indexes',
    'exact_read_index_definitions',
    'DROP INDEX foundation_audit_agency_page; CREATE INDEX foundation_audit_agency_page ON audit_log(id)',
  ],
  [
    '060',
    'care-parent-integrity',
    'foundation_address_patient',
    'ALTER TABLE patient_addresses ALTER CONSTRAINT foundation_address_patient DEFERRABLE INITIALLY DEFERRED',
  ],
  [
    '062',
    'care-child-row-security',
    'runtime_isolation',
    'RESET ROLE; ALTER ROLE mycaresight_app REPLICATION; SET ROLE mycaresight_schema_owner',
  ],
  [
    '062',
    'care-child-row-security',
    'helper_execute_boundary',
    'GRANT EXECUTE ON FUNCTION care_actor_can_read_client(uuid,uuid) TO PUBLIC',
  ],
])(
  'verifier %s rejects a weakened %s definition (%s)',
  async (id, name, assertion, mutation) => {
    await apply('059-append-only-audit-history')
    await through()
    await db.exec(mutation)
    const result = await db.query<Record<string, boolean>>(
      source(`${id}-verify-${name}`),
    )
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0][assertion]).toBe(false)
  },
)

test('062 rejects replication-enabled runtime roles before adding policies', async () => {
  await through(1)
  await db.exec(
    'RESET ROLE; ALTER ROLE mycaresight_app REPLICATION; SET ROLE mycaresight_schema_owner',
  )
  await expect(apply(migrations[2])).rejects.toThrow('isolated runtime roles')
  expect(
    (
      await db.query(
        "SELECT count(*)::integer AS n FROM pg_policy WHERE polname LIKE 'care_%'",
      )
    ).rows,
  ).toEqual([{ n: 0 }])
})
