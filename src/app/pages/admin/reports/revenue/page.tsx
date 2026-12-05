import { requireAdmin } from '@/lib/auth-helpers'
import {
  readRevenueReport,
  REPORT_PAGE_SIZE,
} from '@/lib/repositories/lead-report-reads'
import AdminRevenueReport from '@/components/AdminRevenueReport'
export default async function RevenueReportPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>
}) {
  await requireAdmin()
  const data = await readRevenueReport((await searchParams).page)
  return (
    <AdminRevenueReport
      data={data}
      page={data.page}
      totalDeals={data.totalDeals}
      pageSize={REPORT_PAGE_SIZE}
    />
  )
}
