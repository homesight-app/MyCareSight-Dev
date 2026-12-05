import { requireAdmin } from '@/lib/auth-helpers'
import AdminLeadsSummaryReport from '@/components/AdminLeadsSummaryReport'
export default async function LeadsSummaryReportPage() {
  await requireAdmin()
  return <AdminLeadsSummaryReport />
}
