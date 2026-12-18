/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import sql from '@/db'
import { insertRecurringSchedulesFromSeries, updateSchedule } from '@/lib/supabase/query/schedules'

jest.mock('@/db', () => ({ __esModule: true, default: jest.fn() }))

const tag = sql as unknown as jest.Mock
const uuid = (n: number) => `80000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const agencyId = uuid(1)
const visit = { id: uuid(5), agency_id: agencyId, visit_date: '2026-12-28', status: 'scheduled' }

test('recurring checklist creation inserts 100,000 task rows using three SQL bindings', async () => {
  const db = new PGlite()
  const insertedVisits = Array.from({ length: 1000 }, (_, i) => ({ ...visit, id: uuid(10 + i) }))
  const codes = Array.from({ length: 100 }, (_, i) => `Practice task ${i + 1}`)
  try {
    await db.exec(`CREATE TABLE scheduled_visit_tasks (
      agency_id uuid NOT NULL, scheduled_visit_id uuid NOT NULL, task_id uuid,
      legacy_task_code text NOT NULL, sort_order int NOT NULL,
      PRIMARY KEY (scheduled_visit_id, sort_order)
    )`)
    tag.mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) => {
      if (!('raw' in strings)) {
        if (Array.isArray(strings) && typeof strings[0] === 'object') {
          expect(strings[0]).toMatchObject({ series_occurrence_date: '2026-12-28' })
          expect(strings).toHaveLength(1000)
        }
        return {}
      }
      const query = strings.join(' ')
      if (query.includes('SELECT agency_id FROM patients')) return [{ agency_id: agencyId }]
      if (query.includes('INSERT INTO visit_series')) return [{ id: uuid(2) }]
      if (query.includes('INSERT INTO public.visit_series_refill_templates')) {
        expect(values).toEqual(expect.arrayContaining([agencyId, uuid(2), uuid(4), '2026-12-28', 'America/Los_Angeles', codes]))
        return []
      }
      if (query.includes('INSERT INTO scheduled_visits')) return insertedVisits
      if (query.includes('INSERT INTO scheduled_visit_tasks')) {
        expect(values).toHaveLength(3)
        const statement = strings.reduce((result, part, index) => result + (index ? `$${index}` : '') + part, '')
        return db.query(statement, values)
      }
      throw new Error('Unexpected synthetic query')
    })
    const dates = Array.from({ length: 1000 }, (_, i) => new Date(Date.UTC(2026, 11, 28 + i)).toISOString().slice(0, 10))
    const result = await insertRecurringSchedulesFromSeries({
      patient_id: uuid(3), dates, repeat_start: dates[0]!, adl_codes: codes,
      start_time: '09:00', end_time: '10:00', patient_address_id: uuid(4),
    }, 'America/Los_Angeles')
    expect(result.error).toBeNull()
    expect(result.data).toHaveLength(1000)
    expect(tag.mock.calls.filter(([strings]) => 'raw' in strings &&
      strings.join(' ').includes('INSERT INTO public.visit_series_refill_templates'))).toHaveLength(1)
    const { rows } = await db.query(`SELECT count(*)::int AS total, count(DISTINCT scheduled_visit_id)::int AS visits,
      count(*) FILTER (WHERE sort_order = 99 AND legacy_task_code = 'Practice task 100')::int AS last_task
      FROM scheduled_visit_tasks`)
    expect(rows).toEqual([{ total: 100_000, visits: 1000, last_task: 1000 }])
  } finally {
    await db.close()
  }
}, 30_000)

test.each([
  { requested: ['Practice task'], status: 'scheduled', hasTime: false, hasEvidence: true, hasDocumentation: false, rejected: false, replaces: false },
  { requested: ['Replacement'], status: 'scheduled', hasTime: false, hasEvidence: true, hasDocumentation: false, rejected: true, replaces: false },
  { requested: ['Replacement'], status: 'completed', hasTime: false, hasEvidence: false, hasDocumentation: false, rejected: true, replaces: false },
  { requested: ['Replacement'], status: 'scheduled', hasTime: true, hasEvidence: false, hasDocumentation: false, rejected: true, replaces: false },
  { requested: ['Replacement'], status: 'scheduled', hasTime: false, hasEvidence: false, hasDocumentation: true, rejected: true, replaces: false },
  { requested: ['Replacement'], status: 'scheduled', hasTime: false, hasEvidence: false, hasDocumentation: false, rejected: false, replaces: true },
])('checklist edit when requested=$requested, status=$status, time=$hasTime, task details=$hasEvidence, documentation=$hasDocumentation', async ({ requested, status, hasTime, hasEvidence, hasDocumentation, rejected, replaces }) => {
  tag.mockClear()
  tag.mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) => {
    if (!('raw' in strings)) return {}
    const query = strings.join(' ')
    if (query.includes('FROM scheduled_visits')) return [{ agency_id: agencyId, status }]
    if (query.includes('FROM visit_time_entries')) {
      expect(query).toContain('JOIN visit_task_documentation documentation')
      expect(values).toEqual([agencyId, visit.id, agencyId, visit.id])
      return [{ exists: hasTime || hasDocumentation }]
    }
    if (query.includes('DELETE FROM scheduled_visit_tasks')) return []
    if (query.includes('INSERT INTO scheduled_visit_tasks')) {
      expect(values).toEqual([agencyId, [visit.id], requested])
      return []
    }
    if (query.includes('FROM scheduled_visit_tasks')) return [{ legacy_task_code: 'Practice task', sort_order: 0, has_evidence: hasEvidence }]
    if (query.includes('UPDATE scheduled_visits')) return [visit]
    throw new Error('Unexpected synthetic query')
  })
  const result = await updateSchedule(visit.id, { adl_codes: requested, description: 'Practice description' })
  if (rejected) expect(result.error?.message).toMatch(/recorded visit details/i)
  else expect(result.data?.adl_codes).toEqual(requested)
  const statements = tag.mock.calls.map(([strings]) => 'raw' in strings ? strings.join(' ') : '')
  expect(statements.some((statement) => statement.includes('DELETE FROM scheduled_visit_tasks'))).toBe(replaces)
  expect(statements.some((statement) => statement.includes('INSERT INTO scheduled_visit_tasks'))).toBe(replaces)
  expect(statements.some((statement) => statement.includes('FROM visit_time_entries'))).toBe(requested[0] !== 'Practice task')
  expect(statements.some((statement) => statement.includes('UPDATE scheduled_visits'))).toBe(!rejected)
})
