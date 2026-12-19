import { agencyBranchesEnabled } from '@/lib/agency-branches'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { withUserContext } from '@/db'
import * as q from '@/lib/supabase/query'
import ClientDetailContent from '@/components/ClientDetailContent'
import {
  getCachedAgencyClientDetailBundle,
  normalizeAgencyClientDetailTab,
} from '@/lib/server-cache/agency-client-detail-bundle'
import { getAgencyAllowedCapabilities } from '@/lib/feature-access'
import { isCareOperationsClientTab } from '@/lib/constants/feature-keys'
import FeatureLockedPage from '@/components/FeatureLockedPage'

export default async function ClientDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ tab?: string }>
}) {
  const session = await getSession()

  if (!session) {
    redirect('/pages/auth/login')
  }

  const { id } = await params
  const activeTab = normalizeAgencyClientDetailTab((await searchParams).tab)
  const agencyId = (session!.profile as { agency_id?: string | null } | null)?.agency_id ?? null
  const role = session!.profile?.role ?? ''
  const allowedCapabilities = await getAgencyAllowedCapabilities(agencyId)
  if (!allowedCapabilities.includes('client_management')) return <FeatureLockedPage capabilityKey="client_management" />
  const canSchedule = allowedCapabilities.includes('care_operations')

  if (isCareOperationsClientTab(activeTab) && !canSchedule) {
    redirect(`/pages/agency/clients/${id}`)
  }

  const [bundle, addresses] = await withUserContext(session!.user.id, role, agencyId, () =>
    Promise.all([
      getCachedAgencyClientDetailBundle(id, session!.user.id, activeTab),
      activeTab === 'overview' || activeTab === 'schedule' ? q.getPatientAddresses(id) : Promise.resolve({data:[]}),
    ])
  )

  if (!bundle) {
    redirect('/pages/agency/clients')
  }

  const canManageNotes =
    role === 'company_owner' || role === 'care_coordinator'

  return (
    <>
    <ClientDetailContent
      branchesEnabled={agencyBranchesEnabled()}
      canEditBranch={role === 'company_owner'}
      key={`${id}:${activeTab}`}
      client={bundle.client}
      allClients={bundle.allClients || []}
      representatives={bundle.representativesList}
      caregiverRequirements={bundle.caregiverRequirements}
      incidents={bundle.incidentsList}
      adls={bundle.adlsList}
      adlSchedules={bundle.adlSchedulesList}
      staff={bundle.staffList}
      contractedHours={bundle.contractedHoursList}
      skilledCarePlanTasks={bundle.skilledCarePlanTasks}
      skilledSchedules={bundle.skilledSchedulesList}
      adlTaskCatalog={bundle.adlTaskCatalog}
      skilledTaskCatalog={bundle.skilledTaskCatalog}
      serviceContracts={bundle.serviceContracts}
      initialAddresses={addresses.data ?? []}
      initialAddressLoadFailed={'error' in addresses && Boolean(addresses.error)}
      canManageNotes={canManageNotes}
      agencyId={agencyId ?? undefined}
      canSchedule={canSchedule}
      convertedLeadDocuments={bundle.convertedLeadDocuments}
    />
    </>
  )
}
