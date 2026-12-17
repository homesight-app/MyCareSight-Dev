import sql from '@/db'

export interface OnboardingToken {
  id: string
  agency_id: string
  token: string
  expires_at: string
  use_count: number
  created_by: string
  note: string | null
  created_at: string
}

export interface AgencyKeyStaff {
  id: string
  agency_id: string
  officer_role: string
  officer_roles: string[]
  full_legal_name: string | null
  telephone: string | null
  email: string | null
  date_of_birth: string | null
  ssn_last4: string | null
  home_address_street: string | null
  home_address_city: string | null
  home_address_state: string | null
  home_address_zip: string | null
  date_of_hire: string | null
  is_licensed: boolean | null
  license_type: string | null
  ownership_percentage: string | null
  professional_license_number: string | null
  employment_type: string | null
  user_profile_id: string | null
  status: string
  created_at: string
  updated_at: string
}

export async function getActiveOnboardingToken(agencyId: string) {
  try {
    const now = new Date().toISOString()
    const rows = await sql`
      SELECT * FROM agency_onboarding_tokens
      WHERE agency_id = ${agencyId}
        AND expires_at > ${now}
      ORDER BY created_at DESC
      LIMIT 1
    `
    return { data: (rows[0] ?? null) as OnboardingToken | null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function getOnboardingTokenByValue(tokenValue: string) {
  try {
    const rows = await sql`
      SELECT * FROM agency_onboarding_tokens
      WHERE token = ${tokenValue}
      LIMIT 1
    `
    return { data: (rows[0] ?? null) as OnboardingToken | null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function insertOnboardingToken(
  payload: { agency_id: string; created_by: string; expires_at: string; note?: string | null }
) {
  try {
    const rows = await sql`
      INSERT INTO agency_onboarding_tokens ${sql(payload)}
      RETURNING *
    `
    if (!rows[0]) throw new Error('Insert returned no rows')
    return { data: rows[0] as OnboardingToken, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function expireTokensForAgency(agencyId: string) {
  try {
    const now = new Date().toISOString()
    await sql`
      UPDATE agency_onboarding_tokens
      SET expires_at = ${now}
      WHERE agency_id = ${agencyId}
        AND expires_at > ${now}
    `
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function incrementTokenUseCount(tokenId: string, currentCount: number) {
  try {
    await sql`
      UPDATE agency_onboarding_tokens
      SET use_count = ${currentCount + 1}
      WHERE id = ${tokenId}
    `
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function getKeyStaffByAgencyId(agencyId: string) {
  try {
    const rows = await sql`
      SELECT id, agency_id, officer_role, officer_roles, full_legal_name,
        telephone, email, date_of_birth, ssn_last4,
        home_address_street, home_address_city, home_address_state,
        home_address_zip, date_of_hire, is_licensed, license_type,
        user_profile_id, status, created_at, updated_at,
        ownership_percentage, professional_license_number, employment_type
      FROM agency_key_staff
      WHERE agency_id = ${agencyId}
        AND status = 'active'
      ORDER BY created_at ASC
    `
    return { data: rows as unknown as AgencyKeyStaff[], error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function insertKeyStaffMember(
  agencyId: string,
  officerRole: string,
  payload: Record<string, unknown>
) {
  try {
    const data = { agency_id: agencyId, officer_role: officerRole, officer_roles: [officerRole], ...payload }
    const keys = Object.keys(data) as unknown as any[]
    const rows = await sql`INSERT INTO agency_key_staff ${sql(data, ...keys)} RETURNING *`
    if (!rows[0]) throw new Error('Insert returned no rows')
    return { data: rows[0] as AgencyKeyStaff, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function findKeyStaffForRole(agencyId: string, officerRole: string, email: unknown) {
  const normalizedEmail = typeof email === 'string' ? (email.trim().toLowerCase() || null) : null
  const rows = await sql`
    SELECT id, officer_role, officer_roles FROM agency_key_staff
    WHERE agency_id = ${agencyId}
      AND ((${normalizedEmail}::text IS NOT NULL AND lower(btrim(email))=${normalizedEmail})
        OR (${officerRole}<>'member_owner' AND (officer_role=${officerRole} OR ${officerRole}=ANY(officer_roles))))
      AND status = 'active'
    ORDER BY (lower(btrim(email))=${normalizedEmail}) DESC NULLS LAST,created_at,id
    LIMIT 1
  `
  return rows[0] as Pick<AgencyKeyStaff, 'id' | 'officer_role' | 'officer_roles'> | undefined
}

export async function upsertKeyStaffMember(
  agencyId: string,
  officerRole: string,
  payload: Record<string, unknown>,
  insertId?: string,
  intent?: 'assign-role' | 'edit-person',
) {
  try {
    const existing = await findKeyStaffForRole(agencyId, officerRole, payload.email)

    if (intent === 'edit-person' && existing?.id !== insertId) {
      throw new Error('Person changed. Refresh before saving.')
    }

    if (existing?.id) {
      if(payload.ssn_encrypted && insertId!==existing.id) throw new Error('Person changed. Refresh before saving private details.')
      const existingRoles = [existing.officer_role, ...(existing.officer_roles ?? [])]
      const personDetailsPreserved = intent === 'assign-role' || !existingRoles.includes(officerRole)
      // Attaching a responsibility is not an edit of the existing person. New-role
      // forms contain blank/default personal fields, including unlicensed=false.
      // Build the role union from the live row so concurrent additions are retained.
      if (personDetailsPreserved) {
        const rows = await sql`
          UPDATE agency_key_staff
          SET officer_roles = ARRAY(
            SELECT DISTINCT role FROM unnest(
              coalesce(officer_roles, ARRAY[]::text[]) || ARRAY[officer_role, ${officerRole}::text]
            ) AS roles(role) WHERE role IS NOT NULL AND role <> '' ORDER BY role
          ), updated_at = now()
          WHERE id = ${existing.id} AND agency_id = ${agencyId} AND status = 'active'
          RETURNING *
        `
        if (!rows[0]) throw new Error('Person changed. Refresh before saving.')
        return { data: rows[0] as AgencyKeyStaff, error: null, personDetailsPreserved: true }
      }
      const updateData = { ...payload, updated_at: new Date().toISOString() }
      const updateKeys = Object.keys(updateData) as unknown as any[]
      const rows = await sql`
        UPDATE agency_key_staff
        SET ${sql(updateData, ...updateKeys)}, officer_roles = ARRAY(
          SELECT DISTINCT role FROM unnest(
            coalesce(officer_roles, ARRAY[]::text[]) || ARRAY[officer_role, ${officerRole}::text]
          ) AS roles(role) WHERE role IS NOT NULL AND role <> '' ORDER BY role
        )
        WHERE id = ${existing.id} AND agency_id=${agencyId} AND status = 'active'
        RETURNING *
      `
      if (!rows[0]) throw new Error('Update returned no rows')
      return { data: rows[0] as AgencyKeyStaff, error: null, personDetailsPreserved: false }
    }

    const insertData = { ...(insertId ? { id: insertId } : {}), agency_id: agencyId, officer_role: officerRole, officer_roles: [officerRole], ...payload }
    const insertKeys = Object.keys(insertData) as unknown as any[]
    const rows = await sql`INSERT INTO agency_key_staff ${sql(insertData, ...insertKeys)} RETURNING *`
    if (!rows[0]) throw new Error('Insert returned no rows')
    return { data: rows[0] as AgencyKeyStaff, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function updateKeyStaffById(id: string, payload: Record<string, unknown>, agencyId: string) {
  try {
    const data = { ...payload, updated_at: new Date().toISOString() }
    const keys = Object.keys(data) as unknown as any[]
    const rows = await sql`UPDATE agency_key_staff SET ${sql(data, ...keys)} WHERE id = ${id} AND agency_id=${agencyId}::uuid RETURNING *`
    if (!rows[0]) throw new Error('Not found')
    return { data: rows[0] as AgencyKeyStaff, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}

export async function deactivateKeyStaffById(id: string, agencyId: string) {
  try {
    const rows = await sql`
      UPDATE agency_key_staff
      SET status = 'inactive', updated_at = ${new Date().toISOString()}
      WHERE id = ${id} AND agency_id=${agencyId}::uuid RETURNING id
    `
    if(rows.length!==1) throw new Error('Agency person not found')
    return { data: null, error: null }
  } catch (err) {
    return { data: null, error: { message: err instanceof Error ? err.message : String(err), code: '', details: '', hint: '', name: 'Error' } }
  }
}
