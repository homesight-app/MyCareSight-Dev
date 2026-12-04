/** Enable only after the operator applies and verifies the manual branch migration. */
export function agencyBranchesEnabled(): boolean {
  return process.env.AGENCY_BRANCHES_ENABLED === 'true'
}

export const BRANCH_PAGE_SIZE = 25
export const BRANCH_OPTION_LIMIT = 100

export type AgencyInfoRecord = {
  id: string
  name: string
  business_type: string | null
  tax_id: string | null
  primary_license_number: string | null
  website: string | null
  physical_street_address: string | null
  physical_city: string | null
  physical_state: string | null
  physical_zip_code: string | null
  same_as_physical: boolean | null
  mailing_street_address: string | null
  mailing_city: string | null
  mailing_state: string | null
  mailing_zip_code: string | null
}

export type AgencyBranch = {
  id: string
  agency_id: string
  code: string
  name: string
  is_default: boolean
  status: 'active' | 'inactive'
  timezone: string
  street_address: string | null
  city: string | null
  state: string | null
  zip_code: string | null
  phone: string | null
  email: string | null
}

export type BranchRecordKind = 'lead' | 'client' | 'application'

export type AgencyBranchOption = Pick<AgencyBranch, 'id' | 'name' | 'status'> & {
  is_default?: boolean
}

/** Present authorized choices consistently without mutating the source rows. */
export function sortBranchOptions<T extends AgencyBranchOption>(branches: readonly T[]): T[] {
  return [...branches].sort((left, right) =>
    Number(!!right.is_default) - Number(!!left.is_default) ||
    left.name.localeCompare(right.name, 'en', { sensitivity: 'base' }) ||
    left.id.localeCompare(right.id))
}

export function branchOptionLabel(branch: Omit<AgencyBranchOption, 'id'>): string {
  return branch.name + (branch.is_default ? ' (default)' : '') +
    (branch.status === 'inactive' ? ' (inactive)' : '')
}

/** Missing metadata must never be presented as a missing assignment. */
export function recordBranchLabel(record: { branch_id?: string | null; branch_name?: string | null }): string {
  return record.branch_name || (record.branch_id === null ? 'Not assigned' : 'Branch unavailable')
}
