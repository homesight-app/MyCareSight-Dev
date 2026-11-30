import 'server-only'
import * as q from '@/lib/supabase/query'
import { getCachedNonSkilledTasks } from '@/lib/server-cache/reference-lists'
import { getConvertedLeadDocumentsForPatient } from '@/lib/repositories/lead-documents'
import { getAgencyAllowedCapabilities } from '@/lib/feature-access'
import { isCareOperationsClientTab } from '@/lib/constants/feature-keys'

export type AgencyClientDetailTab =
  | 'overview'
  | 'medical'
  | 'representatives'
  | 'documents'
  | 'caregiver-requirements'
  | 'incidents'
  | 'notes'
  | 'schedule'
  | 'contracts'
  | 'adls'
  | 'skilled-tasks'

const VALID_TABS = new Set<AgencyClientDetailTab>([
  'overview', 'medical', 'representatives', 'documents', 'caregiver-requirements',
  'incidents', 'notes', 'contracts', 'schedule', 'adls', 'skilled-tasks',
])

export function normalizeAgencyClientDetailTab(value: string | null | undefined): AgencyClientDetailTab {
  return VALID_TABS.has(value as AgencyClientDetailTab) ? value as AgencyClientDetailTab : 'overview'
}

async function dataOrThrow<T>(
  request: Promise<{ data: T | null; error?: unknown }>,
  fallback: T,
): Promise<T> {
  const result = await request
  if (result.error) throw result.error
  return result.data ?? fallback
}

async function loadAgencyClientDetailBundleUncached(
  patientId: string,
  viewerUserId: string,
  requestedTab: AgencyClientDetailTab,
) {
  const profile = await dataOrThrow(q.getAgencyIdFromProfile(viewerUserId), null)
  const agencyId = profile?.agency_id ?? null
  if (!agencyId) return null
  const allowed = await getAgencyAllowedCapabilities(agencyId)
  if (!allowed.includes('client_management') || (isCareOperationsClientTab(requestedTab) && !allowed.includes('care_operations'))) return null

  const client = await dataOrThrow(q.getPatientByIdAndAgencyId(patientId, agencyId), null)
  if (!client) return null

  const needsAdls = requestedTab === 'adls' || requestedTab === 'schedule'
  const needsSkilled = requestedTab === 'skilled-tasks' || requestedTab === 'schedule'

  const [
    allClients,
    representativesList,
    caregiverRequirements,
    incidentsList,
    adlsList,
    adlSchedulesList,
    staffList,
    contractedHoursList,
    serviceContracts,
    skilledCarePlanTasks,
    skilledSchedulesList,
    adlTaskCatalog,
    skilledTaskCatalog,
    convertedLeadDocuments,
  ] = await Promise.all([
    dataOrThrow(q.getPatientsByAgencyIdMinimal(agencyId), []),
    requestedTab === 'representatives'
      ? dataOrThrow(q.getRepresentativesByPatientId(patientId), [])
      : Promise.resolve([]),
    (requestedTab === 'caregiver-requirements' || requestedTab === 'schedule')
      ? dataOrThrow(q.getCaregiverRequirementsByPatientId(patientId), null)
      : Promise.resolve(null),
    requestedTab === 'incidents'
      ? dataOrThrow(q.getIncidentsByPatientId(patientId), [])
      : Promise.resolve([]),
    needsAdls ? dataOrThrow(q.getAdlsByPatientId(patientId), []) : Promise.resolve([]),
    needsAdls ? dataOrThrow(q.getPatientAdlDaySchedulesByPatientId(patientId), []) : Promise.resolve([]),
    requestedTab === 'schedule'
      ? dataOrThrow(q.getStaffMembersByAgencyId(agencyId, { status: 'active' }), [])
      : Promise.resolve([]),
    requestedTab === 'schedule' ? dataOrThrow(q.getPatientContractedHoursByPatientId(patientId), []) : Promise.resolve([]),
    requestedTab === 'schedule' ? dataOrThrow(q.getPatientServiceContractsByPatientId(patientId), []) : Promise.resolve([]),
    needsSkilled ? dataOrThrow(q.getPatientSkilledCarePlanTasks(patientId), []) : Promise.resolve([]),
    needsSkilled ? dataOrThrow(q.getPatientSkilledDaySchedulesByPatientId(patientId), []) : Promise.resolve([]),
    needsAdls
      ? getCachedNonSkilledTasks().then((result) => {
          if (result.error) throw new Error(result.error)
          return (result.data ?? []).map((task) => ({ name: task.name, group: task.categoryName }))
        })
      : Promise.resolve([]),
    needsSkilled ? dataOrThrow(q.getTaskCatalogSkilledTasks(), []) : Promise.resolve([]),
    requestedTab === 'documents'
      ? getConvertedLeadDocumentsForPatient(patientId, agencyId)
      : Promise.resolve([]),
  ])

  return {
    client,
    allClients,
    representativesList,
    caregiverRequirements,
    incidentsList,
    adlsList,
    adlSchedulesList,
    staffList,
    contractedHoursList,
    serviceContracts,
    skilledCarePlanTasks,
    skilledSchedulesList,
    adlTaskCatalog,
    skilledTaskCatalog,
    convertedLeadDocuments,
  }
}

/** Current, patient-scoped payload with tab-specific related data. */
export function getCachedAgencyClientDetailBundle(
  patientId: string,
  viewerUserId: string,
  requestedTab: AgencyClientDetailTab,
) {
  return loadAgencyClientDetailBundleUncached(patientId, viewerUserId, requestedTab)
}
