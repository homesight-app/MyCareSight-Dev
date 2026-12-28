import { caregiverListSortSchema } from '@/lib/schemas/caregiver-directory'
import { readCaregiverPayRates } from '@/lib/repositories/caregiver-pay-rates'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { readAgencyCaregiverDashboardStats } from '@/lib/repositories/agency-caregiver-dashboard'
import * as q from '@/lib/supabase/query'
import StaffManagementClient from '@/components/StaffManagementClient'
import FeatureGate from '@/components/FeatureGate'
import AgencyPeopleTab from '@/components/AgencyPeopleTab'
import AgencyUserManagementTabBar from '@/components/AgencyUserManagementTabBar'
import { normalizeCaregiverDirectoryStatus } from '@/lib/caregiver-directory-filters'
import { getAgencyAllowedCapabilities } from '@/lib/feature-access'
import FeatureLockedPage from '@/components/FeatureLockedPage'
import { withUserContext } from '@/db'

const PAGE_SIZE = 50

export default async function UserManagementPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; page?: string; q?: string; role?: string; status?: string;sort?:string;dir?:string }>
}) {
  const params = await searchParams
  const tab = params.tab === 'caregivers' ? 'caregivers' : 'people'

  const session = await getSession()
  if (!session) redirect('/pages/auth/login')

  const agencyId = (session.profile as { agency_id?: string | null } | null)?.agency_id ?? null
  if (!agencyId) redirect('/pages/agency')

  if (tab === 'caregivers') {
    const allowedCapabilities = await getAgencyAllowedCapabilities(agencyId)
    if (!allowedCapabilities.includes('caregiver_management')) {
      return (
        <div className="p-2 space-y-1 mt-1">
          <AgencyUserManagementTabBar />
          <FeatureLockedPage capabilityKey="caregiver_management" />
        </div>
      )
    }
  }

  let caregiverContent: React.ReactNode = null

  if (tab === 'caregivers') {
    const { data: staffRolesData } = await q.getConfigurationValuesWithSubcategories('STAFF_ROLE')
    const role = session.profile?.role ?? ''
    const canManageNotes = role === 'company_owner' || role === 'care_coordinator'
    const staffRoleNames = (staffRolesData ?? []).map((r: { name?: string }) => r.name).filter(Boolean) as string[]

    const page = Math.max(0, parseInt(params.page ?? '0') || 0)
    const search = params.q ?? ''
    const roleFilter = params.role ?? 'all'
    const statusFilter = normalizeCaregiverDirectoryStatus(params.status)
    const listSort = caregiverListSortSchema.parse({ sortKey: params.sort, sortDir: params.dir })

    const [staffResult, statsResult] = await Promise.all([
      q.getStaffMembersByAgencyIdPaginated(agencyId, { page, pageSize: PAGE_SIZE, search, status: statusFilter, role: roleFilter,...listSort }),
      readAgencyCaregiverDashboardStats(agencyId),
    ])
    const stats = statsResult.data ?? { totalStaff: 0, activeStaff: 0, expiringLicenses: 0 }

    const staffMembers = staffResult.data ?? []
    const staffMemberIds = staffMembers.map((s) => s.id)
    const todayYmd = new Date().toISOString().slice(0, 10)

    const [{ data: currentEffectivePayRates }, { data: allStaffLicensesData }] = await Promise.all([
      staffMemberIds.length > 0
        ? readCaregiverPayRates({ caregiverIds: staffMemberIds, agencyId, effectiveOn: todayYmd })
        : Promise.resolve({ data: [] as { caregiver_member_id: string; pay_rate: number; service_type: string | null; effective_start: string }[], error: null }),
      staffMemberIds.length > 0
        ? withUserContext(
            session.user.id,
            role,
            agencyId,
            () => q.getStaffLicensesByStaffMemberIds(staffMemberIds)
          )
        : Promise.resolve({ data: [], error: null }),
    ])

    const currentPayRateByCaregiverId = new Map<string, number>()
    const byCaregiver = new Map<string, typeof currentEffectivePayRates>()
    for (const row of currentEffectivePayRates ?? []) {
      const id = String((row as { caregiver_member_id: string }).caregiver_member_id)
      const existing = byCaregiver.get(id) ?? []
      existing.push(row)
      byCaregiver.set(id, existing)
    }
    byCaregiver.forEach((rows, caregiverId) => {
      const sorted = [...(rows ?? [])].sort((a, b) => {
        const sa = String((a as { effective_start?: string | null }).effective_start ?? '')
        const sb = String((b as { effective_start?: string | null }).effective_start ?? '')
        return sb.localeCompare(sa)
      })
      const defaultBand = sorted.find((r) => (r as { service_type?: string | null }).service_type == null)
      const chosen = defaultBand ?? sorted[0]
      const n = Number((chosen as { pay_rate?: number | null }).pay_rate ?? NaN)
      if (Number.isFinite(n)) currentPayRateByCaregiverId.set(caregiverId, n)
    })

    const allStaffLicenses =
      allStaffLicensesData?.map((license) => ({
        id: license.id,
        caregiver_member_id: license.caregiver_member_id,
        license_type: license.license_type,
        license_number: license.license_number || 'N/A',
        state: license.state,
        issue_date: license.issue_date,
        status: license.status,
        expiry_date: license.expiry_date,
        issuing_authority: license.issuing_authority,
        document_url: license.document_url,
        days_until_expiry: license.days_until_expiry,
      })) ?? []

    const licensesByStaff = allStaffLicenses.reduce(
      (acc: Record<string, typeof allStaffLicenses>, license) => {
        const sid = license.caregiver_member_id
        if (!acc[sid]) acc[sid] = []
        acc[sid].push(license)
        return acc
      },
      {}
    )

    const staffWithExpiringLicenses = staffMembers.map((staff) => {
      const licenses = licensesByStaff[staff.id] ?? []
      const expiringCount = licenses.filter(
        (l) => l.days_until_expiry != null && l.days_until_expiry <= 30 && l.days_until_expiry > 0
      ).length
      const pr = currentPayRateByCaregiverId.get(staff.id)
      return { ...staff, expiringLicensesCount: expiringCount, currentPayRate: pr ?? null }
    })

    caregiverContent = (
      <FeatureGate capability="caregiver_management" agencyId={agencyId}>
        <StaffManagementClient
          staffMembers={staffMembers}
          licensesByStaff={licensesByStaff}
          totalStaff={stats.totalStaff}
          activeStaff={stats.activeStaff}
          expiringLicenses={stats.expiringLicenses}
          staffWithExpiringLicenses={staffWithExpiringLicenses}
          staffRoleNames={staffRoleNames}
          canManageNotes={canManageNotes}
          canEditInformation={canManageNotes}
          agencyId={agencyId}
          totalCount={staffResult.count}
          page={page}
          pageSize={PAGE_SIZE}
          initialSearch={search}
          initialRole={roleFilter}
          initialStatus={statusFilter}
          initialSortKey={listSort.sortKey}
          initialSortDir={listSort.sortDir}
          loadError={staffResult.error ? 'Unable to load agency caregivers. Try again.' : null}
        />
      </FeatureGate>
    )
  }

  return (
    <div className="p-2 space-y-1 mt-1">
      <AgencyUserManagementTabBar />

      {tab === 'people' && <AgencyPeopleTab agencyId={agencyId} />}
      {tab === 'caregivers' && caregiverContent}
    </div>
  )
}
