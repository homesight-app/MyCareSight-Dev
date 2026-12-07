'use server'

import { revalidatePath } from 'next/cache'
import { getSession } from '@/lib/auth'
import sql, { withUserContext } from '@/db'
import * as q from '@/lib/supabase/query'
import { removeLicenseDocumentMetadata,cleanupDetachedLicenseDocument } from '@/lib/repositories/license-document-writes'
import { requirePlatformStaffOrAgencyRole } from '@/lib/permissions'
import { certificationDetailsSchema, type CertificationDetailsInput } from '@/lib/schemas/certification-details'
import { licenseSchema } from '@/lib/schemas/license'
import { z } from 'zod'
import { withPlatformActor } from '@/lib/repositories/platform-application-dashboard'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'
import { licenseCreationDocumentsSchema } from '@/lib/schemas/license-document-upload'
import { zodErrorToFieldErrors } from '@/lib/validation'

function assertCanManageCert(role: string | null | undefined): string | null {
  const allowed = ['admin', 'expert', 'company_owner', 'care_coordinator']
  return allowed.includes(role ?? '') ? null : 'Forbidden'
}

class CertificationCreationError extends Error {
  constructor(message:string,public fieldErrors?:Record<string,string[]>){super(message)}
}

async function isActiveCertificationCategory(categoryId: string): Promise<boolean> {
  const [category] = await sql<{ id: string }[]>`
    SELECT value.id
    FROM public.configuration_values value
    JOIN public.configuration_types type ON type.id = value.type_id
    WHERE value.id = ${categoryId}::uuid
      AND type.code = 'PLAYBOOK_CATEGORY'
      AND value.parent_id IS NULL
      AND value.is_active = true
    LIMIT 1
  `
  return Boolean(category)
}

/**
 * Revalidate the dashboard licenses page so the license list refetches after create/update.
 */
export async function revalidateLicensesPage() {
  revalidatePath('/pages/agency/licenses')
}

export type CreateLicenseForAgencyInput = {
  agencyId: string
  license_name: string
  state?: string
  license_number?: string
  activated_date: string
  expiry_date: string
  renewal_due_date?: string
  category_id?: string | null
  subcategory_id?: string | null
  issuing_body?: string
  documents?: {
    url: string
    name: string
    type: string | null
  }[]
}

/**
 * Admin/expert server action to add a license directly to an agency.
 * Sets agency_id and leaves company_owner_id null (agency-owned, not user-owned).
 * Optionally attaches a license document record (file must be uploaded to storage by the caller first).
 */
export async function createLicenseForAgency(
  input: CreateLicenseForAgencyInput
): Promise<{
  error: string | null
  data: { id: string | undefined } | null
  fieldErrors?: Record<string, string[]>
}> {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated', data: null }
  const role = session.profile?.role
  if (role !== 'admin' && role !== 'expert')
    return { error: 'Forbidden', data: null }

  const parsed = licenseSchema.safeParse(input)
  if (!parsed.success) {
    return {
      error: 'Check the highlighted fields.',
      fieldErrors: zodErrorToFieldErrors(parsed.error),
      data: null,
    }
  }

  if (
    !z.uuid().safeParse(input.agencyId).success ||
    !licenseCreationDocumentsSchema.safeParse(input.documents ?? []).success ||
    (input.subcategory_id && !z.uuid().safeParse(input.subcategory_id).success)
  )
    return { error: 'Invalid certification request.', data: null }
  try {
    const result = await withPlatformActor(
      ['admin', 'expert'],
      async (actor) => {
        if (
          parsed.data.category_id &&
          !(await isActiveCertificationCategory(parsed.data.category_id))
        ) {
          return {
            error: 'Select a valid category.',
            fieldErrors: { category_id: ['Select a valid category'] },
            data: null,
          }
        }
        const { data: newLicense, error } = await q.insertLicenseReturning({
          agency_id: input.agencyId,
          company_owner_id: null,
          license_name: parsed.data.license_name,
          license_number: parsed.data.license_number || null,
          state: parsed.data.state || null,
          status: 'active',
          activated_date: parsed.data.activated_date,
          expiry_date: parsed.data.expiry_date,
          renewal_due_date: parsed.data.renewal_due_date || null,
          category_id: parsed.data.category_id || null,
          subcategory_id: input.subcategory_id || null,
          issuing_body: parsed.data.issuing_body || null,
        })

        if (error || !newLicense?.id)
          throw new Error('Certification insert unavailable')
        for (const doc of input.documents ?? []) {
          const { error: documentError } = await q.insertLicenseDocument({
            license_id: newLicense.id,
            document_name: doc.name,
            document_url: doc.url,
            document_type: doc.type,
          })
          if (documentError)
            throw new Error('Certification document insert unavailable')
        }
        await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
        VALUES(${input.agencyId}::uuid,'licenses',${newLicense.id}::uuid,'INSERT',${actor.id}::uuid,
          ${JSON.stringify({ operation: 'create_agency_certification', document_count: input.documents?.length ?? 0 })}::jsonb)`
        return { error: null, data: { id: newLicense.id } }
      }
    )
    if (!result.error) {
      revalidatePath('/pages/admin/agencies/[id]', 'page')
      revalidatePath('/pages/expert/agencies/[id]', 'page')
    }
    return result
  } catch (error) {
    reportDatabaseDiagnostic('agency-certification-create', 'failed', error)
    return {
      error: 'Unable to confirm certification save. Refresh before retrying.',
      data: null,
    }
  }
}

function revalidateCertificationPages(agencyId: string) {
  revalidatePath(`/pages/admin/agencies/${agencyId}`)
  revalidatePath(`/pages/expert/agencies/${agencyId}`)
}

/**
 * Create a new certification and immediately link it to a program with link_type='created_from'.
 * Admin/expert only. Atomically creates the license row then inserts the junction row.
 */
export async function createCertificationAndLink(
  agencyId: string,
  applicationId: string,
  certData: Omit<CreateLicenseForAgencyInput, 'agencyId'>
): Promise<{ error: string | null; fieldErrors?: Record<string, string[]> }> {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated' }
  const role = session.profile?.role
  if (role !== 'admin' && role !== 'expert') return { error: 'Forbidden' }

  if (
    !z.uuid().safeParse(agencyId).success ||
    !z.uuid().safeParse(applicationId).success
  )
    return { error: 'Invalid certification request.' }
  try {
    return await withPlatformActor(['admin', 'expert'], async (actor) => {
      const [scope] =
        await sql`SELECT id FROM public.applications WHERE id=${applicationId}::uuid AND agency_id=${agencyId}::uuid`
      if (!scope) throw new Error('Program unavailable')
      // Auto-copy category from the source application if not explicitly provided
      let enrichedCertData = { ...certData }
      if (!enrichedCertData.category_id) {
        const [app] = await sql<
          { category_id: string; subcategory_id: string | null }[]
        >`
      SELECT category_id, subcategory_id FROM applications WHERE id = ${applicationId} LIMIT 1
    `
        if (app?.category_id) {
          enrichedCertData = {
            ...enrichedCertData,
            category_id: app.category_id,
            subcategory_id: app.subcategory_id ?? null,
          }
        }
      }

      const {
        error: createErr,
        data: newCert,
        fieldErrors,
      } = await createLicenseForAgency({ ...enrichedCertData, agencyId })
      if (createErr || !newCert?.id)
        throw new CertificationCreationError(
          createErr ?? 'Certification could not be saved.',
          fieldErrors
        )

      const { error: linkErr } = await q.insertCertificationApplication({
        certification_id: newCert.id,
        application_id: applicationId,
        link_type: 'created_from',
        linked_by: session.user.id,
      })
      if (linkErr) throw new Error('Certification link unavailable')
      await sql`INSERT INTO public.audit_log(agency_id,table_name,record_id,action,performed_by_user_id,details)
    VALUES(${agencyId}::uuid,'certification_applications',${newCert.id}::uuid,'INSERT',${actor.id}::uuid,'{"operation":"link_created_certification"}'::jsonb)`

      revalidateCertificationPages(agencyId)
      return { error: null }
    })
  } catch (error) {
    if (error instanceof CertificationCreationError && error.fieldErrors)
      return { error: error.message, fieldErrors: error.fieldErrors }
    reportDatabaseDiagnostic('agency-certification-create', 'failed', error)
    return {
      error: 'Unable to confirm certification save. Refresh before retrying.',
    }
  }
}

/** Link an existing application to a certification (from the cert view). */
export async function linkProgramToCertification(
  certificationId: string,
  applicationId: string,
  agencyId: string,
  linkType: 'created_from' | 'renewal_of'
): Promise<{ error: string | null }> {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated' }
  const roleErr = assertCanManageCert(session.profile?.role)
  if (roleErr) return { error: roleErr }

  const { error } = await q.insertCertificationApplication({
    certification_id: certificationId,
    application_id: applicationId,
    link_type: linkType,
    linked_by: session.user.id,
  })
  if (error) return { error: error.message }

  revalidateCertificationPages(agencyId)
  return { error: null }
}

export async function getProgramCertificationLinksAction(applicationId: string, agencyId: string) {
  const { error: authError, session } = await requirePlatformStaffOrAgencyRole(agencyId)
  if (authError || !session) return { data: null, error: authError ?? 'Forbidden' }
  try {
    const [application] = await sql<{ assigned_expert_id: string | null }[]>`
      SELECT assigned_expert_id
      FROM public.applications
      WHERE id = ${applicationId}::uuid AND agency_id = ${agencyId}::uuid
      LIMIT 1
    `
    if (!application) return { data: null, error: 'Not found' }
    if (session.profile.role === 'expert' && application.assigned_expert_id !== session.user.id) {
      return { data: null, error: 'Forbidden' }
    }

    const linked = await sql`
      SELECT link.id, link.link_type, link.linked_at,
        json_build_object(
          'id', license.id,
          'license_name', license.license_name,
          'license_number', license.license_number,
          'status', license.status,
          'expiry_date', license.expiry_date,
          'agency_id', license.agency_id
        ) AS licenses
      FROM public.certification_applications link
      JOIN public.licenses license ON license.id = link.certification_id
      WHERE link.application_id = ${applicationId}::uuid
        AND license.agency_id = ${agencyId}::uuid
      ORDER BY link.linked_at DESC, link.id
    `
    const linkedIds = linked.map(row => String((row as { licenses: { id: string } }).licenses.id))
    const availableResult = await q.getAgencyCertificationsForLinking(agencyId, linkedIds)
    if (availableResult.error) return { data: null, error: availableResult.error.message }

    await sql`
      INSERT INTO public.audit_log (agency_id, table_name, record_id, action, performed_by_user_id, details)
      VALUES (${agencyId}::uuid, 'certification_applications', ${applicationId}::uuid, 'READ', ${session.user.id}::uuid,
        ${JSON.stringify({ operation: 'read_program_certification_links' })}::jsonb)
    `
    return { data: { linked, available: availableResult.data ?? [] }, error: null }
  } catch {
    return { data: null, error: 'Unable to load linked certifications.' }
  }
}

/** Remove a program link from a certification. */
export async function unlinkProgramFromCertification(
  certificationId: string,
  applicationId: string,
  agencyId: string
): Promise<{ error: string | null }> {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated' }
  const roleErr = assertCanManageCert(session.profile?.role)
  if (roleErr) return { error: roleErr }

  const { error } = await q.deleteCertificationApplication(certificationId, applicationId)
  if (error) return { error: error.message }

  revalidateCertificationPages(agencyId)
  return { error: null }
}

/** Update editable certification fields. Allowed for admin, expert, and agency members. */
export async function updateCertificationDetails(
  certificationId: string,
  agencyId: string,
  input: CertificationDetailsInput
): Promise<{ success: boolean; error?: string; fieldErrors?: Record<string, string[]> }> {
  const { error: authError, session } = await requirePlatformStaffOrAgencyRole(agencyId)
  if (authError || !session) return { success: false, error: authError ?? 'Forbidden' }

  const parsed = certificationDetailsSchema.safeParse(input)
  if (!parsed.success) {
    return { success: false, error: 'Check the highlighted fields.', fieldErrors: zodErrorToFieldErrors(parsed.error) }
  }

  const role = session.profile?.role ?? ''

  try {
    await withUserContext(session.user.id, role, agencyId, async () => {
      const [current] = await sql<{ category_id: string | null }[]>`
        SELECT category_id FROM public.licenses
        WHERE id = ${certificationId}::uuid AND agency_id = ${agencyId}::uuid FOR UPDATE
      `
      if (!current) throw new Error('CERTIFICATION_NOT_FOUND')
      if (parsed.data.category_id && parsed.data.category_id !== current.category_id && !await isActiveCertificationCategory(parsed.data.category_id)) {
        throw new Error('INVALID_CATEGORY')
      }

      const [updated] = await sql<{ id: string }[]>`
        UPDATE public.licenses
        SET license_name = ${parsed.data.license_name},
            license_number = ${parsed.data.license_number || null},
            state = ${parsed.data.state || null},
            status = ${parsed.data.status},
            category_id = ${parsed.data.category_id || null}::uuid,
            issuing_body = ${parsed.data.issuing_body || null},
            activated_date = ${parsed.data.activated_date || null}::date,
            expiry_date = ${parsed.data.expiry_date}::date,
            renewal_due_date = ${parsed.data.renewal_due_date || null}::date,
            updated_at = NOW()
        WHERE id = ${certificationId}::uuid
          AND agency_id = ${agencyId}::uuid
        RETURNING id
      `
      if (!updated) throw new Error('CERTIFICATION_NOT_FOUND')

      await sql`
        INSERT INTO public.audit_log
          (agency_id, table_name, record_id, action, performed_by_user_id, details)
        VALUES
          (${agencyId}::uuid, 'licenses', ${certificationId}::uuid, 'UPDATE', ${session.user.id}::uuid,
           ${JSON.stringify({ operation: 'update_certification_details' })}::jsonb)
      `
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'INVALID_CATEGORY') {
      return { success: false, error: 'Check the highlighted fields.', fieldErrors: { category_id: ['Select a valid category'] } }
    }
    if (error instanceof Error && error.message === 'CERTIFICATION_NOT_FOUND') {
      return { success: false, error: 'Certification not found.' }
    }
    return { success: false, error: 'Unable to save the certification.' }
  }

  revalidateCertificationPages(agencyId)
  revalidatePath('/pages/agency/certifications')
  return { success: true }
}

/** Delete a license document record and its storage file. */
export async function deleteLicenseDocument(
  documentId: string,
  agencyId: string
): Promise<{ error: string | null }> {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated' }
  const roleErr = assertCanManageCert(session.profile?.role)
  if (roleErr) return { error: roleErr }

  try {
    const removed = await removeLicenseDocumentMetadata(documentId, agencyId)
    revalidateCertificationPages(agencyId)
    revalidatePath('/pages/agency/certifications')
    try {
      await cleanupDetachedLicenseDocument(agencyId, removed)
    } catch (error) {
      reportDatabaseDiagnostic('license-document-delete', 'failed', error)
      return {
        error:
          'Document access was removed, but file cleanup could not be confirmed. Refresh before retrying.',
      }
    }
    return { error: null }
  } catch (error) {
    reportDatabaseDiagnostic('license-document-delete', 'failed', error)
    return {
      error: 'Unable to confirm document removal. Refresh before retrying.',
    }
  }
}

/** Fetch programs available to link to a certification (not yet linked, agency-scoped). */
export async function getAvailableProgramsForCert(
  certificationId: string,
  agencyId: string
): Promise<{ error: string | null; data: { id: string; application_name: string; status: string; started_date: string | null }[] }> {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated', data: [] }
  const roleErr = assertCanManageCert(session.profile?.role)
  if (roleErr) return { error: roleErr, data: [] }

  const linked = await sql<{ application_id: string }[]>`
    SELECT application_id FROM certification_applications WHERE certification_id = ${certificationId}
  `
  const excludeIds = linked.map(r => r.application_id)
  const { data, error } = await q.getAgencyApplicationsForLinking(agencyId, excludeIds)
  if (error) return { error: error.message, data: [] }
  return { error: null, data: (data ?? []) as { id: string; application_name: string; status: string; started_date: string | null }[] }
}

type PriorVersion = {
  id: string
  license_name: string
  license_number: string | null
  status: string
  activated_date: string | null
  expiry_date: string | null
  previous_version_id: string | null
}

/** Traverse the previous_version_id chain to return all prior versions of a certification. */
export async function getCertificationVersionHistory(
  certificationId: string,
  agencyId: string
): Promise<{ error: string | null; data: PriorVersion[] }> {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated', data: [] }
  const roleErr = assertCanManageCert(session.profile?.role)
  if (roleErr) return { error: roleErr, data: [] }

  const [current] = await sql<{ previous_version_id: string | null }[]>`
    SELECT previous_version_id FROM licenses WHERE id = ${certificationId} LIMIT 1
  `

  if (!current?.previous_version_id) return { error: null, data: [] }

  const history: PriorVersion[] = []
  let nextId: string | null = current.previous_version_id
  let iterations = 0

  while (nextId && iterations < 20) {
    const versionRows: PriorVersion[] = await sql<PriorVersion[]>`
      SELECT id, license_name, license_number, status, activated_date, expiry_date, previous_version_id
      FROM licenses
      WHERE id = ${nextId} AND agency_id = ${agencyId}
      LIMIT 1
    `
    const version: PriorVersion | undefined = versionRows[0]
    if (!version) break
    history.push(version)
    nextId = version.previous_version_id
    iterations++
  }

  return { error: null, data: history }
}

/** Update certification dates/status after a renewal cycle. */
export async function updateCertificationAfterRenewal(
  certificationId: string,
  agencyId: string,
  data: { expiry_date: string; renewal_due_date?: string; license_number?: string; status?: string }
): Promise<{ error: string | null }> {
  const session = await getSession()
  if (!session) return { error: 'Not authenticated' }
  const role = session.profile?.role
  if (role !== 'admin' && role !== 'expert') return { error: 'Forbidden' }

  const { error } = await q.updateLicenseById(certificationId, {
    ...data,
    updated_at: new Date().toISOString(),
  })
  if (error) return { error: error.message }

  revalidateCertificationPages(agencyId)
  return { error: null }
}
