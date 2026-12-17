/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { readManagerVisitTaskNotes, readManagerVisitTaskPage, updateManagerVisitTask } from '@/lib/repositories/manager-visit-tasks'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: async () => ({ user: { id: mockActor } }) }))
jest.mock('@/lib/feature-access', () => ({ assertAgencyCapability: async () => {} }))

let db: PGlite
let mockActor: string
let mockQuery: PGlite['query']
jest.mock('@/db', () => ({
  __esModule: true,
  default: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.reduce((sql, part, index) => sql + part + (index < values.length ? '$' + (index + 1) : ''), '')
    return (await mockQuery(query, values)).rows
  },
  withActorContext: async (actor: string, run: () => Promise<unknown>) => db.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query("SELECT set_config('app.current_user_id',$1,true)", [actor])
    mockQuery = tx.query.bind(tx)
    return run()
  }),
}))

const uuid = (id: number) => `87000000-0000-4000-8000-${String(id).padStart(12, '0')}`
const [agency, otherAgency, admin, coordinator, pending, caregiver, caregiverMember, visit, wrongVisit, unassigned,
  scheduled, task, otherTask, pendingTask, unassignedTask] = Array.from({ length: 15 }, (_, index) => uuid(index + 1))
const migration = (name: string) => readFileSync(`scripts/migrations/${name}.sql`, 'utf8')
const submit = (visitId: string, taskId: string, complete: boolean, note: string) =>
  updateManagerVisitTask({ visitId, taskId, values: { complete, note } })

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE mycaresight_schema_owner;
    CREATE ROLE mycaresight_app;
    GRANT USAGE, CREATE ON SCHEMA public TO mycaresight_schema_owner;
    SET ROLE mycaresight_schema_owner;
    CREATE TABLE public.user_profiles(id uuid PRIMARY KEY, agency_id uuid, role text, is_active boolean, full_name text);
    CREATE TABLE public.user_agency_roles(user_id uuid, agency_id uuid, role text, status text);
    CREATE TABLE public.scheduled_visits(id uuid PRIMARY KEY, agency_id uuid, caregiver_member_id uuid, status text);
    CREATE TABLE public.scheduled_visit_tasks(
      id uuid PRIMARY KEY, agency_id uuid, scheduled_visit_id uuid, task_id uuid, legacy_task_code text,
      sort_order integer, completed_at timestamptz, updated_at timestamptz, notes text
    );
    CREATE TABLE public.task_catalog(id uuid PRIMARY KEY, name text, code text);
    CREATE TABLE public.audit_log(agency_id uuid, table_name text, record_id uuid, action text, performed_by_user_id uuid, details jsonb);
    GRANT SELECT ON public.user_profiles,public.user_agency_roles,public.scheduled_visits,public.scheduled_visit_tasks,
      public.task_catalog TO mycaresight_app;
    GRANT UPDATE(status) ON public.scheduled_visits TO mycaresight_app;
    GRANT UPDATE(completed_at,updated_at) ON public.scheduled_visit_tasks TO mycaresight_app;
    GRANT INSERT ON public.audit_log TO mycaresight_app;
  `)
  const roles = migration('009-manager-visit-financial-read-access')
  await db.exec(roles.slice(roles.indexOf('CREATE FUNCTION public.visit_financial_manager_can_read'),
    roles.indexOf('CREATE POLICY visit_time_entries_manager_select')))
  await db.query(`
    INSERT INTO public.user_profiles VALUES
      ($1,$5,'company_owner',true,'Synthetic Admin'),($2,$5,'care_coordinator',true,'Synthetic Coordinator'),
      ($3,$5,'care_coordinator',true,NULL),($4,$5,'staff_member',true,NULL)
  `, [admin, coordinator, pending, caregiver, agency])
  await db.exec(`INSERT INTO public.user_agency_roles SELECT id,agency_id,role,
    CASE WHEN id='${pending}' THEN 'pending' ELSE 'active' END FROM public.user_profiles`)
  await db.query(`INSERT INTO public.scheduled_visits VALUES
    ($1,$6,$8,'completed'),($2,$7,$8,'completed'),($3,$6,NULL,'completed'),($4,$6,$8,'scheduled'),
    ($5,$6,$8,'in_progress')`, [visit, wrongVisit, unassigned, scheduled, uuid(20), agency, otherAgency, caregiverMember])
  await db.query(`
    INSERT INTO public.scheduled_visit_tasks (id,agency_id,scheduled_visit_id,legacy_task_code,sort_order,notes)
    VALUES ($1,$5,$6,'Meal preparation',0,'Synthetic care instructions.'),
      ($2,$7,$8,'Other agency task',0,NULL),($3,$5,$9,'Scheduled task',0,NULL),
      ($4,$5,$10,'Unassigned task',0,NULL),($11,$5,$12,'In-progress task',0,NULL)
  `, [task, otherTask, pendingTask, unassignedTask, agency, visit, otherAgency, wrongVisit, scheduled,
    unassigned, uuid(21), uuid(20)])
  await db.exec(`
    ALTER TABLE public.scheduled_visits ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.scheduled_visits FORCE ROW LEVEL SECURITY;
    ALTER TABLE public.scheduled_visit_tasks ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.scheduled_visit_tasks FORCE ROW LEVEL SECURITY;
    CREATE POLICY visit_manager ON public.scheduled_visits TO mycaresight_app
      USING (public.visit_financial_manager_can_read(agency_id));
    CREATE POLICY task_manager_read ON public.scheduled_visit_tasks FOR SELECT TO mycaresight_app
      USING (public.visit_financial_manager_can_read(agency_id));
  `)
  await db.exec(`BEGIN;${migration('070-manager-visit-task-documentation')} COMMIT;`)
  await db.exec('RESET ROLE')
}, 30_000)

afterAll(async () => db?.close())

test('Agency Admin completes a historical task, and a Care Coordinator adds another note', async () => {
  mockActor = admin
  expect(await submit(visit, task, true, 'Synthetic first note.')).toEqual({
    success: true, completed: true, completedByManager: true,
  })
  const snapshot = await db.query('SELECT completed_at, notes FROM public.scheduled_visit_tasks WHERE id=$1', [task])
  mockActor = coordinator
  expect(await submit(visit, task, true, 'Synthetic second note.')).toEqual({
    success: true, completed: true, completedByManager: true,
  })
  expect(await db.query('SELECT completed_at, notes FROM public.scheduled_visit_tasks WHERE id=$1', [task])).toEqual(snapshot)
  expect(snapshot.rows).toEqual([expect.objectContaining({ completed_at: expect.any(Date), notes: 'Synthetic care instructions.' })])
  expect(await readManagerVisitTaskPage({ visitId: visit, page: 0 })).toMatchObject({
    data: { canDocument: true, tasks: [{ id: task, name: 'Meal preparation', completed: true, completedByManager: true }] },
  })
  expect(await readManagerVisitTaskNotes({ visitId: visit, taskId: task, before: null })).toMatchObject({
    data: { notes: [
      { note: 'Synthetic second note.', recordedByRole: 'care_coordinator', recordedByName: 'Synthetic Coordinator' },
      { note: 'Synthetic first note.', recordedByRole: 'company_owner', recordedByName: 'Synthetic Admin' },
    ] },
  })
  const { rows: evidence } = await db.query(`
    SELECT recorded_by_user_id,caregiver_member_id,completed_at IS NOT NULL AS completed
    FROM public.visit_task_documentation ORDER BY recorded_at
  `)
  expect(evidence).toEqual([
    { recorded_by_user_id: admin, caregiver_member_id: caregiverMember, completed: true },
    { recorded_by_user_id: coordinator, caregiver_member_id: caregiverMember, completed: false },
  ])
  const audit = await db.query('SELECT performed_by_user_id,details FROM public.audit_log WHERE action=$1', ['INSERT'])
  expect(audit.rows).toHaveLength(2)
  expect(JSON.stringify(audit.rows)).not.toContain('Synthetic')
  expect((await db.query('SELECT status FROM public.scheduled_visits WHERE id=$1', [visit])).rows).toEqual([{ status: 'completed' }])
})

test('checks tenant, role, task, and visit lifecycle on every update', async () => {
  mockActor = coordinator
  expect(await submit(uuid(20), uuid(21), true, '')).toMatchObject({ success: true, completed: true })
  for (const [visitId, taskId] of [[wrongVisit, otherTask], [visit, otherTask], [scheduled, pendingTask], [unassigned, unassignedTask]]) {
    expect(await submit(visitId, taskId, true, 'Synthetic blocked note.')).toMatchObject({ success: false })
  }
  expect(await readManagerVisitTaskNotes({ visitId: wrongVisit, taskId: otherTask, before: null })).toEqual({ error: 'Task not found.' })
  for (const actor of [pending, caregiver]) {
    mockActor = actor
    expect(await submit(visit, task, false, 'Synthetic blocked note.')).toMatchObject({ success: false })
    expect(await readManagerVisitTaskPage({ visitId: visit, page: 0 })).toHaveProperty('error')
  }
})

test('database guards prevent rewriting history, instructions, or the recorded author', async () => {
  const { rows } = await db.query(migration('070-verify-manager-visit-task-documentation'))
  expect(Object.values(rows[0] as object).every(value => value === true)).toBe(true)
  await db.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query("SELECT set_config('app.current_user_id',$1,true)", [admin])
    const unchanged = await tx.query('UPDATE public.scheduled_visit_tasks SET completed_at=NULL WHERE id=$1 RETURNING id', [task])
    expect(unchanged.rows).toHaveLength(0)
  })
  await expect(db.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query('UPDATE public.visit_task_documentation SET note=$1', ['Synthetic rewrite.'])
  })).rejects.toMatchObject({ code: '42501' })
})

test('task and note pages stay bounded and preserve stable ordering when sort values tie', async () => {
  mockActor = admin
  const extraTaskIds = Array.from({ length: 26 }, (_, index) => uuid(index + 30))
  await db.query(`INSERT INTO public.scheduled_visit_tasks(id,agency_id,scheduled_visit_id,legacy_task_code,sort_order)
    SELECT id,$2,$3,'Synthetic page task',1 FROM unnest($1::uuid[]) AS task(id)`, [extraTaskIds, agency, visit])
  const first = await readManagerVisitTaskPage({ visitId: visit, page: 0 })
  const second = await readManagerVisitTaskPage({ visitId: visit, page: 1 })
  if (!('data' in first) || !('data' in second)) throw new Error('Task page failed')
  expect(first.data.tasks).toHaveLength(25)
  expect(first.data.hasNext).toBe(true)
  expect(second.data.hasNext).toBe(false)
  expect([...first.data.tasks, ...second.data.tasks].map(row => row.id)).toEqual([task, ...extraTaskIds])

  const noteIds = Array.from({ length: 12 }, (_, index) => uuid(index + 70))
  await db.query(`INSERT INTO public.visit_task_documentation
    (id,agency_id,scheduled_visit_task_id,caregiver_member_id,recorded_by_user_id,recorded_by_role,recorded_at,note)
    SELECT id,$2,$3,$4,$5,'company_owner','2026-12-01T12:00:00Z','Synthetic page note'
    FROM unnest($1::uuid[]) AS entry(id)`, [noteIds, agency, extraTaskIds[0], caregiverMember, admin])
  const recent = await readManagerVisitTaskNotes({ visitId: visit, taskId: extraTaskIds[0], before: null })
  if (!('data' in recent)) throw new Error('Notes page failed')
  expect(recent.data.notes).toHaveLength(10)
  const older = await readManagerVisitTaskNotes({ visitId: visit, taskId: extraTaskIds[0], before: recent.data.next })
  if (!('data' in older)) throw new Error('Notes page failed')
  expect([...recent.data.notes, ...older.data.notes].map(row => row.id)).toEqual(noteIds.reverse())
  expect(older.data.next).toBeNull()
})
