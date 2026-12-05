'use server'

import { revalidatePath } from 'next/cache'
import { getSession } from '@/lib/auth'
import { withUserContext } from '@/db'
import { randomUUID } from 'node:crypto'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'
import * as q from '@/lib/supabase/query'
import { STORAGE_BUCKET } from '@/lib/storage'
import { uploadFile, removeFiles } from '@/lib/storage/client'
import { authorizeStorageUpload, auditStoredObjectAccess } from '@/lib/storage/authorization'
import { createStorageCleanupToken } from '@/lib/storage/cleanup-token'
import { cleanupLicenseUpload, LicenseUploadCleanupError } from '@/lib/storage/license-upload-cleanup'
import { licenseUploadCleanupBatchSchema } from '@/lib/schemas/license-document-upload'
import { STORAGE_UPLOAD_FILE_EXTENSIONS, STORAGE_UPLOAD_MAX_BYTES } from '@/lib/storage/contracts'

function revalidateLicensePages(agencyId: string | null) {
  if (agencyId) {
    revalidatePath(`/pages/admin/agencies/${agencyId}`)
    revalidatePath(`/pages/expert/agencies/${agencyId}`)
    revalidatePath(`/pages/agency/certifications`)
  }
  revalidatePath('/pages/admin/licenses')
  revalidatePath('/pages/agency/certifications')
}

/**
 * Upload a single license document and insert the license_documents row.
 * Used in CertificationDetailModal (add doc to existing license) and CreateLicenseModal
 * edit/owner modes (add doc to a just-created or existing license).
 */
export async function uploadLicenseDocumentAction(
  licenseId: string,
  agencyId: string | null,
  formData: FormData
): Promise<{ error: string | null }> {
  const session = await getSession()
  if (!session?.user) return { error: 'Not authenticated' }

  const file = formData.get('file') as File | null
  const documentName = formData.get('document_name') as string | null
  const documentType = formData.get('document_type') as string | null

  if (!file) return { error: 'File is required' }

  if (
    !(file instanceof File) ||
    file.size < 1 ||
    file.size > STORAGE_UPLOAD_MAX_BYTES ||
    !Object.prototype.hasOwnProperty.call(
      STORAGE_UPLOAD_FILE_EXTENSIONS,
      file.type.toLowerCase()
    )
  ) {
    return { error: 'Select a supported file, 10 MB or smaller.' }
  }
  try {
    const authorized = await withUserContext(
      session.user.id,
      session.profile?.role ?? '',
      session.profile?.agency_id ?? null,
      () => authorizeStorageUpload('license-document', licenseId)
    )
    if (!authorized || (agencyId && authorized.agencyId !== agencyId))
      return { error: 'Document not authorized.' }
    const filePath =
      authorized.pathPrefix +
      randomUUID() +
      '.' +
      STORAGE_UPLOAD_FILE_EXTENSIONS[file.type.toLowerCase()]
    const { error: uploadErr } = await uploadFile(
      STORAGE_BUCKET.APPLICATION,
      filePath,
      file,
      {
        upsert: false,
        contentType: file.type,
      }
    )
    if (uploadErr)
      return { error: 'Unable to upload document. Refresh before retrying.' }
    // Metadata and the required audit commit together. Guard compensation against an ambiguous commit.
    const { error: docErr } = await q.insertLicenseDocument({
      license_id: licenseId,
      document_name: documentName?.trim() || file.name,
      document_url: filePath,
      document_type: documentType || null,
    })
    if (docErr) {
      reportDatabaseDiagnostic('license-document-commit', 'failed', docErr)
      try {
        await cleanupLicenseUpload({
          path: filePath,
          cleanupToken: createStorageCleanupToken({
            ...authorized,
            actorId: session.user.id,
            path: filePath,
          }),
        })
      } catch {
        /* Keep possibly committed bytes; no unguarded compensation or retry. */
      }
      return {
        error: 'Unable to confirm document save. Refresh before retrying.',
      }
    }
    revalidateLicensePages(authorized.agencyId)
    return { error: null }
  } catch (error) {
    reportDatabaseDiagnostic('license-document-upload', 'failed', error)
    return {
      error: 'Unable to confirm document save. Refresh before retrying.',
    }
  }
}

/**
 * Upload one or more license document files to storage and return the stored paths.
 * Does NOT insert license_documents rows — caller passes the returned URLs to
 * createLicenseForAgency / createCertificationAndLink which perform the inserts.
 *
 * FormData fields: 'file' (repeatable), 'name' (repeatable, parallel with file), 'type' (repeatable)
 */
export async function uploadLicenseDocumentsForCreationAction(
  agencyId: string,
  formData: FormData
): Promise<{
  error: string | null
  data:
    | { url: string; name: string; type: string | null; cleanupToken: string }[]
    | null
}> {
  const session = await getSession()
  if (!session?.user) return { error: 'Not authenticated', data: null }

  const files = formData.getAll('file') as File[]
  const names = formData.getAll('name') as string[]
  const types = formData.getAll('type') as string[]

  if (files.length === 0) return { error: null, data: [] }
  if (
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
      error: 'Select up to 10 supported files, each 10 MB or smaller.',
      data: null,
    }
  }

  const uploadedPaths: string[] = []
  const result: {
    url: string
    name: string
    type: string | null
    cleanupToken: string
  }[] = []
  try {
    const authorized = await withUserContext(
      session.user.id,
      session.profile?.role ?? '',
      session.profile?.agency_id ?? null,
      () => authorizeStorageUpload('license-creation-document', agencyId)
    )
    if (!authorized)
      return { error: 'Not authorized to upload for this agency.', data: null }

    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      const fileExt = STORAGE_UPLOAD_FILE_EXTENSIONS[file.type.toLowerCase()]
      const filePath = `${authorized.pathPrefix}${randomUUID()}.${fileExt}`
      uploadedPaths.push(filePath)

      const { error: uploadErr } = await uploadFile(
        STORAGE_BUCKET.APPLICATION,
        filePath,
        file,
        {
          upsert: false,
          contentType: file.type || `application/${fileExt}`,
        }
      )
      if (uploadErr) {
        throw new Error('Upload failed')
      }
      await withUserContext(
        session.user.id,
        session.profile?.role ?? '',
        session.profile?.agency_id ?? null,
        () => auditStoredObjectAccess(session.user.id, authorized, 'UPLOAD')
      )
      result.push({
        url: filePath,
        name: names[i]?.trim() || file.name,
        type: types[i] || null,
        cleanupToken: createStorageCleanupToken({
          ...authorized,
          actorId: session.user.id,
          path: filePath,
        }),
      })
    }

    return { error: null, data: result }
  } catch {
    // Only this unreturned batch's server-generated keys can reach this compensation.
    if (uploadedPaths.length)
      await removeFiles(STORAGE_BUCKET.APPLICATION, uploadedPaths, {
        strict: true,
      })
    return {
      error: 'Unable to upload license documents. Please try again.',
      data: null,
    }
  }
}

/** Remove files from the application-documents storage bucket (cleanup on creation failure). */
export async function removeUploadedLicenseFilesAction(
  uploads: unknown
): Promise<{ error: string | null }> {
  try {
    if (!(await getSession())) return { error: 'Not authenticated' }
    const parsed = licenseUploadCleanupBatchSchema.safeParse(uploads)
    if (!parsed.success) return { error: 'Invalid cleanup request' }
    for (const upload of parsed.data) await cleanupLicenseUpload(upload)
    return { error: null }
  } catch (error) {
    return {
      error:
        error instanceof LicenseUploadCleanupError
          ? error.message
          : 'File cleanup failed',
    }
  }
}
