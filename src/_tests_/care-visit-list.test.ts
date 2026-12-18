/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { selectCareVisitCalendarPage, selectCareVisitListPage } from '@/lib/repositories/care-visit-list'
import { readCaregiverRequestQueuePage, readPendingCaregiverRequestCounts, readResolvedCaregiverRequestCounts } from '@/lib/repositories/caregiver-request-queue'
import { CAREGIVER_REQUEST_PAGE_SIZE, VISIT_CALENDAR_PAGE_SIZE, VISIT_LIST_PAGE_SIZE, visitListQuerySchema } from '@/lib/schemas/visit-list'

jest.mock('server-only', () => ({}), { virtual: true })

let db: PGlite
jest.mock('@/db', () => {
  type SqlFragment = { strings: TemplateStringsArray; values: unknown[] }
  const collect = (strings: TemplateStringsArray, ...values: unknown[]) => ({
    strings, values,
    then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
      const parameters: unknown[] = []
      const compile = (part: SqlFragment): string => part.strings.reduce((result, chunk, index) => {
        if (index === part.values.length) return result + chunk
        const value = part.values[index]
        if (value && typeof value === 'object' && 'strings' in value && 'values' in value) {
          return result + chunk + compile(value as SqlFragment)
        }
        parameters.push(value)
        return result + chunk + '$' + parameters.length
      }, '')
      return db.query(compile(this), parameters).then(result => result.rows).then(resolve, reject)
    },
  })
  return { __esModule: true, default: collect }
})

const id = (value: number) => `8d000000-0000-4000-8000-${String(value).padStart(12, '0')}`
const agency = id(1)
const otherAgency = id(2)
const client = id(3)
const otherClient = id(4)
const week = '2026-12-28'

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE TABLE public.scheduled_visits(id uuid PRIMARY KEY, agency_id uuid, patient_id uuid, caregiver_member_id uuid,
      visit_date date, scheduled_start_time time, visit_type text, description text, notes text, status text, patient_address_id uuid);
    CREATE INDEX visit_agency_date ON public.scheduled_visits(agency_id,visit_date,scheduled_start_time,id);
    CREATE TABLE public.patients(id uuid PRIMARY KEY, agency_id uuid, first_name text, last_name text);
    CREATE TABLE public.caregiver_members(id uuid PRIMARY KEY, agency_id uuid, first_name text, last_name text);
    CREATE TABLE public.patient_addresses(id uuid PRIMARY KEY, agency_id uuid, city text, state text, label text, street_address text);
    CREATE TABLE public.scheduled_visit_tasks(agency_id uuid, scheduled_visit_id uuid, legacy_task_code text);
    CREATE TABLE public.task_catalog(id uuid PRIMARY KEY, name text, code text);
  `)
  await db.query(`INSERT INTO public.patients VALUES ($1,$2,'Synthetic','One'),($3,$4,'Synthetic','Other')`,
    [client, agency, otherClient, otherAgency])
  await db.query(`INSERT INTO public.scheduled_visits(id,agency_id,patient_id,visit_date,scheduled_start_time,status)
    SELECT ('8d000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
      CASE WHEN n=180 THEN $2::uuid ELSE $1::uuid END,
      CASE WHEN n=180 THEN $4::uuid ELSE $3::uuid END,
      CASE WHEN n=179 THEN '2026-12-27'::date ELSE '2026-12-28'::date END,
      '09:00'::time, CASE WHEN n=178 THEN 'voided' WHEN n=177 THEN NULL ELSE 'scheduled' END
    FROM generate_series(100,180) n`, [agency, otherAgency, client, otherClient])
  await db.query("INSERT INTO public.task_catalog VALUES ($1,'Synthetic Meal Preparation','meal')", [id(9)])
  await db.query("INSERT INTO public.scheduled_visit_tasks VALUES ($1,$2,$3)", [agency, id(174), 'am::' + id(9)])
  await db.query("UPDATE public.scheduled_visits SET notes='Literal %_ marker' WHERE id=$1", [id(175)])
}, 30_000)

afterAll(async () => db?.close())

test('pages stable agency visit IDs, excludes other dates and tenants, and clamps an expired page', async () => {
  const first = await selectCareVisitListPage(agency, visitListQuerySchema.parse({ week }))
  const last = await selectCareVisitListPage(agency, visitListQuerySchema.parse({ week, page: 99 }))
  expect(first.ids).toHaveLength(VISIT_LIST_PAGE_SIZE)
  expect(last).toMatchObject({ page: 1, totalCount: 78 })
  expect([...first.ids, ...last.ids]).toEqual(Array.from({ length: 78 }, (_, i) => id(100 + i)))
  const newest = await selectCareVisitListPage(agency, visitListQuerySchema.parse({ week, sort: 'newest' }))
  expect(newest.ids).toEqual(Array.from({ length: 50 }, (_, i) => id(177 - i)))
})

test('applies legacy status fallback, client and literal text filters before pagination', async () => {
  const unassigned = await selectCareVisitListPage(agency, visitListQuerySchema.parse({
    week, client, caregiver: 'none', status: 'unassigned',
  }))
  expect(unassigned.ids).toEqual([id(177)])
  const cases = [['meal preparation', [id(174)]], ['%_', [id(175)]], ['Synthetic Other', []]] as const
  for (const [search, ids] of cases) {
    const result = await selectCareVisitListPage(agency, visitListQuerySchema.parse({ week, page: 3, search }))
    expect(result).toEqual({ ids: [...ids], page: 0, totalCount: ids.length })
  }
})

test('calendar pages whole client weeks in stable order, with filters applied to all eligible clients', async () => {
  const calendarWeek = '2026-11-30'
  await db.query(`INSERT INTO public.patients
    SELECT ('8d000000-0000-4000-8000-' || lpad((1000+n)::text,12,'0'))::uuid,
           $1::uuid,'Synthetic','Client ' || lpad(n::text,2,'0') FROM generate_series(1,23) n`, [agency])
  await db.query(`INSERT INTO public.scheduled_visits(id,agency_id,patient_id,visit_date,scheduled_start_time,status)
    SELECT ('8d000000-0000-4000-8000-' || lpad((2000+10*n+day)::text,12,'0'))::uuid,
      $1::uuid,('8d000000-0000-4000-8000-' || lpad((1000+n)::text,12,'0'))::uuid,
      $2::date+day,'09:00','scheduled'
    FROM generate_series(1,23) n CROSS JOIN (VALUES (0),(6)) dates(day)`, [agency, calendarWeek])
  await db.query(`INSERT INTO public.scheduled_visits(id,agency_id,patient_id,visit_date,status)
    VALUES($1,$2,$3,$4,'scheduled'),($5,$6,$7,$8,'scheduled')`,
  [id(3000),otherAgency,otherClient,calendarWeek,id(3001),agency,client,'2026-12-07'])
  const first = await selectCareVisitCalendarPage(agency, visitListQuerySchema.parse({ week: calendarWeek }))
  const last = await selectCareVisitCalendarPage(agency, visitListQuerySchema.parse({ week: calendarWeek, page: 9 }))
  expect(first).toMatchObject({ page: 0, totalCount: 23, visitCount: 46 })
  expect(first.ids).toHaveLength(VISIT_CALENDAR_PAGE_SIZE * 2)
  expect(last).toMatchObject({ page: 1, totalCount: 23, visitCount: 46 })
  expect(last.ids).toHaveLength(6)
  expect(new Set([...first.ids, ...last.ids]).size).toBe(46)
  expect([...first.ids, ...last.ids]).not.toContain(id(3000))
  expect([...first.ids, ...last.ids]).not.toContain(id(3001))
  const filtered = await selectCareVisitCalendarPage(agency, visitListQuerySchema.parse({
    week: calendarWeek, search: 'Client 23',
  }))
  expect(filtered).toEqual({ page: 0, totalCount: 1, visitCount: 2, ids: [id(2230), id(2236)] })
})

test('request queues page eligible requests, retain whole-visit totals, and clamp after reviews', async () => {
  await db.exec(`
    CREATE ROLE mycaresight_schema_owner NOSUPERUSER;
    CREATE TABLE schedule_assignment_requests (id uuid PRIMARY KEY, schedule_id uuid, caregiver_member_id uuid,
      status text, created_at timestamptz DEFAULT '2026-12-27', caregiver_note text);
    CREATE TABLE schedule_unassignment_requests (id uuid PRIMARY KEY, schedule_id uuid, caregiver_member_id uuid,
      status text, created_at timestamptz DEFAULT '2026-12-27');
    ALTER TABLE schedule_assignment_requests OWNER TO mycaresight_schema_owner;
    ALTER TABLE schedule_unassignment_requests OWNER TO mycaresight_schema_owner;
    GRANT USAGE, CREATE ON SCHEMA public TO mycaresight_schema_owner;`)
  const path = 'scripts/migrations'
  const indexMigration = readFileSync(`${path}/069-caregiver-request-queue-indexes.sql`, 'utf8')
  await db.exec(`BEGIN; SET LOCAL ROLE mycaresight_schema_owner; ${indexMigration} COMMIT;`)
  expect((await db.query(readFileSync(`${path}/069-verify-caregiver-request-queue-indexes.sql`, 'utf8'))).rows).toEqual([
    { assignment_request_visit_status_index: true, unassignment_request_visit_status_index: true },
  ])

  await db.query(`INSERT INTO public.caregiver_members VALUES ($1,$2,'Synthetic','Assigned'),($3,$4,'Synthetic','Foreign');
  `, [id(5),agency,id(6),otherAgency])
  await db.query('UPDATE public.scheduled_visits SET caregiver_member_id=$1 WHERE id=$2', [id(5),id(101)])
  await db.query(`INSERT INTO public.schedule_assignment_requests(id,schedule_id,caregiver_member_id,status,caregiver_note)
    SELECT ('8d000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, $1::uuid, $2::uuid, 'pending', 'Synthetic note'
    FROM generate_series(400,431) n`, [id(100),id(5)])
  await db.query(`INSERT INTO public.schedule_assignment_requests(id,schedule_id,caregiver_member_id,status)
    VALUES($1,$2,$3,'pending'),($4,$5,$6,'pending'),($7,$8,$3,'approved'),($9,$8,$6,'pending')`,
  [id(432),id(101),id(5),id(433),id(180),id(6),id(434),id(100),id(435)])
  await db.query(`INSERT INTO public.schedule_unassignment_requests(id,schedule_id,caregiver_member_id,status)
    VALUES($1,$2,$3,'pending'),($4,$2,$5,'pending')`, [id(436),id(101),id(5),id(437),id(6)])

  const first = await readCaregiverRequestQueuePage(agency, 'assignment', 0)
  const next = await readCaregiverRequestQueuePage(agency, 'assignment', 1)
  expect(first.rows).toHaveLength(CAREGIVER_REQUEST_PAGE_SIZE)
  expect(first.rows[0]).toMatchObject({ id: id(400), visit_total: 32, caregiver_note: 'Synthetic note' })
  expect(next).toMatchObject({ page: 1, totalCount: 32, otherCount: 1 })
  expect([...first.rows, ...next.rows].map(row => row.id)).toEqual(Array.from({ length: 32 }, (_, i) => id(400+i)))
  expect(await readPendingCaregiverRequestCounts(agency)).toEqual({ assignment: 32, unassignment: 1 })
  expect(await readResolvedCaregiverRequestCounts(agency, 'assignment')).toEqual({ approved: 1, declined: 0 })
  const unassignment = await readCaregiverRequestQueuePage(agency, 'unassignment', 0)
  expect(unassignment.rows).toEqual([expect.objectContaining({ id: id(436), caregiver_note: null, visit_total: 1 })])
  await db.query(`UPDATE public.schedule_assignment_requests SET status='declined' WHERE id BETWEEN $1 AND $2`, [id(400),id(429)])
  expect(await readCaregiverRequestQueuePage(agency, 'assignment', 1)).toMatchObject({ page: 0, totalCount: 2 })
})
