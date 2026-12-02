/** @jest-environment node */
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import sql from '@/db'
import { firstRecordedClientServiceDate } from '@/lib/repositories/client-service-dates'
import { localDateInputValue, calendarDateInTimeZone } from '@/lib/format-date'
import { clientStatusChangeSchema } from '@/lib/schemas/client-status'
import { normalizeDatabaseRows } from '@/lib/database-date-contract'

jest.mock('server-only', () => ({}), { virtual: true })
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
  return { __esModule: true, default: tag }
})
const id = (value: number) => `96000000-0000-4000-8000-${String(value).padStart(12, '0')}`
const agency = id(1), otherAgency = id(2), patient = id(3), otherPatient = id(4)
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`CREATE ROLE mycaresight_app; CREATE ROLE mycaresight_jobs; CREATE ROLE mycaresight_schema_owner;
    GRANT ALL ON SCHEMA public TO mycaresight_schema_owner; SET ROLE mycaresight_schema_owner;
    CREATE TABLE patients(id uuid PRIMARY KEY,agency_id uuid,created_at timestamptz DEFAULT now());
    CREATE TABLE scheduled_visits(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,status text,visit_timezone text);
    CREATE TABLE visit_time_entries(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,scheduled_visit_id uuid,
      clock_in_time timestamptz,adjusted_start_time timestamptz);
    ALTER TABLE patients ENABLE ROW LEVEL SECURITY; ALTER TABLE patients FORCE ROW LEVEL SECURITY;
    ALTER TABLE scheduled_visits ENABLE ROW LEVEL SECURITY; ALTER TABLE scheduled_visits FORCE ROW LEVEL SECURITY;
    ALTER TABLE visit_time_entries ENABLE ROW LEVEL SECURITY; ALTER TABLE visit_time_entries FORCE ROW LEVEL SECURITY;
    CREATE POLICY patient_scope ON patients TO mycaresight_app USING (agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    CREATE POLICY visit_scope ON scheduled_visits TO mycaresight_app USING (agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    CREATE POLICY entry_scope ON visit_time_entries TO mycaresight_app USING (agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO mycaresight_app; RESET ROLE;
    INSERT INTO patients(id,agency_id) VALUES ('${patient}','${agency}'),('${otherPatient}','${otherAgency}');
    BEGIN; SET LOCAL ROLE mycaresight_schema_owner;`)
  await db.exec(readFileSync('scripts/migrations/051-scheduled-client-status.sql', 'utf8').split('-- BEGIN SHARED FIRST SERVICE FUNCTION (also used by synthetic schema fixtures)')[1].split('-- END SHARED FIRST SERVICE FUNCTION')[0])
  await db.exec(readFileSync('scripts/migrations/050-client-service-dates.sql', 'utf8'))
  const evidence = await db.exec(readFileSync('scripts/migrations/050-verify-client-service-dates.sql', 'utf8'))
  expect(evidence.at(-1)!.rows).toHaveLength(1)
  expect(Object.values(evidence.at(-1)!.rows[0])).toEqual(expect.arrayContaining([true]))
  expect(Object.values(evidence.at(-1)!.rows[0]).every(value => value === true)).toBe(true)
  await db.exec('COMMIT')
}, 60000)
beforeEach(async () => {
  await db.exec('BEGIN')
  await db.query("SELECT set_config('app.current_agency_id',$1,true)", [agency])
})
afterEach(async () => { await db.exec('ROLLBACK; RESET ROLE') })
afterAll(async () => { await db.close() })
async function readFirstDate(patientId = patient) {
  await db.exec('SET LOCAL ROLE mycaresight_app')
  const rows = await sql`SELECT p.service_start_date,p.service_end_date,${firstRecordedClientServiceDate()} AS first_visit_date
    FROM public.patients p WHERE p.id=${patientId}::uuid`
  return normalizeDatabaseRows(rows, { dates: ['service_start_date', 'service_end_date', 'first_visit_date'] })
}
async function visit(number: number, status: string, clock: string | null, adjusted: string | null = null, zone: string | null = 'America/Los_Angeles') {
  await db.query('INSERT INTO scheduled_visits VALUES ($1,$2,$3,$4,$5)', [id(number), agency, patient, status, zone])
  await db.query('INSERT INTO visit_time_entries VALUES ($1,$2,$3,$4,$5,$6)', [id(number + 100), agency, patient, id(number), clock, adjusted])
}

test('migration leaves historic service dates unknown and protects creation time and tenant scope', async () => {
  expect((await readFirstDate())[0]).toEqual({ service_start_date: null, service_end_date: null, first_visit_date: null })
  expect(await readFirstDate(otherPatient)).toEqual([])
  await expect(db.query('UPDATE patients SET created_at=now() WHERE id=$1', [patient])).rejects.toThrow()
})

test('first service uses actual time in the visit zone; future schedules and cancelled visits do not count', async () => {
  await visit(10, 'scheduled', null)
  await visit(11, 'cancelled', '2026-11-01T02:00:00Z')
  await visit(12, 'completed', '2026-11-22T03:00:00Z')
  await visit(13, 'in_progress', '2026-11-23T03:00:00Z')
  const row = (await readFirstDate())[0]
  expect(row.first_visit_date).toBe('2026-11-21')
})

test('approved corrected time can move the first date, while a manual historical date remains separate', async () => {
  await visit(10, 'completed', '2026-11-22T03:00:00Z', '2026-11-21T03:00:00Z')
  expect((await readFirstDate())[0].first_visit_date).toBe('2026-11-20')
  await db.query('UPDATE patients SET service_start_date=$1 WHERE id=$2', ['2026-10-01', patient])
  expect((await readFirstDate())[0]).toMatchObject({ service_start_date: '2026-10-01', first_visit_date: '2026-11-20' })
})

test('unknown visit timezone does not invent a calendar day', async () => {
  await visit(10, 'completed', '2026-11-22T03:00:00Z', null, null)
  expect((await readFirstDate())[0].first_visit_date).toBeNull()
})

test('calendar input defaults follow the local day rather than the UTC date string', () => {
  const day = new Date(2026, 10, 21, 23, 30)
  expect(localDateInputValue(day)).toBe('2026-11-21')
  const instant = new Date('2026-11-22T05:00:00Z')
  expect(calendarDateInTimeZone('America/Los_Angeles', instant)).toBe('2026-11-21')
  expect(calendarDateInTimeZone('UTC', instant)).toBe('2026-11-22')
})

test('past and future dates are accepted, while invalid zones fail without raw Intl errors', () => {
  const input = { patientId: patient, expectedStatus: 'active', status: 'on_hold', reason: 'Synthetic reason', endDate: '2999-01-01', timeZone: 'America/Los_Angeles' }
  expect(clientStatusChangeSchema.safeParse(input).success).toBe(true)
  expect(clientStatusChangeSchema.safeParse({ ...input, endDate: '2026-11-01', timeZone: 'Synthetic/Invalid' }).success).toBe(false)
})
