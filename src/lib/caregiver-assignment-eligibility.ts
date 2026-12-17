import type { CaregiverMatchOption } from '@/lib/caregiver-matching'

/** Direct assignment permits availability and skill overrides except when the caregiver is booked. */
export function isDirectAssignmentCandidate(candidate: Pick<CaregiverMatchOption, 'availability'>): boolean {
  return candidate.availability !== 'booked'
}
