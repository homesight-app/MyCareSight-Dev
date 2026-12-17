export const visitLocationExceptionReasons = [
  'permission_denied',
  'position_unavailable',
  'timed_out',
  'unsupported',
] as const

export type VisitLocationExceptionReason = typeof visitLocationExceptionReasons[number]

export const visitLocationExceptionLabels: Record<VisitLocationExceptionReason, string> = {
  permission_denied: 'Device did not grant location access',
  position_unavailable: 'Device could not determine its location',
  timed_out: 'Location request timed out',
  unsupported: 'Location services unavailable on this device',
}

export type VisitLocationExceptions = {
  clockInLocationException?: VisitLocationExceptionReason | null
  clockOutLocationException?: VisitLocationExceptionReason | null
}
