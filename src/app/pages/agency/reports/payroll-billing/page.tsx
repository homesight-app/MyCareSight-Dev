import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { assertAgencyReportsPageAccess } from '@/lib/agency-reports-access'
import PayrollBillingReportContent from '@/components/PayrollBillingReportContent'
import { getPayrollBillingReportRowsAction } from '@/app/actions/payroll-billing-report'
import { requireAgencyCapability } from '@/lib/feature-access'
import FeatureLockedPage from '@/components/FeatureLockedPage'

function defaultDateRange(): { from: string; to: string } {
  const to = new Date()
  const from = new Date()
  from.setDate(from.getDate() - 30)
  return {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
  }
}

export default async function PayrollBillingReportPage() {
  const session = await getSession()
  if (!session) redirect('/pages/auth/login')

  await assertAgencyReportsPageAccess(session!.profile)
  try { await requireAgencyCapability('care_operations') } catch {
    return <FeatureLockedPage capabilityKey="care_operations" />
  }

  const { from, to } = defaultDateRange()
  const { data, error } = await getPayrollBillingReportRowsAction({dateFrom:from,dateTo:to,view:'detail'})

  return (
    <PayrollBillingReportContent
      initialData={data}
      initialDateFrom={from}
      initialDateTo={to}
      loadError={error}
    />
  )
}
