'use server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import {
  readClientDocumentPage,
  commitClientDocument,
  removeClientDocument,
  discardUnattachedIncident,
} from '@/lib/repositories/client-documents'
import { commitClientDocumentSchema } from '@/lib/schemas/client-documents'
import { zodErrorToFieldErrors } from '@/lib/validation'
import { CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE } from '@/lib/client-documents'
import { isMissingStorageRelationError, reportReadFailure } from '@/lib/storage/diagnostics'
export async function listClientDocumentsAction(input: unknown) {
  try {
    return { success: true as const, data: await readClientDocumentPage(input) }
  } catch (error) {
    reportReadFailure('document-list', error)
    return {
      success: false as const,
      error: isMissingStorageRelationError(error)
        ? CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE
        : 'Unable to load documents. Check your access and try again.',
    }
  }
}
export async function commitClientDocumentAction(input: unknown) {
  const parsed = commitClientDocumentSchema.safeParse(input)
  if (!parsed.success)
    return {
      success: false as const,
      error: 'Check the document details.',
      fieldErrors: zodErrorToFieldErrors(parsed.error),
    }
  try {
    const id = await commitClientDocument(parsed.data)
    try {
      revalidatePath('/pages/agency/clients/' + parsed.data.patientId)
    } catch {
      /* committed */
    }
    return { success: true as const, id }
  } catch {
    return {
      success: false as const,
      error: 'Unable to attach this file. Refresh documents before retrying.',
    }
  }
}
export async function removeClientDocumentAction(id: string, patientId: string) {
  if (!z.uuid().safeParse(id).success || !z.uuid().safeParse(patientId).success)
    return { success: false as const, error: 'Invalid document.' }
  try {
    await removeClientDocument(id, patientId)
    try {
      revalidatePath('/pages/agency/clients/' + patientId)
    } catch {
      /* committed */
    }
    return { success: true as const }
  } catch {
    return {
      success: false as const,
      error: 'Unable to remove this attachment. Refresh before retrying.',
    }
  }
}

export async function discardIncidentUploadAction(patientId: string, incidentId: string) {
  if (!z.uuid().safeParse(patientId).success || !z.uuid().safeParse(incidentId).success)
    return { success: false as const }
  try {
    const discarded = await discardUnattachedIncident(patientId, incidentId)
    if (discarded) {
      try { revalidatePath('/pages/agency/clients/' + patientId) } catch { /* committed */ }
    }
    return { success: true as const, discarded }
  } catch {
    return { success: false as const }
  }
}
