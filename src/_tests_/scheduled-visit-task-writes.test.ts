/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import sql from '@/db'
import { insertRecurringSchedulesFromSeries, updateRecurringSchedulesByScope, updateSchedule } from '@/lib/supabase/query/schedules'
import { assignInitialRecurringCareTasks, refreshScheduledCarePlanTasks } from '@/lib/repositories/recurring-care-plan-tasks'
import { addCalendarDays, todayPacificDate } from '@/lib/pct-week-horizon'

jest.mock('@/db', () => ({ __esModule: true, default: jest.fn() }))

const tag = sql as unknown as jest.Mock
const uuid = (n: number) => `80000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const agencyId = uuid(1)
const visit = { id: uuid(5), agency_id: agencyId, visit_date: '2026-12-28', status: 'scheduled' }

test('automatic initial occurrences use the same SQL resolver as refill, with no duplicate or placeholder tasks', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      CREATE TABLE scheduled_visits(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,visit_date date,
        series_occurrence_date date,scheduled_start_time time,status text,visit_timezone text);
      CREATE TABLE scheduled_visit_tasks(id uuid DEFAULT gen_random_uuid(),agency_id uuid,scheduled_visit_id uuid,
        legacy_task_code text,task_id uuid,sort_order integer);
      CREATE TABLE patient_care_plan_tasks(agency_id uuid,patient_id uuid,service_type text,legacy_task_code text,
        task_id uuid,day_of_week integer,schedule_type text,times_per_day integer,display_order integer,
        slot_morning text,slot_afternoon text,slot_evening text,slot_night text);
    `)
    const migration = readFileSync('scripts/migrations/071-recurring-care-plan-task-assignment.sql', 'utf8')
    await db.exec(migration.slice(migration.indexOf('CREATE FUNCTION public.resolve_recurring_care_tasks'),
      migration.indexOf('REVOKE ALL ON FUNCTION public.resolve_recurring_care_tasks')))
    const reconciliation = readFileSync('scripts/migrations/072-recurring-care-plan-task-reconciliation.sql','utf8')
    await db.exec(reconciliation.slice(reconciliation.indexOf('CREATE FUNCTION public.resolve_recurring_care_tasks'),
      reconciliation.indexOf('REVOKE ALL ON FUNCTION public.resolve_recurring_care_tasks')))
    await db.exec(reconciliation.slice(reconciliation.indexOf('CREATE OR REPLACE FUNCTION public.resolve_recurring_care_tasks')))
    const selectedMigration=readFileSync('scripts/migrations/073-selected-recurring-care-plan-tasks.sql','utf8')
    await db.exec(selectedMigration.slice(selectedMigration.indexOf('CREATE FUNCTION public.restrict_recurring_care_tasks'),selectedMigration.indexOf('REVOKE ALL ON FUNCTION public.restrict_recurring_care_tasks')))
    const patientId = uuid(3), monday = uuid(10), tuesday = uuid(11), wednesday = uuid(12), existing = uuid(13)
    await db.query(`INSERT INTO scheduled_visits VALUES
      ($1,$5,$6,'2026-12-28','2026-12-28','09:00','scheduled','UTC'),
      ($2,$5,$6,'2026-12-29','2026-12-29','09:00','scheduled','UTC'),
      ($3,$5,$6,'2026-12-30','2026-12-30','09:00','scheduled','UTC'),
      ($4,$5,$6,'2026-12-28','2026-12-28','13:00','scheduled','UTC')`,
      [monday,tuesday,wednesday,existing,agencyId,patientId])
    await db.query(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id,legacy_task_code,sort_order)
      VALUES($1,$2,'any::Dressing::2::1',0)`,[agencyId,existing])
    await db.query(`INSERT INTO patient_care_plan_tasks(agency_id,patient_id,service_type,legacy_task_code,
      day_of_week,schedule_type,times_per_day,display_order,slot_morning,slot_afternoon)
      VALUES ($1,$2,'non_skilled','Dressing',1,'always',2,0,NULL,NULL),
        ($1,$2,'non_skilled','Bathing',1,'specific_times',1,1,'always',NULL),
        ($1,$2,'non_skilled','Laundry',2,'always',1,0,NULL,NULL),
        ($1,$2,'non_skilled','Afternoon',2,'specific_times',1,1,NULL,'always'),
        ($1,$2,'non_skilled','Optional',3,'as_needed',1,0,NULL,NULL)`,[agencyId,patientId])
    tag.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const statement = strings.reduce((result, part, index) => result + (index ? '$' + index : '') + part, '')
      return (await db.query(statement,values)).rows
    })
    const result = await assignInitialRecurringCareTasks({
      agencyId,patientId,serviceType:'non_skilled',visitIds:[monday,tuesday,wednesday],
      startTime:'08:00',endTime:'09:00',endOffset:0,
    })
    expect(result.get(monday)).toEqual(['any::Dressing::2::2','morning::Bathing'])
    expect(result.get(tuesday)).toEqual(['any::Laundry'])
    expect(result.get(wednesday)).toEqual([])
    expect((await db.query('SELECT count(*)::integer AS total FROM scheduled_visit_tasks')).rows).toEqual([{total:4}])

    // A visit's recurrence identifier remains Monday even when it moves to Tuesday.
    // Its existing assignment blocks Tuesday's task only, and a bare legacy task
    // name consumes its first configured slot, leaving the afternoon task due.
    await db.query(`UPDATE scheduled_visits SET visit_date='2026-12-29' WHERE id=$1`,[existing])
    await db.query(`UPDATE scheduled_visit_tasks SET legacy_task_code='Laundry' WHERE scheduled_visit_id=$1`,[existing])
    await db.query(`INSERT INTO patient_care_plan_tasks(agency_id,patient_id,service_type,legacy_task_code,day_of_week,schedule_type,times_per_day,display_order,slot_morning,slot_afternoon)
      VALUES($1,$2,'non_skilled','Hydration',2,'specific_times',1,5,'always','always')`,[agencyId,patientId])
    await db.query(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id,legacy_task_code,sort_order)
      VALUES($1,$2,'Hydration',1)`,[agencyId,existing])
    const afternoon = await db.query<{codes:string[]}>(`SELECT public.resolve_recurring_care_tasks($1,$2,'non_skilled','2026-12-29','13:00','14:00',0,'UTC',$3) AS codes`,[agencyId,patientId,tuesday])
    expect(afternoon.rows[0]?.codes).toEqual(['afternoon::Afternoon','afternoon::Hydration'])

    await db.query(`INSERT INTO patient_care_plan_tasks(agency_id,patient_id,service_type,legacy_task_code,day_of_week,schedule_type,slot_night)
      VALUES($1,$2,'non_skilled','Night task',2,'specific_times','always')`,[agencyId,patientId])
    const overnight = await db.query<{codes:string[]}>(`SELECT public.resolve_recurring_care_tasks($1,$2,'non_skilled','2026-12-29','23:30','02:00',1,'UTC',$3) AS codes`,[agencyId,patientId,tuesday])
    expect(overnight.rows[0]?.codes).toEqual(['night::Night task'])

    await db.query(`DELETE FROM scheduled_visit_tasks WHERE scheduled_visit_id=ANY($1::uuid[])`,[[monday,tuesday,wednesday]])
    const selected=await assignInitialRecurringCareTasks({agencyId,patientId,serviceType:'non_skilled',visitIds:[monday,tuesday,wednesday],
      startTime:'08:00',endTime:'09:00',endOffset:0,selectedTasks:['Bathing']})
    expect(selected.get(monday)).toEqual(['morning::Bathing'])
    expect(selected.get(tuesday)).toEqual([])
    expect(selected.get(wednesday)).toEqual([])

    await db.exec(`CREATE TABLE visit_series(id uuid,agency_id uuid,patient_id uuid,selected_care_plan_tasks text[]);
      ALTER TABLE scheduled_visits ADD COLUMN visit_series_id uuid, ADD COLUMN care_plan_managed_tasks boolean DEFAULT false,
      ADD COLUMN service_type text DEFAULT 'non_skilled', ADD COLUMN scheduled_end_time time DEFAULT '09:00',
      ADD COLUMN scheduled_end_date date;
      ALTER TABLE scheduled_visit_tasks ADD COLUMN notes text, ADD COLUMN completed_at timestamptz;
      CREATE TABLE visit_time_entries(agency_id uuid,scheduled_visit_id uuid);
      CREATE TABLE visit_task_documentation(agency_id uuid,scheduled_visit_task_id uuid);`)
    const eligible = uuid(20), manual = uuid(21), documented = uuid(22)
    await db.query(`INSERT INTO scheduled_visits(id,agency_id,patient_id,visit_date,series_occurrence_date,
      scheduled_start_time,status,visit_timezone,care_plan_managed_tasks)
      VALUES($1,$4,$5,current_date+5,current_date+5,'08:00','scheduled','UTC',true),
        ($2,$4,$5,current_date+6,current_date+6,'08:00','scheduled','UTC',false),
        ($3,$4,$5,current_date+7,current_date+7,'08:00','scheduled','UTC',true)`,
      [eligible,manual,documented,agencyId,patientId])
    await db.query(`INSERT INTO patient_care_plan_tasks(agency_id,patient_id,service_type,legacy_task_code,day_of_week,schedule_type)
      VALUES($1,$2,'non_skilled','New plan task',extract(isodow from current_date+5),'always')`,[agencyId,patientId])
    await db.query(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id,legacy_task_code,sort_order,completed_at)
      VALUES($1,$2,'Old plan task',0,NULL),($1,$3,'Manual exception',0,NULL),($1,$4,'Recorded task',0,now())`,
      [agencyId,eligible,manual,documented])
    expect(await refreshScheduledCarePlanTasks({agencyId,patientId,visitIds:[eligible,manual,documented],
      converting:false,startTime:'08:00',endTime:'09:00',endOffset:0})).toEqual({refreshed:1,skipped:2})
    expect((await db.query(`SELECT scheduled_visit_id,legacy_task_code FROM scheduled_visit_tasks
      WHERE scheduled_visit_id=ANY($1::uuid[]) ORDER BY scheduled_visit_id,legacy_task_code`,[[eligible,manual,documented]])).rows)
      .toEqual(expect.arrayContaining([
        {scheduled_visit_id:eligible,legacy_task_code:'any::New plan task'},
        {scheduled_visit_id:manual,legacy_task_code:'Manual exception'},
        {scheduled_visit_id:documented,legacy_task_code:'Recorded task'},
      ]))
    expect((await db.query(`SELECT 1 FROM scheduled_visit_tasks WHERE scheduled_visit_id=$1 AND legacy_task_code='Old plan task'`,[eligible])).rows).toHaveLength(0)

    const early = uuid(30), late = uuid(31)
    await db.query(`INSERT INTO scheduled_visits(id,agency_id,patient_id,visit_date,series_occurrence_date,
      scheduled_start_time,scheduled_end_time,status,visit_timezone,care_plan_managed_tasks)
      VALUES($1,$3,$4,current_date+10,current_date+9,'08:00','09:00','scheduled','UTC',true),
        ($2,$3,$4,current_date+10,current_date+10,'13:00','14:00','scheduled','UTC',true)`,
      [early,late,agencyId,patientId])
    await db.query(`INSERT INTO patient_care_plan_tasks(agency_id,patient_id,service_type,legacy_task_code,day_of_week,schedule_type)
      VALUES($1,$2,'non_skilled','New shared task',extract(isodow from current_date+10),'always')`,[agencyId,patientId])
    const seriesId=uuid(32)
    await db.query(`INSERT INTO visit_series VALUES($1,$2,$3,ARRAY['New shared task'])`,[seriesId,agencyId,patientId])
    await db.query(`UPDATE scheduled_visits SET visit_series_id=$1 WHERE id=ANY($2::uuid[])`,[seriesId,[early,late]])
    await db.query(`INSERT INTO patient_care_plan_tasks(agency_id,patient_id,service_type,legacy_task_code,day_of_week,schedule_type)
      VALUES($1,$2,'non_skilled','Unselected shared task',extract(isodow from current_date+10),'always')`,[agencyId,patientId])
    await db.query(`INSERT INTO scheduled_visit_tasks(agency_id,scheduled_visit_id,legacy_task_code,sort_order)
      VALUES($1,$2,'Old early task',0),($1,$3,'Old late task',0)`,[agencyId,early,late])
    expect(await refreshScheduledCarePlanTasks({agencyId,patientId,visitIds:[early,late],converting:false}))
      .toEqual({refreshed:2,skipped:0})
    expect((await db.query(`SELECT scheduled_visit_id FROM scheduled_visit_tasks WHERE legacy_task_code='any::New shared task'
      AND scheduled_visit_id=ANY($1::uuid[])`,[[early,late]])).rows).toEqual([{scheduled_visit_id:early}])
    expect((await db.query(`SELECT 1 FROM scheduled_visit_tasks WHERE legacy_task_code='any::Unselected shared task' AND scheduled_visit_id=ANY($1::uuid[])`,[[early,late]])).rows).toHaveLength(0)
  } finally {
    await db.close()
    tag.mockReset()
  }
}, 30_000)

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

test('task-only recurring refresh selects occurrences without copying the seed schedule', async () => {
  const date = addCalendarDays(todayPacificDate(), 1), later = addCalendarDays(date, 1)
  const series = uuid(2), first = uuid(10), second = uuid(11)
  tag.mockClear()
  tag.mockImplementation((strings: TemplateStringsArray) => {
    const query = strings.join(' ')
    if (query.includes('SELECT id,visit_series_id')) return [{
      id:first,visit_series_id:series,visit_date:date,series_occurrence_date:date,scheduled_start_time:'09:00',scheduled_end_time:'10:00',status:'scheduled',
    }]
    if (query.includes('WHERE visit_series_id=')) return [
      {id:first,visit_date:date,series_occurrence_date:date,scheduled_start_time:'09:00',scheduled_end_time:'10:00'},
      {id:second,visit_date:later,series_occurrence_date:later,scheduled_start_time:'15:00',scheduled_end_time:'16:00'},
    ]
    throw new Error('Task refresh must not update visit details')
  })
  expect(await updateRecurringSchedulesByScope({seed_schedule_id:first,scope:'all_in_series',patch:{},
    refresh_care_plan_tasks:true,refresh_care_plan_tasks_only:true})).toEqual({updated_ids:[first,second],error:null})
  expect(tag).toHaveBeenCalledTimes(2)
})
