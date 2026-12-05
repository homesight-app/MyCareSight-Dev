import { requireAdmin } from '@/lib/auth-helpers'
import { readPipelineReport } from '@/lib/repositories/lead-report-reads'
import AdminPipelineReport from '@/components/AdminPipelineReport'
export default async function PipelineReportPage() {
  await requireAdmin()
  return <AdminPipelineReport data={await readPipelineReport()} />
}
