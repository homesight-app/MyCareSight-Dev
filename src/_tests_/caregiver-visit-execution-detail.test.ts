/** @jest-environment node */
import sql from '@/db'
import { fetchCaregiverPastVisitSummary, fetchCaregiverVisitExecutionDetail } from '@/lib/caregiver-visit-execution'
import { getScheduledVisitsByIdsAsScheduleRows } from '@/lib/supabase/query'
import type { ScheduleRow } from '@/lib/supabase/query/schedules'

jest.mock('@/db', () => ({ __esModule: true, default: jest.fn() }))
jest.mock('@/lib/supabase/query', () => ({ getScheduledVisitsByIdsAsScheduleRows: jest.fn() }))

const queryDatabase = sql as unknown as jest.Mock
const row: ScheduleRow = {
  id: 'visit', agency_id: 'agency', patient_id: 'client', caregiver_id: 'caregiver',
  contract_id: null, service_type: 'non_skilled', adl_codes: [], date: '2026-12-22',
  start_time: '09:00', end_time: '10:00', description: null, type: null, notes: null,
  is_recurring: false, repeat_frequency: null, days_of_week: null, repeat_monthly_rules: null,
  repeat_start: null, repeat_end: null, status: 'scheduled', created_at: '', updated_at: '',
  patient_address_id: 'other-address',
  patient_address: { id: 'other-address', city: 'Example City', state: 'CA', street_address: '1 Synthetic Way', zip_code: '90000', label: 'Visit Location' },
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getScheduledVisitsByIdsAsScheduleRows).mockResolvedValue({ data: [row], error: null })
  queryDatabase.mockImplementation(async (strings: TemplateStringsArray) => {
    const query = strings.join(' ')
    if (query.includes('FROM patients')) return [{ first_name: 'Synthetic', last_name: 'Client', city: 'Profile City', state: 'NY', street_address: '2 Synthetic Way' }]
    if (query.includes('FROM scheduled_visit_tasks')) return [{ id: 'task', legacy_task_code: 'Meal Prep', notes: '  Follow the practice plan.  ' }]
    if (query.includes('FROM visit_time_entries')) return []
    throw new Error('Unexpected synthetic query')
  })
})

test('uses the assigned visit location and includes checklist instructions in active and past details', async () => {
  const active = await fetchCaregiverVisitExecutionDetail('visit', 'caregiver', 'agency')
  expect(active.data).toMatchObject({ locationLine: '1 Synthetic Way, Example City, CA 90000', canExecute: true })
  expect(active.data?.tasks[0]).toMatchObject({ instructions: 'Follow the practice plan.' })
  const past = await fetchCaregiverPastVisitSummary('visit', 'caregiver', 'agency')
  expect(past.data).toMatchObject({ locationShort: 'Example City, CA' })
  expect(past.data?.tasks[0]).toMatchObject({ instructions: 'Follow the practice plan.' })
})

test('an unavailable selected location stays unavailable and an on-hold visit cannot be started', async () => {
  jest.mocked(getScheduledVisitsByIdsAsScheduleRows).mockResolvedValue({ data: [{ ...row, patient_address: null, status: 'on_hold' }], error: null })
  const result = await fetchCaregiverVisitExecutionDetail('visit', 'caregiver', 'agency')
  expect(result.data).toMatchObject({ locationLine: '-', locationShort: '-', statusLabel: 'On Hold', canExecute: false })
})

test('a legacy visit without a location link still displays the client address', async () => {
  jest.mocked(getScheduledVisitsByIdsAsScheduleRows).mockResolvedValue({ data: [{ ...row, patient_address_id: null, patient_address: null }], error: null })
  const result = await fetchCaregiverVisitExecutionDetail('visit', 'caregiver', 'agency')
  expect(result.data).toMatchObject({ locationLine: '2 Synthetic Way, Profile City, NY', locationShort: 'Profile City, NY' })
})

test('another caregiver cannot load address or task instructions', async () => {
  const result = await fetchCaregiverVisitExecutionDetail('visit', 'someone-else', 'agency')
  expect(result.data).toBeNull()
  expect(sql).not.toHaveBeenCalled()
})
