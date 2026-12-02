/** @jest-environment node */
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { getSession } from '@/lib/auth'
import { changeClientStatus } from '@/lib/repositories/client-status'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/feature-access', () => ({ assertAgencyCapability: jest.fn().mockResolvedValue(undefined) }))
let db: PGlite
let queries: string[] = []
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
      const query = compile(this)
      queries.push(query)
      return db.query(query, parameters).then(result => result.rows).then(resolve, reject)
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
  endDate: future() })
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
    -- Match 008's real column grants; table-wide writes hid the missing 048 flag grant.
    REVOKE INSERT,UPDATE ON public.internal_notes FROM mycaresight_app;
    GRANT INSERT(agency_id,subject_type,subject_id,content,created_by,tagged_patient_id,tagged_caregiver_id),
      UPDATE(content,updated_by,updated_at,tagged_patient_id,tagged_caregiver_id) ON public.internal_notes TO mycaresight_app;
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
    ['050-client-service-dates.sql','050-verify-client-service-dates.sql'],['051-scheduled-client-status.sql','051-verify-scheduled-client-status.sql'],
    ['052-client-status-reason-insert-access.sql','052-verify-client-status-reason-insert-access.sql'],
    ['053-manual-client-status-only.sql','053-verify-manual-client-status-only.sql']]) {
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
  queries = []
  jest.mocked(getSession).mockResolvedValue({ user: { id: owner }, profile: { role: 'company_owner', agency_id: agency } } as Awaited<ReturnType<typeof getSession>>)
})
afterAll(async () => { await db.close() })

test('missing status-reason INSERT permission reproduces the failure; 052 repairs it without broadening other writes', async () => {
  const info = jest.spyOn(console,'info').mockImplementation(() => {})
  try {
    await db.exec('REVOKE INSERT(is_status_reason) ON public.internal_notes FROM mycaresight_app')
    await expect(changeClientStatus({ ...input(), endDate: '2026-11-30' })).rejects.toThrow('Client status note failed')
    expect((await db.query('SELECT status,service_end_date FROM patients WHERE id=$1', [patient])).rows[0])
      .toEqual({ status: 'active', service_end_date: null })
    expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({ n: 0 })
    expect((await db.query('SELECT count(*)::int n FROM audit_log')).rows[0]).toEqual({ n: 0 })
    const output = info.mock.calls.map(([line]) => JSON.parse(String(line).replace('[database] ','')))
    expect(output).toContainEqual(expect.objectContaining({ stage: 'client-status-note', codes: ['42501'], categories: ['permission'] }))
    for (const privateValue of [patient,agency,owner,'Synthetic protected reason']) expect(JSON.stringify(output)).not.toContain(privateValue)
    await db.exec('BEGIN; SET LOCAL ROLE mycaresight_schema_owner')
    await db.exec(readFileSync('scripts/migrations/052-client-status-reason-insert-access.sql','utf8'))
    await expect(db.exec('SELECT 1/0')).rejects.toThrow()
    await db.exec('ROLLBACK')
    expect((await db.query("SELECT has_column_privilege('mycaresight_app','internal_notes','is_status_reason','INSERT') AS allowed")).rows[0])
      .toEqual({ allowed: false })
    await db.exec('BEGIN; SET LOCAL ROLE mycaresight_schema_owner')
    await db.exec(readFileSync('scripts/migrations/052-client-status-reason-insert-access.sql','utf8'))
    const verification = await db.exec(readFileSync('scripts/migrations/052-verify-client-status-reason-insert-access.sql','utf8'))
    expect(Object.values(verification.at(-1)!.rows[0]).every(value => value === true)).toBe(true)
    await db.exec('COMMIT')
    expect((await db.query("SELECT has_column_privilege('mycaresight_app','internal_notes','is_status_reason','UPDATE') AS marker_update,has_table_privilege('mycaresight_app','internal_notes','INSERT') AS full_insert")).rows[0])
      .toEqual({ marker_update: false, full_insert: false })
    expect(await changeClientStatus({ ...input(), endDate: '2026-11-30' })).toMatchObject({ status: 'on_hold', serviceEndDate: '2026-11-30' })
    await expect(db.query("UPDATE internal_notes SET is_status_reason=false")).rejects.toThrow('retained as history')
  } finally { info.mockRestore() }
})

test.each(['2026-11-30','2999-01-01',new Date().toISOString().slice(0,10)])('manual End Date %s applies immediately without a scheduler', async endDate => {
  expect(await changeClientStatus({ ...input(), endDate })).toEqual({ status: 'on_hold', serviceEndDate: endDate, changed: true })
  expect((await db.query('SELECT status,service_end_date::text FROM patients WHERE id=$1',[patient])).rows[0]).toEqual({ status:'on_hold',service_end_date:endDate })
  expect((await db.query('SELECT count(*)::int n FROM patient_status_schedules')).rows[0]).toEqual({n:0})
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({n:1})
  expect(queries.join(' ')).not.toMatch(/patient_status_schedules|client_status_worker_health/)
  const audit = JSON.stringify((await db.query('SELECT details FROM audit_log')).rows)
  expect(audit).not.toContain('Synthetic protected reason')
  expect(audit).not.toContain(endDate)
})

test('replaying a manual save does not duplicate notes or audits', async () => {
  const saved = await changeClientStatus(input())
  const audit = (await db.query('SELECT count(*)::int n FROM audit_log')).rows
  expect(await changeClientStatus(input())).toEqual({...saved,changed:false})
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({n:1})
  expect((await db.query('SELECT count(*)::int n FROM audit_log')).rows).toEqual(audit)
})

test('an old scheduling dialog must refresh instead of silently applying its future status now', async () => {
  await expect(changeClientStatus({...input(),requestId:id(100),timeZone:'UTC'})).rejects.toThrow('Refresh the page')
  expect(queries).toHaveLength(0)
  expect((await db.query('SELECT status FROM patients WHERE id=$1',[patient])).rows[0]).toEqual({status:'active'})
})

test('future end-date corrections are immediate, reasoned and guarded against stale overwrites', async () => {
  await changeClientStatus({...input(),endDate:'2999-01-01'})
  await expect(changeClientStatus({...input(),expectedStatus:'on_hold',expectedEndDate:'2999-01-02',endDate:'2999-02-01'})).rejects.toThrow('end date changed')
  expect(await changeClientStatus({...input(),expectedStatus:'on_hold',expectedEndDate:'2999-01-01',endDate:'2999-02-01'})).toMatchObject({status:'on_hold',serviceEndDate:'2999-02-01'})
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({n:2})
})

test('tenant, active membership and first service date restrictions remain enforced', async () => {
  await expect(changeClientStatus({...input(),patientId:otherPatient})).rejects.toThrow('not authorized')
  await db.query('UPDATE patients SET service_start_date=$1::date WHERE id=$2',['2999-01-02',patient])
  await expect(changeClientStatus({...input(),endDate:'2999-01-01'})).rejects.toThrow('before the first service')
  await db.query('UPDATE user_profiles SET is_active=false WHERE id=$1',[owner])
  await expect(changeClientStatus(input())).rejects.toThrow('Forbidden')
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({n:0})
})

async function legacyPlan() {
  const note = (await db.query<{id:string}>("INSERT INTO internal_notes(agency_id,subject_type,subject_id,content,created_by,is_status_reason) VALUES($1,'patient',$2,'Synthetic legacy reason',$3,true) RETURNING id",[agency,patient,owner])).rows[0]
  await db.query("INSERT INTO patient_status_schedules(id,agency_id,patient_id,requested_by,request_id,expected_status,target_status,end_date,time_zone,reason_note_id) VALUES($1,$2,$3,$4,$5,'active','on_hold',current_date,'UTC',$6)",[id(200),agency,patient,owner,id(201),note.id])
}

test('053 preserves legacy plans and history, but old workers and applications cannot apply/create them', async () => {
  await legacyPlan()
  await db.exec('BEGIN; SET LOCAL ROLE mycaresight_schema_owner')
  await db.exec(readFileSync('scripts/migrations/053-manual-client-status-only.sql','utf8'))
  const verification = await db.exec(readFileSync('scripts/migrations/053-verify-manual-client-status-only.sql','utf8'))
  expect(Object.values(verification.at(-1)!.rows[0]).every(value=>value===true)).toBe(true)
  await db.exec('COMMIT; SET SESSION AUTHORIZATION mycaresight_jobs')
  await expect(db.query('SELECT * FROM apply_due_client_status_schedules(100)')).rejects.toThrow()
  await db.exec('SET SESSION AUTHORIZATION postgres; SET SESSION AUTHORIZATION mycaresight_app')
  await expect(db.query("INSERT INTO patient_status_schedules(agency_id) VALUES($1)",[agency])).rejects.toThrow()
  await db.exec('SET SESSION AUTHORIZATION postgres; SET ROLE mycaresight_schema_owner')
  await expect(db.query('SELECT * FROM apply_due_client_status_schedules(100)')).rejects.toThrow('processing is retired')
  await db.exec('RESET ROLE')
  // Simulate an older body retaining execution access: its removed forced-RLS
  // health policy still prevents any automatic status/date mutation.
  const previous = readFileSync('scripts/migrations/051-scheduled-client-status.sql','utf8')
  const from = previous.indexOf('CREATE FUNCTION public.apply_due_client_status_schedules(')
  const to = previous.indexOf('REVOKE ALL ON FUNCTION public.apply_due_client_status_schedules',from)
  await db.exec(previous.slice(from,to).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION'))
  await db.exec('GRANT EXECUTE ON FUNCTION public.apply_due_client_status_schedules(integer) TO mycaresight_jobs; SET SESSION AUTHORIZATION mycaresight_jobs')
  await expect(db.query('SELECT * FROM apply_due_client_status_schedules(100)')).rejects.toThrow()
  await db.exec('SET SESSION AUTHORIZATION postgres; BEGIN; SET LOCAL ROLE mycaresight_schema_owner')
  await db.exec(readFileSync('scripts/migrations/053-manual-client-status-only.sql','utf8'))
  await db.exec('COMMIT')
  expect((await db.query('SELECT state FROM patient_status_schedules')).rows).toEqual([{state:'pending'}])
  expect((await db.query('SELECT status FROM patients WHERE id=$1',[patient])).rows[0]).toEqual({status:'active'})
  expect(await changeClientStatus({...input(),status:'inactive',endDate:'2999-01-01'})).toMatchObject({status:'inactive'})
  expect((await db.query('SELECT state FROM patient_status_schedules')).rows).toEqual([{state:'pending'}])
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({n:2})
})

test('manual audit failure rolls back status, end date and permanent note', async () => {
  await db.exec("CREATE FUNCTION synthetic_manual_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.details->>'operation'='change_client_status' THEN RAISE EXCEPTION 'Synthetic failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER synthetic_manual_audit_failure BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION synthetic_manual_audit_failure()")
  try { await expect(changeClientStatus(input())).rejects.toThrow('Synthetic failure') }
  finally { await db.exec('DROP TRIGGER synthetic_manual_audit_failure ON audit_log; DROP FUNCTION synthetic_manual_audit_failure()') }
  expect((await db.query('SELECT status,service_end_date FROM patients WHERE id=$1',[patient])).rows[0]).toEqual({status:'active',service_end_date:null})
  expect((await db.query('SELECT count(*)::int n FROM internal_notes')).rows[0]).toEqual({n:0})
  expect((await db.query('SELECT count(*)::int n FROM audit_log')).rows[0]).toEqual({n:0})
})

})
