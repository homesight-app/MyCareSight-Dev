'use server'
import type { PatientDocument } from '@/lib/supabase/query/patients'
/** No UI caller remains. Arbitrary JSON snapshots cannot establish file ownership. */
export async function updateStaffMemberDocumentsAction(
  _id: string,
  _documents: PatientDocument[],
) {
  return { error: 'Use the caregiver document upload or removal controls.' }
}
