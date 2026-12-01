import 'server-only'
import sql from '@/db'

/** Metadata commit and orphan cleanup must serialize on the same object key. */
export async function lockLicenseDocumentUpload(path: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${'license-document/' + path}, 0))`
}

/** Exact-path existence check only; no document contents are read. */
export async function licenseDocumentUploadIsAttached(
  path: string
): Promise<boolean> {
  const [row] =
    await sql`SELECT 1 FROM public.license_documents WHERE document_url = ${path} LIMIT 1`
  return !!row
}
