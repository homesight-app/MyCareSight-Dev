import { z } from 'zod'

export const licenseUploadCleanupSchema = z
  .object({
    path: z.string().min(1).max(2048),
    cleanupToken: z.string().min(1).max(8192),
  })
  .strict()
export const licenseUploadCleanupBatchSchema = z
  .array(licenseUploadCleanupSchema)
  .max(10)

export const licenseCreationDocumentsSchema = z
  .array(
    z
      .object({
        url: z.string().min(1).max(2048),
        name: z.string().trim().min(1).max(512),
        type: z.string().max(120).nullable(),
      })
      .strict()
  )
  .max(10)

export const licenseDocumentCommitSchema = z
  .object({
    license_id: z.uuid(),
    document_name: z.string().trim().min(1).max(512),
    // New writes use server-owned keys. URL/legacy aliases could evade exact-key cleanup locks.
    // Existing migrated rows are read as before; they are not rewritten here.
    document_url: z
      .string()
      .min(1)
      .max(2048)
      .refine(
        (path) =>
          !/^[a-z][a-z0-9+.-]*:/i.test(path) &&
          !path.startsWith('/') &&
          !path.includes('\\') &&
          !path.includes('\0') &&
          !path.includes('?') &&
          !path.includes('#') &&
          !path.includes('/storage/v1/object/') &&
          !path.split('/').some((part) => part === '.' || part === '..')
      ),
    document_type: z.string().max(120).nullable().optional(),
    expiry_date: z.iso.date().nullable().optional(),
  })
  .strict()
