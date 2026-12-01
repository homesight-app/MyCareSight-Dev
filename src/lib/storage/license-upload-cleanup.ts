import 'server-only'
import { getSession } from '@/lib/auth'
import { withUserContext } from '@/db'
import { licenseUploadCleanupSchema } from '@/lib/schemas/license-document-upload'
import {
  licenseDocumentUploadIsAttached,
  lockLicenseDocumentUpload,
} from '@/lib/repositories/license-document-uploads'
import {
  auditStoredObjectAccess,
  authorizeStorageUpload,
} from './authorization'
import { readStorageCleanupToken } from './cleanup-token'
import { removeFiles } from './client'
import { STORAGE_BUCKET } from './contracts'

export class LicenseUploadCleanupError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

/** One implementation for the legacy action and the same-origin DELETE endpoint. */
export async function cleanupLicenseUpload(input: unknown): Promise<void> {
  const session = await getSession()
  if (!session) throw new LicenseUploadCleanupError(401, 'Not authenticated')
  const parsed = licenseUploadCleanupSchema.safeParse(input)
  if (!parsed.success)
    throw new LicenseUploadCleanupError(400, 'Invalid cleanup request')
  const { path, cleanupToken } = parsed.data
  const claim = readStorageCleanupToken(cleanupToken)
  if (
    !claim ||
    claim.actorId !== session.user.id ||
    claim.path !== path ||
    claim.bucket !== STORAGE_BUCKET.APPLICATION ||
    !['agencies', 'licenses'].includes(claim.tableName)
  ) {
    throw new LicenseUploadCleanupError(404, 'Upload not found')
  }
  await withUserContext(
    session.user.id,
    session.profile?.role ?? '',
    session.profile?.agency_id ?? null,
    async () => {
      const purpose =
        claim.tableName === 'agencies'
          ? 'license-creation-document'
          : 'license-document'
      const authorized = await authorizeStorageUpload(purpose, claim.recordId)
      if (
        !authorized ||
        authorized.agencyId !== claim.agencyId ||
        authorized.recordId !== claim.recordId ||
        authorized.tableName !== claim.tableName ||
        !path.startsWith(authorized.pathPrefix)
      ) {
        throw new LicenseUploadCleanupError(404, 'Upload not found')
      }
      await lockLicenseDocumentUpload(path)
      if (await licenseDocumentUploadIsAttached(path)) {
        throw new LicenseUploadCleanupError(
          409,
          'This file is already attached to a saved document'
        )
      }
      // Record the authorized attempt before the external operation; neither contains file data.
      await auditStoredObjectAccess(session.user.id, claim, 'DELETE')
      const { error } = await removeFiles(claim.bucket, [path], {
        strict: true,
      })
      if (error) throw new Error('File cleanup failed')
    }
  )
}
