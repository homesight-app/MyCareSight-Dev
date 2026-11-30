/** @jest-environment node */
import * as actions from '@/app/actions/query-bridge'
import * as q from '@/lib/supabase/query'
import { withClientCarePlanAccess } from '@/lib/repositories/client-care-plan-access'
import { requireAgencyCapability } from '@/lib/feature-access'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), revalidateTag: jest.fn() }))
jest.mock('@/db', () => ({ withUserContext: async (_id: string, _role: string, _agency: string, run: () => Promise<unknown>) => run() }))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn(async () => ({ user: { id: 'synthetic-user' }, profile: { role: 'company_owner', agency_id: 'synthetic-agency' } })) }))
jest.mock('@/lib/repositories/manager-scheduling', () => ({}))
jest.mock('@/lib/repositories/application-access', () => ({}))
jest.mock('@/lib/repositories/client-care-plan-access', () => ({ withClientCarePlanAccess: jest.fn() }))
jest.mock('@/lib/feature-access', () => ({ requireAgencyCapability: jest.fn() }))
jest.mock('@/lib/supabase/query', () => Object.fromEntries([
  'deleteAdl','deleteSkilledTaskPlanRowsBatch','getAdlsByPatientId','getPatientAdlDaySchedulesByPatientId',
  'getPatientSkilledCarePlanTasks','getPatientSkilledDaySchedulesByPatientId','insertAdls',
  'updatePatientAdlDaySchedule','updatePatientSkilledTaskDayScheduleNote','upsertPatientAdlDaySchedulesBatch',
  'upsertPatientSkilledTaskDaySchedulesBatch','getTaskCatalogAdlLists','getTaskCatalogSkilledTasks',
].map(name => [name, jest.fn(async () => ({ data: [], error: null }))])))

const patient = '93000000-0000-4000-8000-000000000001'
const row = '93000000-0000-4000-8000-000000000002'
const cases = [
  ['deleteAdl', [patient, 'synthetic-task'], { patientId: patient }, 'delete_non_skilled'],
  ['deleteSkilledTaskPlanRowsBatch', [patient, []], { patientId: patient }, 'delete_skilled'],
  ['getAdlsByPatientId', [patient], { patientId: patient }, 'read_non_skilled'],
  ['getPatientAdlDaySchedulesByPatientId', [patient], { patientId: patient }, 'read_non_skilled_days'],
  ['getPatientSkilledCarePlanTasks', [patient], { patientId: patient }, 'read_skilled'],
  ['getPatientSkilledDaySchedulesByPatientId', [patient], { patientId: patient }, 'read_skilled_days'],
  ['insertAdls', [patient, []], { patientId: patient }, 'insert_non_skilled'],
  ['updatePatientAdlDaySchedule', [{ id: row, adl_note: 'Synthetic note' }], { rowId: row }, 'update_non_skilled_note'],
  ['updatePatientSkilledTaskDayScheduleNote', [{ id: row, task_note: 'Synthetic note' }], { rowId: row }, 'update_skilled_note'],
  ['upsertPatientAdlDaySchedulesBatch', [patient, []], { patientId: patient }, 'save_non_skilled_days'],
  ['upsertPatientSkilledTaskDaySchedulesBatch', [patient, []], { patientId: patient }, 'save_skilled_days'],
] as const

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(withClientCarePlanAccess).mockImplementation(async (_target, _operation, run) => run())
  jest.mocked(requireAgencyCapability).mockResolvedValue({ userId: 'synthetic-user', agencyId: 'synthetic-agency', role: 'company_owner' })
})

test.each(cases)('%s delegates to the scoped boundary and never calls the DAL when denied', async (name, args, target, operation) => {
  const call = actions[name] as (...input: any[]) => Promise<unknown>
  await call(...args)
  expect(withClientCarePlanAccess).toHaveBeenLastCalledWith(target, operation, expect.any(Function))
  expect(q[name]).toHaveBeenCalledTimes(1)
  jest.mocked(q[name]).mockClear()
  jest.mocked(withClientCarePlanAccess).mockResolvedValue({ error: new Error('Synthetic denial') })
  await call(...args)
  expect(q[name]).not.toHaveBeenCalled()
})

test.each(['upsertPatientAdlDaySchedulesBatch','upsertPatientSkilledTaskDaySchedulesBatch'] as const)('%s rejects mixed-patient payloads before any authorization or data calls', async name => {
  const result = await (actions[name] as (...input: any[]) => Promise<{ error: unknown }>)(patient, [{ patient_id: row }])
  expect(result.error).toBeTruthy()
  expect(withClientCarePlanAccess).not.toHaveBeenCalled()
  expect(q[name]).not.toHaveBeenCalled()
})

test.each(['getTaskCatalogAdlLists','getTaskCatalogSkilledTasks'] as const)('%s requires Care Operations before catalog reads', async name => {
  await actions[name]()
  expect(requireAgencyCapability).toHaveBeenCalledWith('care_operations')
  expect(q[name]).toHaveBeenCalledTimes(1)
  jest.mocked(q[name]).mockClear()
  jest.mocked(requireAgencyCapability).mockRejectedValue(new Error('Synthetic denial'))
  expect((await actions[name]()).error).toBeTruthy()
  expect(q[name]).not.toHaveBeenCalled()
})
