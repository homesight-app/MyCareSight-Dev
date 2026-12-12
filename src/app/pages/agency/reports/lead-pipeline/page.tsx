import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { assertAgencyReportsPageAccess } from '@/lib/agency-reports-access'
import { readAgencyLeadStageCounts } from '@/lib/repositories/agency-lead-reads'
import { getAgencyLeadStagesAction } from '@/app/actions/agency-lead-stages'
import PageHeader from '@/components/ui/PageHeader'
import { AGENCY_LEAD_OUTCOME_LABELS } from '@/lib/constants/lead-configs'

export default async function LeadPipelineReportPage() {
  const session = await getSession()
  if (!session) redirect('/pages/auth/login')
  await assertAgencyReportsPageAccess(session!.profile)

  const agencyId = (session!.profile as { agency_id?: string | null } | null)?.agency_id ?? null
  if (!agencyId) redirect('/pages/agency/reports')

  const [stagesResult, leadsResult] = await Promise.all([
    getAgencyLeadStagesAction(agencyId),
    readAgencyLeadStageCounts(agencyId),
  ])

  const header = <PageHeader
    title="Lead Pipeline Report"
    subtitle="Active patient leads by pipeline stage"
    back={{ href: '/pages/agency/reports', label: 'Back to Reports' }}
  />
  if (!stagesResult.success || !stagesResult.data || leadsResult.error || !leadsResult.data) {
    return (
      <div className="space-y-6">
        {header}
        <div role="alert" className="bg-white rounded-xl border border-gray-200 p-5">
          <p>Unable to load lead pipeline. Please try again.</p>
          <a href="/pages/agency/reports/lead-pipeline" className="text-primary underline">Try again</a>
        </div>
      </div>
    )
  }

  const stages = stagesResult.data ?? []
  const leads = leadsResult.data ?? []

  // Count leads per stage
  const countsMap: Record<string, number> = {}
  for (const lead of leads) {
    countsMap[lead.stage] = lead.count
  }

  const lostStages = stages.filter(s => s.is_lost)
  const activeStages = stages.filter(s => !s.is_lost)

  const pipelineTotal = activeStages.reduce((sum, s) => sum + (countsMap[s.key] ?? 0), 0)
  const lostTotal = lostStages.reduce((sum, s) => sum + (countsMap[s.key] ?? 0), 0)
  const grandTotal = pipelineTotal + lostTotal

  return (
    <div className="space-y-6">
      {header}

      <div className="grid grid-cols-3 gap-4">
        <div className="bg-white rounded-xl border border-gray-200 p-5 text-center">
          <p className="text-3xl font-bold text-gray-900">{grandTotal}</p>
          <p className="text-sm text-gray-500 mt-1">Total Leads</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5 text-center">
          <p className="text-3xl font-bold text-gray-900">{pipelineTotal}</p>
          <p className="text-sm text-gray-500 mt-1">In Pipeline</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-5 text-center">
          <p className="text-3xl font-bold text-red-600">{lostTotal}</p>
          <p className="text-sm text-gray-500 mt-1">{AGENCY_LEAD_OUTCOME_LABELS.notSigned}</p>
        </div>
      </div>

      {/* Pipeline stages */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100">
          <h2 className="text-sm font-semibold text-gray-900">Pipeline Stages</h2>
        </div>
        {activeStages.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-gray-400">No stages configured.</p>
        ) : (
          <table className="min-w-full divide-y divide-gray-100">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Stage</th>
                <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">Leads</th>
                <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">% of Pipeline</th>
                <th className="px-5 py-3 pr-8 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">Bar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {activeStages.map(stage => {
                const count = countsMap[stage.key] ?? 0
                const pct = pipelineTotal > 0 ? Math.round((count / pipelineTotal) * 100) : 0
                return (
                  <tr key={stage.key} className="hover:bg-gray-50 transition-colors">
                    <td className="px-5 py-3 text-sm text-gray-900">
                      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${stage.color}`}>
                        {stage.label}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-sm text-gray-900 text-right font-medium">{count}</td>
                    <td className="px-5 py-3 text-sm text-gray-500 text-right">{pct}%</td>
                    <td className="px-5 py-3 pr-8">
                      <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-blue-500 rounded-full transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Lost stages */}
      {lostStages.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-gray-100">
            <h2 className="text-sm font-semibold text-gray-900">{AGENCY_LEAD_OUTCOME_LABELS.notSigned}</h2>
          </div>
          <table className="min-w-full divide-y divide-gray-100">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider">Stage</th>
                <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">Leads</th>
                <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wider">% of All Leads</th>
                <th className="px-5 py-3 pr-8" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {lostStages.map(stage => {
                const count = countsMap[stage.key] ?? 0
                const pct = grandTotal > 0 ? Math.round((count / grandTotal) * 100) : 0
                return (
                  <tr key={stage.key} className="hover:bg-gray-50 transition-colors">
                    <td className="px-5 py-3 text-sm text-gray-900">
                      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${stage.color}`}>
                        {stage.label}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-sm text-gray-900 text-right font-medium">{count}</td>
                    <td className="px-5 py-3 text-sm text-gray-500 text-right">{pct}%</td>
                    <td className="px-5 py-3 pr-8" />
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
