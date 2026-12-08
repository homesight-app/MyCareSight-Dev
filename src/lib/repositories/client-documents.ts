import 'server-only'
import { readPatientDocuments } from '@/lib/patient-document-metadata'
import { randomUUID } from 'node:crypto'
import sql from '@/db'
import { withAgencyClientManager } from './client-management-access'
import {
  clientDocumentListSchema,
  commitClientDocumentSchema,
} from '@/lib/schemas/client-documents'
import { CLIENT_DOCUMENT_PAGE_SIZE, type ClientDocumentPage } from '@/lib/client-documents'
import { readStorageCleanupToken } from '@/lib/storage/cleanup-token'
import { getFileMetadata } from '@/lib/storage/client'
import { STORAGE_BUCKET, STORAGE_UPLOAD_MAX_BYTES } from '@/lib/storage/contracts'

export async function lockClientDocumentUpload(path: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${path}, 5701))`
}
export async function registeredClientDocumentUpload(
  path: string,
  bucket: typeof STORAGE_BUCKET.PATIENT | typeof STORAGE_BUCKET.LEAD = STORAGE_BUCKET.PATIENT
) {
  const [row] =
    await sql`SELECT id FROM public.client_document_files WHERE storage_bucket=${bucket} AND storage_path=${path} LIMIT 1`
  if (row || bucket !== STORAGE_BUCKET.LEAD) return !!row
  // Platform acquisition leads have no agency/client registry row. Protect them too.
  const [leadFile] = await sql`SELECT id FROM public.lead_documents WHERE file_url=${path} LIMIT 1`
  return !!leadFile
}
export async function readClientDocumentPage(input: unknown): Promise<ClientDocumentPage> {
  const p = clientDocumentListSchema.parse(input)
  return withAgencyClientManager(async (actor) => {
    const [patient] =
      await sql`SELECT id FROM public.patients WHERE id=${p.patientId}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1`
    if (!patient) throw new Error('Not authorized')
    if (p.contractId) {
      const [contract] =
        await sql`SELECT id FROM public.patient_service_contracts WHERE id=${p.contractId}::uuid AND patient_id=${p.patientId}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1`
      if (!contract) throw new Error('Not authorized')
    }
    const order =
      p.sort === 'name'
        ? sql`lower(file_name)`
        : p.sort === 'source'
          ? sql`source_type`
          : p.sort === 'type'
            ? sql`lower(document_type)`
            : sql`uploaded_at`
    const dir = p.dir === 'asc' ? sql`ASC` : sql`DESC`
    const [result] = await sql<{ page: ClientDocumentPage }[]>`WITH base AS (
      SELECT f.id,f.patient_id,f.source_type,f.source_record_id,f.file_name,f.document_type,f.size_bytes::float8,to_char(f.uploaded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS uploaded_at,
        CASE WHEN f.source_type='contract' THEN coalesce(nullif(c.contract_name,''),c.contract_type,'Service contract')
          WHEN f.source_type='incident' THEN 'Incident report' WHEN f.source_type='lead' THEN 'Lead documents' ELSE 'Client profile' END AS source_title,
        CASE WHEN f.source_type='contract' THEN c.id IS NOT NULL WHEN f.source_type='incident' THEN i.id IS NOT NULL
          WHEN f.source_type='lead' THEN l.id IS NOT NULL ELSE true END AS source_available
      FROM public.client_document_files f
      LEFT JOIN public.patient_service_contracts c ON f.source_type='contract' AND c.id=f.source_record_id AND c.patient_id=f.patient_id AND c.agency_id=f.agency_id
      LEFT JOIN public.patient_incidents i ON f.source_type='incident' AND i.id=f.source_record_id AND i.patient_id=f.patient_id
      LEFT JOIN public.leads l ON f.source_type='lead' AND l.id=f.source_record_id AND l.converted_client_id=f.patient_id AND l.agency_id=f.agency_id
      WHERE f.patient_id=${p.patientId}::uuid AND f.agency_id=${actor.agencyId}::uuid AND f.removed_at IS NULL
        AND (${p.contractId ?? null}::uuid IS NULL OR (f.source_type='contract' AND f.source_record_id=${p.contractId ?? null}::uuid))
    ), filtered AS (
      SELECT * FROM base WHERE (${p.source}='all' OR source_type=${p.source}) AND (${p.type}='all' OR coalesce(document_type,'Other')=${p.type})
        AND (${p.search}='' OR position(lower(${p.search}) IN lower(concat_ws(' ',file_name,document_type,source_title)))>0)
    ), page_rows AS (
      SELECT * FROM filtered ORDER BY ${order} ${dir} NULLS LAST,id LIMIT ${CLIENT_DOCUMENT_PAGE_SIZE} OFFSET ${p.page * CLIENT_DOCUMENT_PAGE_SIZE}
    ), read_audit AS (
      INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
      VALUES(${actor.agencyId}::uuid,'patients',${p.patientId}::uuid,'READ',${actor.id}::uuid,
        ${JSON.stringify({ operation: 'list_client_documents' })}::jsonb) RETURNING record_id
    ) SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(page_rows ORDER BY ${order} ${dir} NULLS LAST,id) FROM page_rows),'[]'::jsonb),
      'totalCount',(SELECT count(*) FROM filtered),
      'types',coalesce((SELECT jsonb_agg(document_type ORDER BY document_type) FROM (SELECT DISTINCT coalesce(document_type,'Other') AS document_type FROM base ORDER BY document_type LIMIT 100) t),'[]'::jsonb)) AS page`
    return result.page
  })
}
export async function commitClientDocument(input: unknown) {
  const p = commitClientDocumentSchema.parse(input)
  return withAgencyClientManager(async (actor) => {
    const claim = readStorageCleanupToken(p.upload.cleanupToken)
    if (
      !claim ||
      claim.actorId !== actor.id ||
      claim.agencyId !== actor.agencyId ||
      claim.bucket !== STORAGE_BUCKET.PATIENT ||
      claim.path !== p.upload.path ||
      claim.recordId !== (p.contractId ?? p.incidentId ?? p.patientId) ||
      claim.tableName !==
        (p.contractId
          ? 'patient_service_contracts'
          : p.incidentId
            ? 'patient_incidents'
            : 'patients')
    )
      throw new Error('Invalid upload')
    const [patient] =
      await sql`SELECT id FROM public.patients WHERE id=${p.patientId}::uuid AND agency_id=${actor.agencyId}::uuid LIMIT 1 FOR SHARE`
    if (!patient) throw new Error('Not authorized')
    if (p.contractId) {
      const [c] =
        await sql`SELECT id FROM public.patient_service_contracts WHERE id=${p.contractId}::uuid AND patient_id=${p.patientId}::uuid AND agency_id=${actor.agencyId}::uuid AND contract_type<>'weekly_hours' LIMIT 1 FOR SHARE`
      if (!c) throw new Error('Not authorized')
    }
    if (p.incidentId) {
      const [incident] =
        await sql`SELECT id FROM public.patient_incidents WHERE id=${p.incidentId}::uuid AND patient_id=${p.patientId}::uuid FOR UPDATE`
      if (!incident) throw new Error('Not authorized')
    }
    const prefix = p.incidentId
      ? p.patientId + '/incidents/' + p.incidentId + '_'
      : p.contractId
        ? p.patientId + '/contracts/' + p.contractId + '/'
        : p.patientId + '/'
    if (!claim.path.startsWith(prefix)) throw new Error('Invalid upload')
    await lockClientDocumentUpload(claim.path)
    if (await registeredClientDocumentUpload(claim.path)) throw new Error('Upload already attached')
    const metadata = await getFileMetadata(claim.bucket, claim.path, STORAGE_UPLOAD_MAX_BYTES)
    if (!metadata || metadata.contentLength !== p.size) throw new Error('Unable to verify upload')
    if (p.incidentId) {
      await sql`UPDATE public.patient_incidents SET file_path=${claim.path},file_name=${p.name} WHERE id=${p.incidentId}::uuid AND patient_id=${p.patientId}::uuid`
      const [registered] = await sql<
        { id: string }[]
      >`SELECT id FROM public.client_document_files WHERE source_type='incident' AND source_record_id=${p.incidentId}::uuid AND patient_id=${p.patientId}::uuid AND agency_id=${actor.agencyId}::uuid AND storage_path=${claim.path} AND removed_at IS NULL`
      if (!registered) throw new Error('Unable to confirm incident attachment')
      return registered.id
    }
    const id = randomUUID()
    await sql`INSERT INTO public.client_document_files(id,agency_id,patient_id,source_type,source_record_id,source_document_id,storage_bucket,storage_path,file_name,document_type,size_bytes,uploaded_at,uploaded_by)
      VALUES(${id}::uuid,${actor.agencyId}::uuid,${p.patientId}::uuid,${p.contractId ? 'contract' : 'client'},${p.contractId ?? p.patientId}::uuid,${id},'patient-documents',${claim.path},${p.name},${p.contractId ? 'Service contract' : 'Other'},${p.size},clock_timestamp(),${actor.id}::uuid)`
    // The database trigger must persist non-content evidence in this transaction.
    return id
  })
}
export async function removeClientDocument(id: string, patientId: string) {
  return withAgencyClientManager(async (actor) => {
    // All document writers lock the parent before registry rows or an upload path.
    const [patient] = await sql<{ id: string }[]>`
      SELECT id FROM public.patients
      WHERE id=${patientId}::uuid AND agency_id=${actor.agencyId}::uuid FOR UPDATE`
    if (!patient) throw new Error('Not authorized')
    const [row] = await sql<
      { id: string; source_type: string; storage_path: string; legacy_managed: boolean }[]
    >`SELECT f.id,f.source_type,f.storage_path,f.legacy_managed FROM public.client_document_files f JOIN public.patients p ON p.id=f.patient_id AND p.agency_id=f.agency_id
      WHERE f.id=${id}::uuid AND f.patient_id=${patientId}::uuid AND f.agency_id=${actor.agencyId}::uuid AND f.removed_at IS NULL FOR UPDATE OF f`
    if (!row || !['client', 'contract'].includes(row.source_type))
      throw new Error('Manage attachments from their source record')
    if (row.legacy_managed) {
      const [legacy] = await sql<{ documents: unknown }[]>`
        SELECT documents FROM public.patients WHERE id=${patientId}::uuid AND agency_id=${actor.agencyId}::uuid`
      const kept = readPatientDocuments(legacy.documents).filter((d) => d.path !== row.storage_path)
      await sql`UPDATE public.patients SET documents=${JSON.stringify(kept)}::jsonb WHERE id=${patientId}::uuid AND agency_id=${actor.agencyId}::uuid`
    }
    const removed =
      await sql`UPDATE public.client_document_files SET removed_at=clock_timestamp() WHERE id=${id}::uuid AND agency_id=${actor.agencyId}::uuid RETURNING id`
    if (!removed[0]) throw new Error('Unable to remove attachment')
  })
}

/** A failed upload may have committed remotely. Never discard an attached report. */
export async function discardUnattachedIncident(patientId: string, incidentId: string) {
  return withAgencyClientManager(async (actor) => {
    const removed = await sql`
      DELETE FROM public.patient_incidents i
      WHERE i.id=${incidentId}::uuid AND i.patient_id=${patientId}::uuid
        AND coalesce(i.file_path,'')=''
        AND EXISTS(SELECT 1 FROM public.patients p
          WHERE p.id=i.patient_id AND p.agency_id=${actor.agencyId}::uuid)
      RETURNING i.id`
    return !!removed[0]
  })
}
