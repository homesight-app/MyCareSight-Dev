export const CLIENT_STATUSES = ['in_progress', 'active', 'on_hold', 'inactive'] as const
export type ClientStatus = typeof CLIENT_STATUSES[number]
export type ScheduledClientStatus = {
  id: string
  targetStatus: 'on_hold' | 'inactive'
  endDate: string
  timeZone: string
  effectiveAt: string
  state: 'pending' | 'blocked' | 'stale'
  resultCode: string | null
}
export type ClientStatusSaveResult = {
  status: ClientStatus
  changed: boolean
  serviceEndDate: string | null
  scheduled?: boolean
  pendingChange?: ScheduledClientStatus | null
}
export const CLIENT_STATUS_LABELS: Record<ClientStatus, string> = {
  in_progress: 'In-Progress', active: 'Active', on_hold: 'On Hold', inactive: 'Inactive',
}
export function clientStatusLabel(status: string) {
  return CLIENT_STATUS_LABELS[status as ClientStatus] ?? 'Unknown'
}
export function clientStatusNeedsReason(status: string) {
  return status === 'on_hold' || status === 'inactive'
}
