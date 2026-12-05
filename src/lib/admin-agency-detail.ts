import type AgencyDetailContent from '@/components/AgencyDetailContent'
import type { calculateLeadFinancialSummary } from '@/lib/lead-financial-summary'
type Props = Parameters<typeof AgencyDetailContent>[0]
export type AdminAgencyDetailData = Partial<
  Pick<
    Props,
    | 'licenses'
    | 'programs'
    | 'agencyLeads'
    | 'activeToken'
    | 'featurePlans'
    | 'integrationCredentials'
    | 'certificationCategoryOptions'
    | 'agencyLeadDocuments'
  >
> & {
  licenseTotal?: number
  programTotal?: number
  leadTotal?: number
  licenseStats?: { active: number; expiring: number; expired: number }
  categoryFilters?: { value: string; label: string }[]
  programStatuses?: string[]
  leadFinancials?: ReturnType<typeof calculateLeadFinancialSummary>
  licenseDetail?: Props['licenses'][number]
}
