import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import TimeBillingContent from '@/components/TimeBillingContent'
import FeatureGate from '@/components/FeatureGate'
import { fetchTimeBillingRows } from '@/lib/time-billing-dashboard'
import { requireAgencyCapability } from '@/lib/feature-access'
import FeatureLockedPage from '@/components/FeatureLockedPage'
import { timeBillingMonthSchema } from '@/lib/schemas/time-billing'

export default async function TimeBillingPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; year?: string }>
}) {
  const session = await getSession()
  if (!session) redirect('/pages/auth/login')
  try {
    await requireAgencyCapability('care_operations')
  } catch {
    return <FeatureLockedPage capabilityKey="care_operations" />
  }

  const params = await searchParams
  const now = new Date()
  const period = timeBillingMonthSchema.safeParse({
    month: params.month && /^\d{1,2}$/.test(params.month) ? Number(params.month) : now.getMonth() + 1,
    year: params.year && /^\d{4}$/.test(params.year) ? Number(params.year) : now.getFullYear(),
  }).data ?? { month: now.getMonth() + 1, year: now.getFullYear() }
  const dashboard = await fetchTimeBillingRows(period)
  const agencyId = 'agencyId' in dashboard ? dashboard.agencyId : session.profile?.agency_id ?? null

  return (
    <FeatureGate capability="care_operations" agencyId={agencyId}>
      <TimeBillingContent
        initialPage={dashboard.data}
        loadError={dashboard.error ?? undefined}
        selectedMonth={period.month}
        selectedYear={period.year}
      />
    </FeatureGate>
  )
}
