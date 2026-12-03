import 'server-only'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import sql, { withUserContext } from '@/db'
import { synchronizeAccountContacts } from '@/lib/repositories/person-account-identity'
import { getSession } from '@/lib/auth'
import { hashPassword, verifyPassword } from '@/lib/auth/password'
import { currentPasswordChangeSchema } from '@/lib/schemas/user'
import {
  emailChangeRequestSchema,
  emailChangeConfirmationSchema,
} from '@/lib/schemas/email-change'
import { zodErrorToFieldErrors } from '@/lib/validation'

type Profile = {
  id: string
  email: string
  role: string
  agency_id: string | null
  is_active: boolean
  password_hash: string | null
}
type Pending = {
  id: string
  user_id: string
  requested_by: string
  expected_email: string
  requested_email: string
  expected_role: string
  expected_agency_id: string | null
  target_security_hash: string
  actor_security_hash: string
}
type Failure = {
  success: false
  error: string
  fieldErrors?: Record<string, string[]>
}
const failure = (error: string, field?: string): Failure => ({
  success: false,
  error,
  ...(field ? { fieldErrors: { [field]: [error] } } : {}),
})
const digest = (token: string) =>
  createHash('sha256').update(token).digest('hex')
const fingerprint = (value: string) => {
  const key = process.env.AUTH_SECRET
  if (!key) throw new Error('Authentication configuration unavailable')
  return createHmac('sha256', key).update(value).digest('hex')
}
const securityHash = (p: Profile) =>
  fingerprint(
    JSON.stringify([
      'email-change',
      p.id,
      p.email,
      p.password_hash,
      p.role,
      p.agency_id,
      p.is_active,
    ])
  )
const agencyRole = (role: string) =>
  ['company_owner', 'care_coordinator', 'staff_member'].includes(role)
async function activeActor(profile: Profile | undefined) {
  if (!profile?.is_active) return false
  if (!agencyRole(profile.role))
    return ['admin', 'expert'].includes(profile.role)
  const [member] =
    await sql`SELECT 1 FROM public.user_agency_roles WHERE user_id=${profile.id}::uuid
    AND agency_id=${profile.agency_id}::uuid AND role=${profile.role} AND status='active' LIMIT 1`
  return !!member
}
async function context(actor: Profile) {
  await sql`SELECT set_config('app.current_user_id',${actor.id},true),
    set_config('app.current_user_role',${actor.role},true),set_config('app.current_agency_id',${actor.agency_id ?? ''},true)`
}

async function mayChangeEmail(actor: Profile, target: Profile) {
  if (actor.id === target.id || actor.role === 'admin') return true
  if (
    actor.role !== 'company_owner' ||
    !actor.agency_id ||
    actor.agency_id !== target.agency_id ||
    !agencyRole(target.role)
  )
    return false
  const [membership] =
    await sql`SELECT 1 FROM public.user_agency_roles WHERE user_id=${target.id}::uuid
    AND agency_id=${actor.agency_id}::uuid AND role=${target.role} LIMIT 1`
  return !!membership
}
async function audit(userId: string, actorId: string, operation: string) {
  await sql`INSERT INTO public.audit_log(table_name,record_id,action,performed_by_user_id,details)
    VALUES('user_profiles',${userId}::uuid,'UPDATE',${actorId}::uuid,${JSON.stringify({ operation, changed_fields: operation === 'email_change_completed' ? ['email'] : [] })}::jsonb)`
}
async function limited(scope: string, subject: string, limit: number) {
  const hash = fingerprint(scope + ':' + subject)
  // Serialize checks for the same HMAC bucket across app instances.
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${hash},0))`
  const [count] = await sql<
    { attempts: number }[]
  >`SELECT count(*)::int AS attempts FROM public.auth_rate_limit_events
    WHERE scope=${scope} AND subject_hash=${hash} AND created_at>now()-interval '1 hour'`
  if ((count?.attempts ?? 0) >= limit) return true
  await sql`INSERT INTO public.auth_rate_limit_events(scope,subject_hash,succeeded) VALUES(${scope},${hash},false)`
  return false
}

async function reauthenticate(actor: Profile, password: string) {
  if (await limited('credential_change_actor', actor.id, 5))
    return failure('Too many identity-change attempts. Try again in one hour.')
  if (
    !actor.password_hash ||
    !(await verifyPassword(password, actor.password_hash)).valid
  )
    return failure('Your current password is incorrect.', 'currentPassword')
  return null
}

/** Close the legacy password shortcut that would bypass email-change reauthentication. */
export async function changePasswordWithCurrent(
  currentPassword: unknown,
  newPassword: unknown
) {
  const parsed = currentPasswordChangeSchema.safeParse({
    currentPassword,
    newPassword,
  })
  if (!parsed.success)
    return failure(
      'Enter your current password and a new password between 8 and 256 characters.'
    )
  const session = await getSession()
  if (!session) return failure('You must be signed in.')
  return withUserContext(session.user.id, '', null, async () => {
    const [actor] = await sql<
      Profile[]
    >`SELECT id,email,role,agency_id,is_active,password_hash FROM public.user_profiles WHERE id=${session.user.id}::uuid FOR UPDATE`
    if (!actor || !(await activeActor(actor)))
      return failure('You must be signed in with an active account.')
    await context(actor)
    const denied = await reauthenticate(actor, parsed.data.currentPassword)
    if (denied) return denied
    const password = await hashPassword(parsed.data.newPassword)
    const changed =
      await sql`UPDATE public.user_profiles SET password_hash=${password},invite_token=NULL,invite_token_expires_at=NULL,updated_at=now() WHERE id=${actor.id}::uuid RETURNING id`
    if (changed.length !== 1) throw new Error('Password update not recorded')
    await sql`UPDATE public.password_reset_tokens SET used_at=now() WHERE user_id=${actor.id}::uuid AND used_at IS NULL`
    await sql`UPDATE public.auth_sessions SET revoked_at=now(),revoke_reason='password_changed' WHERE user_id=${actor.id}::uuid AND revoked_at IS NULL`
    await audit(actor.id, actor.id, 'password_changed')
    return { success: true as const }
  })
}

/** Authenticated self/admin request. Only the server orchestration sees the raw token. */
export async function createEmailChangeRequest(
  input: unknown
): Promise<
  Failure | { success: true; id: string; token: string; email: string }
> {
  const parsed = emailChangeRequestSchema.safeParse(input)
  if (!parsed.success)
    return {
      success: false,
      error: 'Check the email-change fields.',
      fieldErrors: zodErrorToFieldErrors(parsed.error),
    }
  const session = await getSession()
  if (!session) return failure('You must be signed in.')
  return withUserContext(session.user.id, '', null, async () => {
    const [initial] = await sql<
      Profile[]
    >`SELECT id,email,role,agency_id,is_active,password_hash FROM public.user_profiles WHERE id=${session.user.id}::uuid`
    if (
      !(await activeActor(initial)) ||
      !initial ||
      (initial.id !== parsed.data.userId &&
        !['admin', 'company_owner'].includes(initial.role))
    )
      return failure('You cannot change this account email.')
    const profiles = await sql<
      Profile[]
    >`SELECT id,email,role,agency_id,is_active,password_hash FROM public.user_profiles
      WHERE id=ANY(${[session.user.id, parsed.data.userId].sort()}::uuid[])
      AND (id=${session.user.id}::uuid OR ${initial.role === 'admin'} OR (agency_id=${initial.agency_id}::uuid AND role IN ('company_owner','care_coordinator','staff_member')))
      ORDER BY id FOR UPDATE`
    const actor = profiles.find((p) => p.id === session.user.id),
      target = profiles.find((p) => p.id === parsed.data.userId)
    if (
      !actor ||
      !target ||
      !(await activeActor(actor)) ||
      !(await mayChangeEmail(actor, target))
    )
      return failure('You cannot change this account email.')
    await context(actor)
    const denied = await reauthenticate(actor, parsed.data.currentPassword)
    if (denied) return denied
    if (parsed.data.email === target.email.toLowerCase().trim())
      return failure('Enter a different email address.', 'email')
    const [duplicate] =
      await sql`SELECT id FROM public.user_profiles WHERE lower(email)=${parsed.data.email} AND id<>${target.id}::uuid LIMIT 1`
    if (duplicate) return failure('This email address is unavailable.', 'email')
    if (await limited('email_change_target', parsed.data.email, 3))
      return failure(
        'Too many confirmation requests for this address. Try again in one hour.'
      )
    const token = randomBytes(32).toString('base64url')
    await sql`UPDATE public.user_email_change_requests SET cancelled_at=now()
      WHERE user_id=${target.id}::uuid AND used_at IS NULL AND cancelled_at IS NULL`
    const [created] = await sql<
      { id: string }[]
    >`INSERT INTO public.user_email_change_requests
      (user_id,requested_by,expected_email,requested_email,expected_role,expected_agency_id,target_security_hash,actor_security_hash,token_hash,expires_at)
      VALUES(${target.id}::uuid,${actor.id}::uuid,${target.email},${parsed.data.email},${target.role},${target.agency_id}::uuid,
        ${securityHash(target)},${securityHash(actor)},${digest(token)},now()+interval '30 minutes') RETURNING id`
    if (!created) throw new Error('Email change request not recorded')
    await audit(target.id, actor.id, 'email_change_requested')
    return {
      success: true as const,
      id: created.id,
      token,
      email: parsed.data.email,
    }
  })
}

/** Delivery never changes an account. Failed/ambiguous delivery leaves the login intact. */
export async function recordEmailChangeDelivery(id: string, sent: boolean) {
  await sql`UPDATE public.user_email_change_requests SET delivered_at=CASE WHEN ${sent} THEN now() ELSE NULL END,
    cancelled_at=CASE WHEN ${sent} THEN cancelled_at ELSE now() END
    WHERE id=${id}::uuid AND used_at IS NULL AND cancelled_at IS NULL`
}

/** Purpose-bound, one-use bearer verification. No session or client identity is trusted. */
export async function consumeEmailChangeRequest(
  input: unknown,
  ipAddress: string | null
): Promise<Failure | { success: true; oldEmail: string }> {
  const parsed = emailChangeConfirmationSchema.safeParse(input)
  if (!parsed.success)
    return failure('This confirmation link is invalid or expired.')
  return withUserContext('', '', null, async () => {
    if (await limited('email_change_confirm', ipAddress ?? 'unknown', 20))
      return failure('Too many confirmation attempts. Try again later.')
    const [pending] = await sql<
      Pending[]
    >`SELECT id,user_id,requested_by,expected_email,requested_email,expected_role,expected_agency_id,target_security_hash,actor_security_hash
      FROM public.user_email_change_requests WHERE token_hash=${digest(parsed.data.token)} AND used_at IS NULL
      AND cancelled_at IS NULL AND delivered_at IS NOT NULL AND expires_at>clock_timestamp()`
    if (!pending)
      return failure('This confirmation link is invalid or expired.')
    const profiles = await sql<
      Profile[]
    >`SELECT id,email,role,agency_id,is_active,password_hash FROM public.user_profiles
      WHERE id=ANY(${[pending.user_id, pending.requested_by].sort()}::uuid[]) ORDER BY id FOR UPDATE`
    const actor = profiles.find((p) => p.id === pending.requested_by),
      target = profiles.find((p) => p.id === pending.user_id)
    if (
      !actor ||
      !target ||
      !(await activeActor(actor)) ||
      !(await mayChangeEmail(actor, target)) ||
      target.email !== pending.expected_email ||
      target.role !== pending.expected_role ||
      target.agency_id !== pending.expected_agency_id ||
      securityHash(target) !== pending.target_security_hash ||
      securityHash(actor) !== pending.actor_security_hash
    ) {
      return failure(
        'The account changed since this request. Request a new confirmation link.'
      )
    }
    await context(actor)
    const [locked] =
      await sql`SELECT id FROM public.user_email_change_requests WHERE id=${pending.id}::uuid
      AND used_at IS NULL AND cancelled_at IS NULL AND delivered_at IS NOT NULL AND expires_at>clock_timestamp() FOR UPDATE`
    if (!locked) return failure('This confirmation link is invalid or expired.')
    const [duplicate] =
      await sql`SELECT id FROM public.user_profiles WHERE lower(email)=${pending.requested_email} AND id<>${target.id}::uuid LIMIT 1`
    if (duplicate)
      return failure(
        'This email address is unavailable. Request a different address.'
      )
    const consumed =
      await sql`UPDATE public.user_email_change_requests SET used_at=clock_timestamp() WHERE id=${pending.id}::uuid
      AND used_at IS NULL AND cancelled_at IS NULL AND expires_at>clock_timestamp() RETURNING id`
    if (consumed.length !== 1)
      return failure('This confirmation link is invalid or expired.')
    const changed =
      await sql`UPDATE public.user_profiles SET email=${pending.requested_email},invite_token=NULL,invite_token_expires_at=NULL,updated_at=now()
      WHERE id=${target.id}::uuid AND email=${pending.expected_email} RETURNING id`
    if (changed.length !== 1) throw new Error('Email update not recorded')
    await synchronizeAccountContacts(target.id, ['email'], target.role)
    await sql`UPDATE public.password_reset_tokens SET used_at=now() WHERE user_id=${target.id}::uuid AND used_at IS NULL`
    await sql`DELETE FROM public.auth_rate_limit_events WHERE scope='login_account'
      AND subject_hash=${fingerprint('login_account:' + pending.requested_email)} AND succeeded=false`
    await sql`UPDATE public.auth_sessions SET revoked_at=now(),revoke_reason='email_changed' WHERE user_id=${target.id}::uuid AND revoked_at IS NULL`
    await sql`UPDATE public.user_email_change_requests SET cancelled_at=now() WHERE user_id=${target.id}::uuid AND id<>${pending.id}::uuid AND used_at IS NULL AND cancelled_at IS NULL`
    await audit(target.id, actor.id, 'email_change_completed')
    return { success: true as const, oldEmail: pending.expected_email }
  })
}
