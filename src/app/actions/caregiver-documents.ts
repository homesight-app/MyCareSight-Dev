'use server'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import type { PatientDocument } from '@/lib/supabase/query/patients'
import { uploadFile, removeFiles } from '@/lib/storage/client'
import {
  STORAGE_BUCKET,
  STORAGE_UPLOAD_MAX_BYTES,
  STORAGE_UPLOAD_FILE_EXTENSIONS,
} from '@/lib/storage/contracts'
import {
  withCaregiverDocumentAccess,
  changeCaregiverDocuments,
} from '@/lib/repositories/caregiver-document-writes'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'

function revalidate(id: string) {
  revalidatePath('/pages/agency/caregiver/' + id)
  revalidatePath('/pages/agency/caregiver')
}
export async function uploadCaregiverDocumentsAction(
  id: string,
  formData: FormData,
  _existingDocs: PatientDocument[]
): Promise<{ error: string | null; data: PatientDocument[] | null }> {
  const files = formData.getAll('file')
  if (
    !z.uuid().safeParse(id).success ||
    files.length < 1 ||
    files.length > 10 ||
    files.some(
      (file) =>
        !(file instanceof File) ||
        file.size < 1 ||
        file.size > STORAGE_UPLOAD_MAX_BYTES ||
        !Object.prototype.hasOwnProperty.call(
          STORAGE_UPLOAD_FILE_EXTENSIONS,
          file.type.toLowerCase()
        )
    )
  ) {
    return {
      data: null,
      error: 'Select up to 10 supported files, each 10 MB or smaller.',
    }
  }
  let stage:
    | 'caregiver-document-access'
    | 'caregiver-document-upload'
    | 'caregiver-document-commit' = 'caregiver-document-access'
  try {
    await withCaregiverDocumentAccess(id, async () => undefined)
    stage = 'caregiver-document-upload'
    const additions: PatientDocument[] = []
    for (const file of files as File[]) {
      const documentId = randomUUID(),
        path =
          id +
          '/' +
          documentId +
          '.' +
          STORAGE_UPLOAD_FILE_EXTENSIONS[file.type.toLowerCase()]
      const { error } = await uploadFile(
        STORAGE_BUCKET.STAFF_MEMBER,
        path,
        file,
        { upsert: false, contentType: file.type }
      )
      if (error) throw error
      additions.push({
        id: documentId,
        name: file.name,
        path,
        uploaded_at: new Date().toISOString(),
        size: file.size,
      })
    }
    stage = 'caregiver-document-commit'
    const result = await changeCaregiverDocuments(id, { append: additions })
    revalidate(id)
    return { data: result.documents, error: null }
  } catch (error) {
    reportDatabaseDiagnostic(stage, 'failed', error)
    // Do not delete possibly committed bytes after a connection/commit failure. Unattached
    // private objects require reviewed cleanup; the client must refresh before another upload.
    return {
      data: null,
      error: 'Unable to confirm document save. Refresh before retrying.',
    }
  }
}
export async function deleteCaregiverDocumentAction(
  id: string,
  path: string,
  _updatedDocs: PatientDocument[]
): Promise<{ error: string | null }> {
  if (
    !z.uuid().safeParse(id).success ||
    typeof path !== 'string' ||
    path.length > 2048
  )
    return { error: 'Invalid document.' }
  try {
    const result = await changeCaregiverDocuments(id, { remove: path })
    // Only remove the server-loaded exact key after metadata and the required audit commit.
    const { error } = await removeFiles(
      STORAGE_BUCKET.STAFF_MEMBER,
      [result.removed!.path],
      { strict: true }
    )
    revalidate(id)
    if (error)
      return {
        error:
          'Document access was removed, but file cleanup could not be confirmed. Refresh before retrying.',
      }
    return { error: null }
  } catch (error) {
    reportDatabaseDiagnostic('caregiver-document-delete', 'failed', error)
    return {
      error: 'Unable to confirm document removal. Refresh before retrying.',
    }
  }
}
