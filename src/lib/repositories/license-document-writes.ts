import 'server-only'
import { z } from 'zod'
import sql from '@/db'
import { withAgencyStaffAccess } from './agency-staff-access'
import { lockLicenseDocumentUpload } from './license-document-uploads'
import { normalizeBlobPath, removeFiles } from '@/lib/storage/client'
import { auditStoredObjectAccess } from '@/lib/storage/authorization'

/** Database removal and its required audit commit before any external object is removed. */
export async function removeLicenseDocumentMetadata(
  id: string,
  agencyId: string
) {
  if (!z.uuid().safeParse(id).success) throw new Error('Invalid document.')
  return withAgencyStaffAccess(agencyId, async (actor) => {
    const [document] = await sql<
      { id: string; license_id: string; document_url: string }[]
    >`
      SELECT d.id,d.license_id,d.document_url FROM public.license_documents d
      JOIN public.licenses l ON l.id=d.license_id
      WHERE d.id=${id}::uuid AND l.agency_id=${agencyId}::uuid FOR UPDATE OF d`
    if (!document) throw new Error('Document unavailable.')
    await lockLicenseDocumentUpload(document.document_url)
    const removed =
      await sql`DELETE FROM public.license_documents WHERE id=${document.id}::uuid AND license_id=${document.license_id}::uuid RETURNING id`
    if (removed.length !== 1) throw new Error('Document unavailable.')
    await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${agencyId}::uuid,'license_documents',${document.id}::uuid,'DELETE',${actor.id}::uuid,
        '{"operation":"remove_license_document_metadata"}'::jsonb)`
    return {
      licenseId: document.license_id,
      path: document.document_url,
      actorId: actor.id,
    }
  })
}

/** Server-only continuation of a committed metadata removal, including migrated URL aliases. */
export async function cleanupDetachedLicenseDocument(
  agencyId: string,
  removed: Awaited<ReturnType<typeof removeLicenseDocumentMetadata>>
) {
  return withAgencyStaffAccess(agencyId, async (actor) => {
    if (actor.id !== removed.actorId) throw new Error('Forbidden')
    const [parent] =
      await sql`SELECT id FROM public.licenses WHERE id=${removed.licenseId}::uuid AND agency_id=${agencyId}::uuid`
    if (!parent) throw new Error('License unavailable')
    const key = normalizeBlobPath('application-documents', removed.path)
    await lockLicenseDocumentUpload(key)
    // New attachments lock the canonical server key. Legacy URL aliases must also protect
    // shared bytes; neither a URL nor a storage key is accepted from the client here.
    const suffix = '/object/public/application-documents/' + key
    const [attached] =
      await sql`SELECT 1 FROM public.license_documents d JOIN public.licenses l ON l.id=d.license_id
      WHERE l.agency_id=${agencyId}::uuid AND (d.document_url=${key} OR d.document_url=${removed.path}
        OR right(d.document_url,length(${suffix}))=${suffix}) LIMIT 1`
    if (attached) return // Another saved document still owns these bytes.
    await auditStoredObjectAccess(
      actor.id,
      { agencyId, recordId: removed.licenseId, tableName: 'licenses' },
      'DELETE'
    )
    const { error } = await removeFiles('application-documents', [key], {
      strict: true,
    })
    if (error) throw new Error('File cleanup unavailable')
  })
}
