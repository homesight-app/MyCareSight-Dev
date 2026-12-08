'use client'
import { uploadStoredFile, cleanupStoredFileWithResult } from './browser'
import { commitClientDocumentAction } from '@/app/actions/client-documents'
import { STORAGE_UPLOAD_FILE_EXTENSIONS, STORAGE_UPLOAD_MAX_BYTES } from './contracts'
export function clientDocumentFileError(file: File): string | null {
  if (file.size < 1 || file.size > STORAGE_UPLOAD_MAX_BYTES)
    return 'Choose non-empty files of 10 MB or smaller.'
  if (!Object.hasOwn(STORAGE_UPLOAD_FILE_EXTENSIONS, file.type.toLowerCase()))
    return 'This file type is not supported.'
  return null
}
/** Completed files leave the queue; retrying never reuploads files already confirmed saved. */
export async function uploadClientDocumentFiles(
  patientId: string,
  contractId: string | undefined,
  files: File[]
): Promise<{ completed: number; remaining: File[]; error: string | null; unconfirmed?: boolean }> {
  let completed = 0
  for (let i = 0; i < files.length; i++) {
    const file = files[i],
      validation = clientDocumentFileError(file)
    if (validation) return { completed, remaining: files.slice(i), error: validation }
    let upload: Awaited<ReturnType<typeof uploadStoredFile>> | undefined
    try {
      upload = await uploadStoredFile(
        file,
        contractId ? 'client-contract-document' : 'patient-document',
        contractId ?? patientId
      )
      const result = await commitClientDocumentAction({
        patientId,
        contractId,
        upload,
        name: file.name,
        size: file.size,
      })
      if (!result.success) throw new Error('Metadata not confirmed')
      completed++
    } catch {
      // The cleanup boundary refuses to delete a file whose metadata already committed.
      const cleanup = upload ? await cleanupStoredFileWithResult(upload) : 'removed'
      if (cleanup === 'attached') {
        completed++
        continue
      }
      return {
        completed,
        remaining: files.slice(i),
        unconfirmed: cleanup === 'unavailable',
        error:
          'Some files could not be confirmed saved. Refresh documents before retrying to avoid duplicates.',
      }
    }
  }
  return { completed, remaining: [] as File[], error: null }
}
