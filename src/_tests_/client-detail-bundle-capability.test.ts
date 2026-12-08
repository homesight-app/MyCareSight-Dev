/** @jest-environment node */
import { getCachedAgencyClientDetailBundle } from '@/lib/server-cache/agency-client-detail-bundle'
import { getAgencyAllowedCapabilities } from '@/lib/feature-access'
import * as q from '@/lib/supabase/query'
import { getConvertedLeadDocumentsForPatient } from '@/lib/repositories/lead-documents'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/feature-access', () => ({ getAgencyAllowedCapabilities: jest.fn() }))
jest.mock('@/lib/repositories/lead-documents', () => ({ getConvertedLeadDocumentsForPatient: jest.fn() }))
jest.mock('@/lib/server-cache/reference-lists', () => ({ getCachedNonSkilledTasks: jest.fn(async () => ({ data: [], error: null })) }))
jest.mock('@/lib/supabase/query', () => {
  const rows = () => jest.fn(async () => ({ data: [], error: null }))
  return { getAgencyIdFromProfile: jest.fn(async () => ({ data: { agency_id: 'synthetic-agency' } })), getPatientByIdAndAgencyId: jest.fn(async () => ({ data: { id: 'synthetic-patient' } })),
    getPatientsByAgencyIdMinimal: rows(), getRepresentativesByPatientId: rows(), getCaregiverRequirementsByPatientId: rows(), getIncidentsByPatientId: rows(),
    getAdlsByPatientId: rows(), getPatientAdlDaySchedulesByPatientId: rows(), getStaffMembersByAgencyId: rows(), getPatientContractedHoursByPatientId: rows(),
    getPatientServiceContractsByPatientId: rows(), getPatientSkilledCarePlanTasks: rows(), getPatientSkilledDaySchedulesByPatientId: rows(), getTaskCatalogSkilledTasks: rows() }
})
beforeEach(() => { jest.clearAllMocks(); jest.mocked(getAgencyAllowedCapabilities).mockResolvedValue(['client_management']) })
test.each(['schedule','adls','skilled-tasks'] as const)('bundle rejects unauthorized %s payload independently of the route', async tab => {
  expect(await getCachedAgencyClientDetailBundle('synthetic-patient','synthetic-user',tab)).toBeNull()
  expect(q.getPatientByIdAndAgencyId).not.toHaveBeenCalled()
  expect(q.getAdlsByPatientId).not.toHaveBeenCalled()
  expect(q.getPatientSkilledCarePlanTasks).not.toHaveBeenCalled()
})
test('Overview keeps existing client attributes but does not load either care task tab', async () => {
  expect(await getCachedAgencyClientDetailBundle('synthetic-patient','synthetic-user','overview')).toBeTruthy()
  expect(q.getAdlsByPatientId).not.toHaveBeenCalled()
  expect(q.getPatientSkilledCarePlanTasks).not.toHaveBeenCalled()
  expect(q.getTaskCatalogSkilledTasks).not.toHaveBeenCalled()
  expect(q.getPatientContractedHoursByPatientId).not.toHaveBeenCalled()
  expect(q.getPatientServiceContractsByPatientId).not.toHaveBeenCalled()
  expect(q.getPatientsByAgencyIdMinimal).not.toHaveBeenCalled()
  expect(q.getPatientByIdAndAgencyId).toHaveBeenCalledWith('synthetic-patient','synthetic-agency',{tab:'overview'})
})

test('Contracts streams its shell and leaves all history loading to the bounded table', async () => {
  expect(await getCachedAgencyClientDetailBundle('synthetic-patient','synthetic-user','contracts')).toBeTruthy()
  expect(q.getPatientServiceContractsByPatientId).not.toHaveBeenCalled()
  expect(q.getPatientContractedHoursByPatientId).not.toHaveBeenCalled()
})

test.each(['overview', 'documents', 'contracts'] as const)('%s does not preload an unbounded document collection', async tab => {
  const bundle = await getCachedAgencyClientDetailBundle('synthetic-patient', 'synthetic-user', tab)
  expect(bundle?.convertedLeadDocuments).toEqual([])
  expect(getConvertedLeadDocumentsForPatient).not.toHaveBeenCalled()
  expect(q.getPatientByIdAndAgencyId).toHaveBeenCalledWith('synthetic-patient', 'synthetic-agency', { tab })
  expect(q.getIncidentsByPatientId).not.toHaveBeenCalled()
})

test('Schedule retains both contract sources for historical visit and hours rules', async () => {
  jest.mocked(getAgencyAllowedCapabilities).mockResolvedValue(['client_management','care_operations'])
  expect(await getCachedAgencyClientDetailBundle('synthetic-patient','synthetic-user','schedule')).toBeTruthy()
  expect(q.getPatientServiceContractsByPatientId).toHaveBeenCalledTimes(1)
  expect(q.getPatientContractedHoursByPatientId).toHaveBeenCalledTimes(1)
})
test('authorized skilled-tab payload excludes unopened non-skilled data', async () => {
  jest.mocked(getAgencyAllowedCapabilities).mockResolvedValue(['client_management','care_operations'])
  expect(await getCachedAgencyClientDetailBundle('synthetic-patient','synthetic-user','skilled-tasks')).toBeTruthy()
  expect(q.getPatientSkilledCarePlanTasks).toHaveBeenCalledTimes(1)
  expect(q.getPatientSkilledDaySchedulesByPatientId).toHaveBeenCalledTimes(1)
  expect(q.getAdlsByPatientId).not.toHaveBeenCalled()
})
