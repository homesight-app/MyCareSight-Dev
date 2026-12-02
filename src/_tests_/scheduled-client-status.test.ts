/** @jest-environment node */
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { getSession } from '@/lib/auth'
import { changeClientStatus } from '@/lib/repositories/client-status'
import { cancelClientStatusSchedule } from '@/lib/repositories/client-status-schedules'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/feature-access', () => ({ assertAgencyCapability: jest.fn().mockResolvedValue(undefined) }))
let db: PGlite
jest.mock('@/db', () => {
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values,
    then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
      const parameters: unknown[] = []
      const compile = (part: { strings: readonly string[]; values: unknown[] }): string => part.strings.reduce((result, text, index) => {
        if (index === part.values.length) return result + text
        const value = part.values[index]
        if (value && typeof value === 'object' && 'strings' in value && 'values' in value) return result + text + compile(value as typeof part)
        parameters.push(value); return result + text + '$' + parameters.length
      }, '')
      return db.query(compile(this), parameters).then(result => result.rows).then(resolve, reject)
    },
  })
  return { __esModule: true, default: tag, withActorContext: async (_id: string, run: () => unknown) => run(),
    withUserContext: async (id: string, role: string, agency: string, run: () => unknown) => {
      await db.exec('BEGIN; SET LOCAL ROLE mycaresight_app')
      try {
        await db.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.current_user_role',$2,true),set_config('app.current_agency_id',$3,true)", [id, role, agency])
        const result = await run(); await db.exec('COMMIT'); return result
      } catch (error) { await db.exec('ROLLBACK'); throw error }
    },
  }
})
const id = (value: number) => `94000000-0000-4000-8000-${String(value).padStart(12, '0')}`
const owner = id(1), agency = id(2), patient = id(3), otherAgency = id(4), otherPatient = id(5), planId = id(6)
const future = () => new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
const input = () => ({ patientId: patient, status: 'on_hold', expectedStatus: 'active', reason: 'Synthetic protected reason',
  endDate: future(), timeZone: 'UTC', requestId: id(100), expectedScheduleId: null })
describe.each([
  { enabled: false, forced: false },
  { enabled: true, forced: false },
  { enabled: true, forced: true },
])('audit baseline enabled=$enabled forced=$forced', auditBaseline => {
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE ROLE mycaresight_schema_owner NOLOGIN NOBYPASSRLS;
    CREATE ROLE mycaresight_app LOGIN NOBYPASSRLS; CREATE ROLE mycaresight_jobs LOGIN NOINHERIT NOBYPASSRLS;
    GRANT ALL ON SCHEMA public TO mycaresight_schema_owner; SET ROLE mycaresight_schema_owner;
    CREATE TABLE agencies(id uuid PRIMARY KEY,plan_id uuid);
    CREATE TABLE user_profiles(id uuid PRIMARY KEY,agency_id uuid,role text,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE plan_capabilities(plan_id uuid,capability_key text);
    CREATE TABLE capability_catalog(key text PRIMARY KEY,is_active boolean);
    CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid,status text DEFAULT 'active',created_at timestamptz DEFAULT now(),updated_at timestamptz,
      CONSTRAINT patients_status_check CHECK(status IN ('pending','active','inactive')));
    CREATE TABLE internal_notes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,subject_type text,subject_id uuid,
      content text,created_by uuid,updated_by uuid,updated_at timestamptz,tagged_patient_id uuid,tagged_caregiver_id uuid);
    CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    CREATE TABLE scheduled_visits(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,status text,visit_timezone text);
    CREATE TABLE visit_time_entries(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,scheduled_visit_id uuid,clock_in_time timestamptz,adjusted_start_time timestamptz);
    CREATE TABLE caregiver_members(id uuid,agency_id uuid);
    CREATE TABLE applications(id uuid,agency_id uuid); CREATE TABLE application_steps(id uuid,application_id uuid);
    CREATE TABLE application_documents(id uuid,application_id uuid); CREATE TABLE application_playbook_items(id uuid,application_id uuid);
    CREATE FUNCTION skill_actor_can_manage_agency(agency uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT EXISTS(SELECT 1 FROM user_profiles actor JOIN user_agency_roles m ON m.user_id=actor.id AND m.agency_id=actor.agency_id AND m.role=actor.role
        WHERE actor.id=nullif(current_setting('app.current_user_id',true),'')::uuid AND actor.agency_id=agency
        AND actor.is_active AND actor.role IN ('company_owner','care_coordinator') AND m.status='active') $$;
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO mycaresight_app;
    RESET ROLE;`)
  for (const table of ['agencies', 'patients', 'internal_notes', 'audit_log', 'scheduled_visits', 'visit_time_entries', 'user_profiles', 'user_agency_roles', 'plan_capabilities', 'capability_catalog']) {
    if (table !== 'audit_log' || auditBaseline.enabled) await db.exec(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`)
    if (table !== 'audit_log' || auditBaseline.forced) await db.exec(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`)
    const predicate = table === 'user_profiles' ? "id=nullif(current_setting('app.current_user_id',true),'')::uuid"
      : table === 'user_agency_roles' ? "user_id=nullif(current_setting('app.current_user_id',true),'')::uuid"
      : table === 'agencies' ? "id=nullif(current_setting('app.current_agency_id',true),'')::uuid"
      : ['plan_capabilities', 'capability_catalog'].includes(table) ? 'true'
      : "agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid"
    await db.exec(`CREATE POLICY fixture_app_scope ON ${table} TO mycaresight_app USING(${predicate}) WITH CHECK(${predicate})`)
  }
  for (const [migration, verifier] of [['048-client-lifecycle-statuses.sql','048-verify-client-lifecycle-statuses.sql'],
    ['050-client-service-dates.sql','050-verify-client-service-dates.sql'],['051-scheduled-client-status.sql','051-verify-scheduled-client-status.sql']]) {
    await db.exec('BEGIN; SET LOCAL ROLE mycaresight_schema_owner')
    await db.exec(readFileSync('scripts/migrations/' + migration, 'utf8'))
    if (migration === '051-scheduled-client-status.sql') {
      // Exercise the real verifier against an unintended flag change, then restore
      // the genuine migration baseline before normal verification/commit.
      await db.exec('SAVEPOINT synthetic_audit_flag_change')
      await db.exec(`ALTER TABLE public.audit_log ${auditBaseline.enabled ? 'DISABLE' : 'ENABLE'} ROW LEVEL SECURITY`)
      const changed = await db.exec(readFileSync('scripts/migrations/' + verifier, 'utf8'))
      expect(changed.at(-1)!.rows[0].audit_security_baseline_preserved).toBe(false)
      await db.exec('ROLLBACK TO SAVEPOINT synthetic_audit_flag_change; RELEASE SAVEPOINT synthetic_audit_flag_change')
    }
    const result = await db.exec(readFileSync('scripts/migrations/' + verifier, 'utf8'))
    for (const value of Object.values(result.at(-1)!.rows[0])) expect(value === true || value === 0).toBe(true)
    await db.exec('COMMIT')
  }
}, 60000)
beforeEach(async () => {
  await db.exec('SET SESSION AUTHORIZATION postgres; RESET ROLE; TRUNCATE agencies,user_profiles,user_agency_roles,plan_capabilities,capability_catalog,patients,internal_notes,audit_log,client_status_worker_health CASCADE')
  await db.query('INSERT INTO agencies VALUES ($1,$3),($2,$3)', [agency, otherAgency, planId])
  await db.query("INSERT INTO user_profiles VALUES ($1,$2,'company_owner',true)", [owner, agency])
  await db.query("INSERT INTO user_agency_roles VALUES ($1,$2,'company_owner','active')", [owner, agency])
  await db.query("INSERT INTO plan_capabilities VALUES ($1,'client_management')", [planId])
  await db.exec("INSERT INTO capability_catalog VALUES ('client_management',true)")
  await db.query("INSERT INTO patients(id,agency_id,status) VALUES ($1,$3,'active'),($2,$4,'active')", [patient, otherPatient, agency, otherAgency])
  await db.exec('INSERT INTO client_status_worker_health VALUES(true,clock_timestamp())')
  jest.mocked(getSession).mockResolvedValue({ user: { id: owner }, profile: { role: 'company_owner', agency_id: agency } } as Awaited<ReturnType<typeof getSession>>)
})
afterAll(async () => { await db.close() })

test('migration retains the actual audit flags and forced patient/note protection', async () => {
  const rows = (await db.query('SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid IN ($1::regclass,$2::regclass,$3::regclass) ORDER BY relname',
    ['public.audit_log','public.internal_notes','public.patients'])).rows
  expect(rows).toEqual([
    { relname: 'audit_log', relrowsecurity: auditBaseline.enabled, relforcerowsecurity: auditBaseline.forced },
    { relname: 'internal_notes', relrowsecurity: true, relforcerowsecurity: true },
    { relname: 'patients', relrowsecurity: true, relforcerowsecurity: true },
  ])
})

test.each(['patients','internal_notes'])('migration still rejects missing forced protection on %s', async table => {
  await db.exec(`BEGIN; ALTER TABLE public.${table} NO FORCE ROW LEVEL SECURITY; SET LOCAL ROLE mycaresight_schema_owner`)
  try {
    await expect(db.exec(readFileSync('scripts/migrations/051-scheduled-client-status.sql', 'utf8')))
      .rejects.toThrow(`051 requires forced RLS on public.${table}.`)
  } finally { await db.exec('ROLLBACK') }
})
async function worker() {
  await db.exec('SET SESSION AUTHORIZATION mycaresight_jobs')
  try { return (await db.query('SELECT * FROM public.apply_due_client_status_schedules(100)')).rows[0] }
  finally { await db.exec('SET SESSION AUTHORIZATION postgres; RESET ROLE') }
}
async function makeDue(scheduleId: string) {
  // Only the isolated synthetic superuser changes the fixture's clock boundary.
  await db.query("UPDATE patient_status_schedules SET end_date=(clock_timestamp() AT TIME ZONE time_zone)::date WHERE id=$1", [scheduleId])
}

test('future change leaves the current patient active, writes a durable plan/reason, and replays without duplication', async () => {
  const saved = await changeClientStatus(input())
  expect(saved).toMatchObject({ status: 'active', serviceEndDate: null, scheduled: true })
  expect(saved.pendingChange?.endDate).toBe(future())
  expect((await db.query('SELECT status,service_end_date FROM patients WHERE id=$1', [patient])).rows[0]).toEqual({ status: 'active', service_end_date: null })
  expect((await changeClientStatus(input())).pendingChange?.id).toBe(saved.pendingChange?.id)
  expect((await db.query('SELECT count(*)::int n FROM patient_status_schedules')).rows[0]).toEqual({ n: 1 })
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({ n: 1 })
  expect(JSON.stringify((await db.query('SELECT details FROM audit_log')).rows)).not.toContain('Synthetic protected reason')
})

test('worker applies only due changes with atomic history/audit and is idempotent', async () => {
  const saved = await changeClientStatus(input())
  expect(await worker()).toEqual({ examined_count: 0, applied_count: 0, skipped_count: 0 })
  await makeDue(saved.pendingChange!.id)
  expect(await worker()).toEqual({ examined_count: 1, applied_count: 1, skipped_count: 0 })
  expect((await db.query('SELECT status,service_end_date::text FROM patients WHERE id=$1', [patient])).rows[0])
    .toMatchObject({ status: 'on_hold', service_end_date: expect.any(String) })
  expect((await db.query('SELECT state FROM patient_status_schedules')).rows[0]).toEqual({ state: 'applied' })
  const count = (await db.query('SELECT count(*)::int n FROM internal_notes')).rows
  expect(count).toEqual([{ n: 2 }])
  expect(await worker()).toEqual({ examined_count: 0, applied_count: 0, skipped_count: 0 })
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows).toEqual(count)
})

test('unhealthy worker and foreign-agency requests cannot create future plans', async () => {
  await db.exec('DELETE FROM client_status_worker_health')
  await expect(changeClientStatus(input())).rejects.toThrow('enabled and healthy')
  await expect(changeClientStatus({ ...input(), patientId: otherPatient })).rejects.toThrow('not authorized')
  expect((await db.query('SELECT count(*)::int n FROM patient_status_schedules')).rows[0]).toEqual({ n: 0 })
})

test.each(['requester','capability','client'])('due request with revoked or stale %s is retained for review without changing the patient', async reason => {
  const saved = await changeClientStatus(input())
  await makeDue(saved.pendingChange!.id)
  if (reason === 'requester') await db.query('UPDATE user_profiles SET is_active=false WHERE id=$1', [owner])
  if (reason === 'capability') await db.exec('UPDATE capability_catalog SET is_active=false')
  if (reason === 'client') await db.query("UPDATE patients SET status='inactive' WHERE id=$1", [patient])
  expect(await worker()).toEqual({ examined_count: 1, applied_count: 0, skipped_count: 1 })
  expect((await db.query('SELECT state FROM patient_status_schedules')).rows[0]).toEqual({ state: reason === 'client' ? 'stale' : 'blocked' })
})

test('reviewed cancellation preserves patient status; blind replacement is rejected', async () => {
  const saved = await changeClientStatus(input())
  await expect(changeClientStatus({ ...input(), requestId: id(101) })).rejects.toThrow('needs review')
  await cancelClientStatusSchedule(patient, saved.pendingChange!.id)
  expect((await db.query('SELECT status FROM patients WHERE id=$1', [patient])).rows[0]).toEqual({ status: 'active' })
  expect((await db.query('SELECT state FROM patient_status_schedules')).rows[0]).toEqual({ state: 'cancelled' })
  expect(await worker()).toEqual({ examined_count: 0, applied_count: 0, skipped_count: 0 })
})

test('runtime roles cannot call owner processing or mutate planned dates/health directly', async () => {
  const saved = await changeClientStatus(input())
  await db.exec('SET SESSION AUTHORIZATION mycaresight_app')
  await expect(db.query('SELECT * FROM apply_due_client_status_schedules(100)')).rejects.toThrow()
  await expect(db.query('UPDATE patient_status_schedules SET end_date=current_date WHERE id=$1', [saved.pendingChange!.id])).rejects.toThrow()
  await expect(db.query('UPDATE client_status_worker_health SET last_seen_at=now()')).rejects.toThrow()
  await db.exec('SET SESSION AUTHORIZATION postgres; SET SESSION AUTHORIZATION mycaresight_jobs')
  await expect(db.query('SELECT content FROM internal_notes')).rejects.toThrow()
  await expect(db.query("UPDATE patients SET status='inactive'")).rejects.toThrow()
  await db.exec('SET SESSION AUTHORIZATION postgres; RESET ROLE')
})

test.each([null, 0, 101])('worker refuses unbounded or invalid batch limit %s', async limit => {
  await db.exec('SET SESSION AUTHORIZATION mycaresight_jobs')
  try { await expect(db.query('SELECT * FROM public.apply_due_client_status_schedules($1::int)', [limit])).rejects.toThrow('bounded batch') }
  finally { await db.exec('SET SESSION AUTHORIZATION postgres; RESET ROLE') }
})

test('a reviewed replacement retains both reasons and only the latest plan remains pending', async () => {
  const original = await changeClientStatus(input())
  const replacement = await changeClientStatus({ ...input(), requestId: id(101), expectedScheduleId: original.pendingChange!.id, status: 'inactive' })
  expect(replacement).toMatchObject({ status: 'active', scheduled: true, pendingChange: { targetStatus: 'inactive' } })
  expect((await db.query('SELECT state FROM patient_status_schedules ORDER BY created_at,id')).rows).toEqual([{ state: 'cancelled' }, { state: 'pending' }])
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({ n: 3 })
  await expect(changeClientStatus(input())).rejects.toThrow('replaced or cancelled')
})

test('future calendar dates become midnight in their reviewed zone, including daylight-saving offsets', async () => {
  const winter = await changeClientStatus({ ...input(), endDate: '2999-01-15', timeZone: 'America/Los_Angeles' })
  expect(winter.pendingChange?.effectiveAt).toBe('2999-01-15T08:00:00.000Z')
  const summer = await changeClientStatus({ ...input(), requestId: id(101), expectedScheduleId: winter.pendingChange!.id,
    endDate: '2999-07-15', timeZone: 'America/Los_Angeles' })
  expect(summer.pendingChange?.effectiveAt).toBe('2999-07-15T07:00:00.000Z')
  expect(summer.status).toBe('active')
})

test('a first service date changed after planning blocks the due change without rewriting the client', async () => {
  const saved = await changeClientStatus(input())
  await makeDue(saved.pendingChange!.id)
  await db.query('UPDATE patients SET service_start_date=$1::date WHERE id=$2', [future(), patient])
  expect(await worker()).toEqual({ examined_count: 1, applied_count: 0, skipped_count: 1 })
  expect((await db.query('SELECT state,result_code FROM patient_status_schedules')).rows[0]).toEqual({ state: 'blocked', result_code: 'START_AFTER_END' })
  expect((await db.query('SELECT status,service_end_date FROM patients WHERE id=$1', [patient])).rows[0]).toEqual({ status: 'active', service_end_date: null })
})

test('a worker audit failure rolls back status, dates, notes, schedule state and heartbeat', async () => {
  const saved = await changeClientStatus(input())
  await makeDue(saved.pendingChange!.id)
  const oldHealth = (await db.query('SELECT last_seen_at FROM client_status_worker_health')).rows
  await db.exec(`CREATE FUNCTION synthetic_status_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.details->>'operation'='apply_scheduled_client_status' THEN RAISE EXCEPTION 'Synthetic failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER synthetic_status_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_status_audit_failure()`)
  try { await expect(worker()).rejects.toThrow('Synthetic failure') }
  finally { await db.exec('DROP TRIGGER synthetic_status_audit_failure ON audit_log; DROP FUNCTION synthetic_status_audit_failure()') }
  expect((await db.query('SELECT status,service_end_date FROM patients WHERE id=$1', [patient])).rows[0]).toEqual({ status: 'active', service_end_date: null })
  expect((await db.query('SELECT state FROM patient_status_schedules')).rows[0]).toEqual({ state: 'pending' })
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({ n: 1 })
  expect((await db.query('SELECT last_seen_at FROM client_status_worker_health')).rows).toEqual(oldHealth)
})
})
