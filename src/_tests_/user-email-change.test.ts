/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { saveAgencyPerson } from '@/lib/repositories/agency-person-editor'
import {provisionAgencyPersonLogin,ContactProvisioningRequiresAdministratorError} from '@/lib/repositories/agency-person-provisioning'
import {upsertKeyStaffMember} from '@/lib/supabase/query/agency-onboarding'
import {readAgencyPeopleDirectory} from '@/lib/repositories/agency-people-directory'
import { getPeopleForAgency } from '@/app/actions/agency-people'
import { getStaffMembersByAgencyIdPaginated } from '@/lib/supabase/query/users'
import {updateAgencyAdminStatus,getAgencyUserDirectory,promoteKeyStaffToUser} from '@/app/actions/agency-users'
import {removeKeyStaff,updateKeyStaffById,addKeyStaffWithRoles,updateMemberOwner,saveKeyStaffAdmin} from '@/app/actions/agency-onboarding'
import {
  readPersonnelDetails,
  savePersonnelDetails,
} from '@/lib/repositories/personnel-details'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { getSession } from '@/lib/auth'
import { verifyPassword } from '@/lib/auth/password'
import { decryptSSN,encryptSSNWithMetadata } from '@/lib/ssn-crypto'
import {createSensitiveFieldCipher,SensitiveDataKeyError} from '@/lib/security/sensitive-field-cipher'
import {sendAccountSetupEmail} from '@/lib/email'
import {
  createEmailChangeRequest,
  recordEmailChangeDelivery,
  consumeEmailChangeRequest,
  changePasswordWithCurrent,
} from '@/lib/repositories/user-email-change'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/cache',()=>({revalidatePath:jest.fn()}))
jest.mock('@/lib/email',()=>({sendAccountSetupEmail:jest.fn()}))
jest.mock('@/lib/auth/url',()=>({getAuthOrigin:()=> 'https://app.example.invalid'}))
jest.mock('@/lib/feature-access',()=>({getAgencyAllowedCapabilities:jest.fn(async()=>['caregiver_management'])}))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/ssn-crypto', () => ({
  decryptSSN: jest.fn(async () => '000000000'),
  encryptSSNWithMetadata: jest.fn(async () => ({
    ciphertext: 'synthetic-ciphertext',
    keyId: 'synthetic-key',
  })),
  ssnToLast4: (value: string) => value.slice(-4),
}))
jest.mock('@/lib/auth/password', () => ({
  verifyPassword: jest.fn(),
  hashPassword: jest.fn(async () => 'new-synthetic-hash'),
}))
let db: PGlite,
  failAudit = false
let failPrivateAudit = false,
  transactionStarts = 0
jest.mock('postgres', () => {
  type Executor = Pick<PGlite, 'query'>
  const makeTag =
    (executor: () => Executor) =>
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      if(!Array.isArray(strings)) {
        const entries=Object.entries(strings as unknown as Record<string,unknown>)
        return {strings:[...entries.map(([key],i)=>(i?', ':'')+'"'+key.replace(/"/g,'""')+'"='),''],values:entries.map(([,value])=>value)}
      }
      const fragment = {
        strings,
        values,
        then(
          resolve: (rows: unknown[]) => unknown,
          reject: (error: unknown) => unknown
        ) {
          const params: unknown[] = []
          const compile = (part: {
            strings: readonly string[]
            values: unknown[]
          }): string =>
            part.strings.reduce((text, chunk, index) => {
              if (index === part.values.length) return text + chunk
              const value = part.values[index]
              if (
                value &&
                typeof value === 'object' &&
                'strings' in value &&
                'values' in value
              ) {
                return text + chunk + compile(value as typeof part)
              }
              params.push(value)
              return text + chunk + '$' + params.length
            }, '')
          const query = compile(fragment)
          if (failPrivateAudit && query.includes('UPDATE_PRIVATE_PERSONNEL'))
            return Promise.reject(
              new Error('synthetic private audit outage')
            ).then(resolve, reject)
          if (failAudit && /INSERT INTO (?:public\.)?audit_log/.test(query)) {
            return Promise.reject(new Error('synthetic audit outage')).then(
              resolve,
              reject
            )
          }
          return executor()
            .query(query, params)
            .then((result) => result.rows)
            .then(resolve, reject)
        },
      }
      return fragment
    }
  const pool = Object.assign(
    makeTag(() => db),
    {
      json: (value: unknown) => JSON.stringify(value),
      begin: async (
        fn: (tx: ReturnType<typeof makeTag>) => Promise<unknown>
      ) => {
        transactionStarts++
        return db.transaction(async (tx) => {
          await tx.exec('SET LOCAL ROLE mycaresight_app')
          return fn(Object.assign(makeTag(() => tx),{json:(value:unknown)=>JSON.stringify(value)}))
        })
      },
    }
  )
  return { __esModule: true, default: () => pool }
})

const id = (n: number) =>
  'a6000000-0000-4000-8000-' + String(n).padStart(12, '0')
const ADMIN = id(1),
  OWNER = id(2),
  AGENCY = id(3),
  OTHER = id(4)
const priorSecret = process.env.AUTH_SECRET
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
beforeAll(async () => {
  process.env.AUTH_SECRET = 'synthetic-email-change-test-key'
  db = new PGlite()
  await db.exec(`CREATE ROLE mycaresight_schema_owner;CREATE ROLE mycaresight_app LOGIN;CREATE ROLE mycaresight_jobs LOGIN;
 GRANT ALL ON SCHEMA public TO mycaresight_schema_owner;SET ROLE mycaresight_schema_owner;
 GRANT USAGE ON SCHEMA public TO mycaresight_app;
 ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO mycaresight_app;
 CREATE TABLE user_profiles(id uuid PRIMARY KEY,email text NOT NULL,role text,agency_id uuid,is_active boolean DEFAULT true,password_hash text,full_name text,phone text,job_title text DEFAULT 'Legacy profile title',department text,work_location text,start_date date DEFAULT '2020-01-02',invite_token text,invite_token_expires_at timestamptz,updated_at timestamptz DEFAULT now());
 CREATE UNIQUE INDEX user_profiles_email_lower_unique ON user_profiles(lower(email));
 CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
 CREATE TABLE audit_log(id uuid DEFAULT gen_random_uuid(),agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
 CREATE TABLE agency_admins(id uuid PRIMARY KEY,user_id uuid,agency_id uuid,contact_name text,contact_phone text,contact_email text,status text,updated_at timestamptz DEFAULT now());
 CREATE TABLE care_coordinators(id uuid PRIMARY KEY,user_id uuid,agency_id uuid,first_name text,last_name text,phone text,email text,status text,updated_at timestamptz DEFAULT now());
 CREATE TABLE caregiver_members(id uuid PRIMARY KEY,user_id uuid,agency_id uuid,first_name text,last_name text,phone text,address text,state text,zip_code text,email text,status text,role text,job_title text,employee_id text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
 CREATE TABLE agencies(id uuid PRIMARY KEY,agency_admin_ids uuid[] DEFAULT '{}',updated_at timestamptz DEFAULT now());
 CREATE TABLE agency_key_staff(id uuid PRIMARY KEY,user_profile_id uuid,agency_id uuid,full_legal_name text,telephone text,email text,ownership_percentage text,officer_role text NOT NULL DEFAULT '',officer_roles text[] NOT NULL DEFAULT '{}',date_of_birth date,date_of_hire date,ssn_encrypted text,ssn_last4 char(4),ssn_key_id text,home_address_street text,home_address_city text,home_address_state text,home_address_zip text,status text DEFAULT 'active',created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
 ALTER TABLE agency_key_staff ADD COLUMN is_licensed boolean, ADD COLUMN license_type text, ADD COLUMN professional_license_number text, ADD COLUMN employment_type text;
 CREATE TABLE licensing_experts(id uuid PRIMARY KEY,user_id uuid,agency_id uuid,first_name text,last_name text,phone text,email text,status text,updated_at timestamptz DEFAULT now());`)
  await db.exec(
    readFileSync(
      join(process.cwd(), 'scripts/migrations/015-auth-session-foundation.sql'),
      'utf8'
    )
  )
  await db.transaction(async (tx) => {
    await tx.exec(
      readFileSync(
        join(
          process.cwd(),
          'scripts/migrations/054-verified-user-email-change.sql'
        ),
        'utf8'
      )
    )
  })
  await db.exec(`CREATE FUNCTION skill_actor_is_platform_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$ SELECT EXISTS(SELECT 1 FROM user_profiles WHERE id=nullif(current_setting('app.current_user_id',true),'')::uuid AND role='admin' AND is_active) $$;
 CREATE FUNCTION skill_actor_can_manage_agency(agency uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$ SELECT EXISTS(SELECT 1 FROM user_profiles p JOIN user_agency_roles m ON m.user_id=p.id AND m.agency_id=p.agency_id AND m.role=p.role AND m.status='active' WHERE p.id=nullif(current_setting('app.current_user_id',true),'')::uuid AND p.agency_id=agency AND p.role IN ('company_owner','care_coordinator') AND p.is_active) $$;
 CREATE FUNCTION skill_actor_is_agency_owner(agency uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$ SELECT EXISTS(SELECT 1 FROM user_profiles WHERE id=nullif(current_setting('app.current_user_id',true),'')::uuid AND role='company_owner' AND agency_id=agency AND is_active) AND skill_actor_can_manage_agency(agency) $$;
 GRANT EXECUTE ON FUNCTION skill_actor_is_platform_admin(),skill_actor_can_manage_agency(uuid),skill_actor_is_agency_owner(uuid) TO mycaresight_app;`)
  const baseline = readFileSync(
    join(
      process.cwd(),
      'scripts/migrations/026-agency-personnel-private-details.sql'
    ),
    'utf8'
  )
    .replace(/^BEGIN;$/m, '')
    .replace(/^COMMIT;$/m, '')
  await db.transaction(async (tx) => {
    await tx.exec(baseline)
  })
  await db.transaction(async (tx) => {
    await tx.exec(
      readFileSync(
        join(
          process.cwd(),
          'scripts/migrations/055-agency-managed-employment.sql'
        ),
        'utf8'
      )
    )
  })
  await db.exec('ALTER TABLE care_coordinators ALTER COLUMN id SET DEFAULT gen_random_uuid();ALTER TABLE agency_admins ALTER COLUMN id SET DEFAULT gen_random_uuid();ALTER TABLE agency_admins ADD COLUMN company_owner_id uuid;')
  await db.transaction(async tx=>{
    await tx.exec(readFileSync(join(process.cwd(),'scripts/migrations/066-contact-personnel-employment.sql'),'utf8'))
  })
}, 60000)
afterAll(async () => {
  await db.close()
  if (priorSecret === undefined) delete process.env.AUTH_SECRET
  else process.env.AUTH_SECRET = priorSecret
})
beforeEach(async () => {
  failAudit = false
  failPrivateAudit = false
  jest.clearAllMocks()
  jest.mocked(encryptSSNWithMetadata).mockReset().mockResolvedValue({ciphertext:'synthetic-ciphertext',keyId:'synthetic-key'})
  jest.mocked(decryptSSN).mockReset().mockResolvedValue('000000000')
  jest.mocked(sendAccountSetupEmail).mockReset().mockResolvedValue({success:true})
  await db.exec(
    'RESET ROLE;TRUNCATE agency_personnel_private,agencies,user_email_change_requests,auth_sessions,password_reset_tokens,auth_rate_limit_events,user_agency_roles,agency_key_staff,agency_admins,care_coordinators,caregiver_members,licensing_experts,audit_log,user_profiles CASCADE'
  )
  await db.query('INSERT INTO agencies VALUES($1)', [AGENCY])
  await db.query(
    `INSERT INTO user_profiles(id,email,role,agency_id,password_hash,full_name,invite_token) VALUES($1,'admin@example.invalid','admin',NULL,'synthetic-admin-hash','Synthetic Admin','synthetic-invite'),($2,'owner@example.invalid','company_owner',$3,'synthetic-owner-hash','Synthetic Owner','synthetic-invite'),($4,'other@example.invalid','admin',NULL,'synthetic-other-hash','Synthetic Other',NULL)`,
    [ADMIN, OWNER, AGENCY, OTHER]
  )
  await db.query(
    `INSERT INTO user_agency_roles VALUES($1,$2,'company_owner','active')`,
    [OWNER, AGENCY]
  )
  await db.query(
    `INSERT INTO agency_admins(id,user_id,agency_id,contact_email,status) VALUES($1,$2,$3,'owner@example.invalid','active')`,
    [id(10), OWNER, AGENCY]
  )
  await db.query(
    `INSERT INTO agency_key_staff(id,user_profile_id,agency_id,email) VALUES($1,$2,$3,'owner@example.invalid'),($4,NULL,$3,'owner@example.invalid')`,
    [id(14), OWNER, AGENCY, id(15)]
  )
  for (const table of [
    'care_coordinators',
    'caregiver_members',
    'licensing_experts',
  ])
    await db.query(
      `INSERT INTO ${table}(id,user_id,agency_id,email,status) VALUES($1,$2,$3,'owner@example.invalid','inactive')`,
      [
        id(
          11 +
            [
              'care_coordinators',
              'caregiver_members',
              'licensing_experts',
            ].indexOf(table)
        ),
        OWNER,
        AGENCY,
      ]
    )
  await db.query(
    `INSERT INTO auth_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '8 hours')`,
    [OWNER, hash('synthetic-session')]
  )
  await db.query(
    `INSERT INTO password_reset_tokens(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')`,
    [OWNER, hash('synthetic-reset')]
  )
  jest.mocked(getSession).mockResolvedValue({
    user: { id: OWNER },
    profile: { role: 'admin' },
  } as Awaited<ReturnType<typeof getSession>>)
  jest.mocked(verifyPassword).mockImplementation(async (password) => ({
    valid: password === 'synthetic-correct',
    needsRehash: false,
  }))
})
const request = (email = 'company@example.invalid', userId = OWNER) =>
  createEmailChangeRequest({
    userId,
    email,
    currentPassword: 'synthetic-correct',
  })
async function delivered(email = 'company@example.invalid') {
  const result = await request(email)
  if (!result.success) throw Error(result.error)
  await recordEmailChangeDelivery(result.id, true)
  return result
}

test('054 verifier passes and token metadata is private with immutable target/hash fields', async () => {
  await db.exec('SET ROLE mycaresight_schema_owner')
  const check = (
    await db.query<Record<string, boolean>>(
      readFileSync(
        join(
          process.cwd(),
          'scripts/migrations/054-verify-verified-user-email-change.sql'
        ),
        'utf8'
      )
    )
  ).rows[0]
  expect(Object.values(check).every(Boolean)).toBe(true)
  await db.exec('RESET ROLE')
  const result = await delivered()
  await db.exec('SET ROLE mycaresight_app')
  await expect(
    db.query(
      'UPDATE user_email_change_requests SET requested_email=$1 WHERE id=$2',
      ['attacker@example.invalid', result.id]
    )
  ).rejects.toThrow()
  await db.exec('RESET ROLE;SET ROLE mycaresight_jobs')
  await expect(
    db.query('SELECT * FROM user_email_change_requests')
  ).rejects.toThrow()
})
test('request stores only a token hash and leaves login, password, roles, sessions and contacts unchanged', async () => {
  const before = (await db.query('SELECT * FROM user_profiles ORDER BY id'))
    .rows
  const result = await request()
  expect(result.success).toBe(true)
  if (!result.success) return
  const row = (
    await db.query<{ token_hash: string; delivered_at: unknown }>(
      'SELECT token_hash,delivered_at FROM user_email_change_requests'
    )
  ).rows[0]
  expect(row.token_hash).toBe(hash(result.token))
  expect(row.token_hash).not.toBe(result.token)
  expect(row.delivered_at).toBeNull()
  expect(
    (await db.query('SELECT * FROM user_profiles ORDER BY id')).rows
  ).toEqual(before)
  expect(
    JSON.stringify((await db.query('SELECT details FROM audit_log')).rows)
  ).not.toContain(result.token)
})
test.each(['self', 'admin'])(
  '%s confirmation preserves UUID/password/access and syncs all linked contacts atomically',
  async (mode) => {
    if (mode === 'admin')
      jest
        .mocked(getSession)
        .mockResolvedValue({ user: { id: ADMIN } } as Awaited<
          ReturnType<typeof getSession>
        >)
    const before = (
      await db.query(
        'SELECT id,role,agency_id,is_active,password_hash FROM user_profiles WHERE id=$1',
        [OWNER]
      )
    ).rows[0]
    const membership = (await db.query('SELECT * FROM user_agency_roles')).rows
    const result = await delivered()
    expect(verifyPassword).toHaveBeenCalledWith(
      'synthetic-correct',
      mode === 'admin' ? 'synthetic-admin-hash' : 'synthetic-owner-hash'
    )
    expect(
      await consumeEmailChangeRequest({ token: result.token }, '192.0.2.1')
    ).toEqual({ success: true, oldEmail: 'owner@example.invalid' })
    expect(
      (
        await db.query(
          'SELECT id,role,agency_id,is_active,password_hash FROM user_profiles WHERE id=$1',
          [OWNER]
        )
      ).rows[0]
    ).toEqual(before)
    expect((await db.query('SELECT * FROM user_agency_roles')).rows).toEqual(
      membership
    )
    expect(
      (
        await db.query(
          'SELECT email,invite_token,invite_token_expires_at FROM user_profiles WHERE id=$1',
          [OWNER]
        )
      ).rows[0]
    ).toEqual({
      email: 'company@example.invalid',
      invite_token: null,
      invite_token_expires_at: null,
    })
    expect(
      (await db.query('SELECT contact_email,status FROM agency_admins')).rows
    ).toEqual([{ contact_email: 'company@example.invalid', status: 'active' }])
    for (const table of [
      'care_coordinators',
      'caregiver_members',
      'licensing_experts',
    ])
      expect(
        (await db.query(`SELECT email,status FROM ${table}`)).rows
      ).toEqual([{ email: 'company@example.invalid', status: 'inactive' }])
    expect(
      (await db.query('SELECT 1 FROM auth_sessions WHERE revoked_at IS NULL'))
        .rows
    ).toEqual([])
    expect(
      (
        await db.query(
          'SELECT 1 FROM password_reset_tokens WHERE used_at IS NULL'
        )
      ).rows
    ).toEqual([])
    expect(
      (await consumeEmailChangeRequest({ token: result.token }, '192.0.2.1'))
        .success
    ).toBe(false)
    const audit = JSON.stringify(
      (await db.query('SELECT details FROM audit_log')).rows
    )
    expect(audit).not.toContain('company@example.invalid')
    expect(audit).not.toContain(result.token)
    expect(audit).not.toContain('synthetic-correct')
  }
)
test.each(['undelivered', 'cancelled', 'expired', 'reset-purpose'])(
  '%s tokens cannot change a login',
  async (mode) => {
    const result = await request()
    if (!result.success) throw Error(result.error)
    if (mode !== 'undelivered') await recordEmailChangeDelivery(result.id, true)
    if (mode === 'cancelled')
      await db.query(
        'UPDATE user_email_change_requests SET cancelled_at=now() WHERE id=$1',
        [result.id]
      )
    if (mode === 'expired')
      await db.query(
        "UPDATE user_email_change_requests SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE id=$1",
        [result.id]
      )
    expect(
      (
        await consumeEmailChangeRequest(
          { token: mode === 'reset-purpose' ? 'a'.repeat(43) : result.token },
          '192.0.2.1'
        )
      ).success
    ).toBe(false)
    expect(
      (
        await db.query<{ email: string }>(
          'SELECT email FROM user_profiles WHERE id=$1',
          [OWNER]
        )
      ).rows[0].email
    ).toBe('owner@example.invalid')
  }
)
test('non-admins cannot target another account even if their cached session claims admin', async () => {
  expect((await request('company@example.invalid', OTHER)).success).toBe(false)
  expect(
    (await db.query('SELECT 1 FROM user_email_change_requests')).rows
  ).toEqual([])
})
test('a bad current password is rejected, counted durably and limited across requests', async () => {
  for (let n = 0; n < 5; n++)
    expect(
      await createEmailChangeRequest({
        userId: OWNER,
        email: 'company@example.invalid',
        currentPassword: 'synthetic-wrong',
      })
    ).toMatchObject({
      success: false,
      fieldErrors: { currentPassword: expect.any(Array) },
    })
  expect((await request()).success).toBe(false)
  expect(
    (await db.query('SELECT * FROM user_email_change_requests')).rows
  ).toEqual([])
  expect(
    (
      await db.query(
        "SELECT 1 FROM auth_rate_limit_events WHERE scope='credential_change_actor'"
      )
    ).rows
  ).toHaveLength(5)
})
test('same and duplicate case-insensitive addresses fail without issuing usable requests', async () => {
  expect((await request('OWNER@example.invalid')).success).toBe(false)
  expect((await request('OTHER@example.invalid')).success).toBe(false)
  expect(
    (await db.query('SELECT 1 FROM user_email_change_requests')).rows
  ).toEqual([])
})
test.each([
  'target-password',
  'target-role',
  'target-agency',
  'actor-revoked',
  'actor-role',
  'membership',
])('security changes invalidate pending requests: %s', async (mode) => {
  jest
    .mocked(getSession)
    .mockResolvedValue({ user: { id: ADMIN } } as Awaited<
      ReturnType<typeof getSession>
    >)
  if (mode === 'membership')
    jest
      .mocked(getSession)
      .mockResolvedValue({ user: { id: OWNER } } as Awaited<
        ReturnType<typeof getSession>
      >)
  const result = await delivered()
  if (mode === 'target-password')
    await db.query(
      "UPDATE user_profiles SET password_hash='different-synthetic-hash' WHERE id=$1",
      [OWNER]
    )
  if (mode === 'target-role')
    await db.query("UPDATE user_profiles SET role='staff_member' WHERE id=$1", [
      OWNER,
    ])
  if (mode === 'target-agency')
    await db.query('UPDATE user_profiles SET agency_id=$1 WHERE id=$2', [
      id(90),
      OWNER,
    ])
  if (mode === 'actor-revoked')
    await db.query('UPDATE user_profiles SET is_active=false WHERE id=$1', [
      ADMIN,
    ])
  if (mode === 'actor-role')
    await db.query("UPDATE user_profiles SET role='expert' WHERE id=$1", [
      ADMIN,
    ])
  if (mode === 'membership')
    await db.exec("UPDATE user_agency_roles SET status='pending'")
  expect(
    (await consumeEmailChangeRequest({ token: result.token }, '192.0.2.1'))
      .success
  ).toBe(false)
  expect(
    (
      await db.query<{ email: string }>(
        'SELECT email FROM user_profiles WHERE id=$1',
        [OWNER]
      )
    ).rows[0].email
  ).toBe('owner@example.invalid')
})
test('a newer request cancels the previous link; the new address still needs confirmation', async () => {
  const first = await delivered(),
    second = await delivered('second-company@example.invalid')
  expect(
    (await consumeEmailChangeRequest({ token: first.token }, '192.0.2.1'))
      .success
  ).toBe(false)
  expect(
    (await consumeEmailChangeRequest({ token: second.token }, '192.0.2.1'))
      .success
  ).toBe(true)
})
test.each(['profile', 'membership'])(
  'restoring %s access does not revive a previously cancelled link',
  async (mode) => {
    const result = await delivered()
    if (mode === 'profile')
      await db.query('UPDATE user_profiles SET is_active=false WHERE id=$1', [
        OWNER,
      ])
    else await db.exec("UPDATE user_agency_roles SET status='inactive'")
    if (mode === 'profile')
      await db.query('UPDATE user_profiles SET is_active=true WHERE id=$1', [
        OWNER,
      ])
    else await db.exec("UPDATE user_agency_roles SET status='active'")
    expect(
      (await consumeEmailChangeRequest({ token: result.token }, '192.0.2.1'))
        .success
    ).toBe(false)
  }
)
test('an address claimed after the request cannot replace the other account', async () => {
  const result = await delivered()
  await db.query('UPDATE user_profiles SET email=$1 WHERE id=$2', [
    'company@example.invalid',
    OTHER,
  ])
  expect(
    (await consumeEmailChangeRequest({ token: result.token }, '192.0.2.1'))
      .success
  ).toBe(false)
})

test('password reauthentication shares the email throttle and cannot bypass it', async () => {
  for (let n = 0; n < 5; n++)
    expect(
      (await changePasswordWithCurrent('wrong', 'synthetic-new-password'))
        .success
    ).toBe(false)
  expect((await request()).success).toBe(false)
  expect(
    (
      await db.query(
        "SELECT 1 FROM auth_rate_limit_events WHERE scope='credential_change_actor'"
      )
    ).rows
  ).toHaveLength(5)
  expect(
    (
      await db.query<{ password_hash: string }>(
        'SELECT password_hash FROM user_profiles WHERE id=$1',
        [OWNER]
      )
    ).rows[0].password_hash
  ).toBe('synthetic-owner-hash')
})

test('verified password changes revoke sessions and invalidate reset/email links atomically', async () => {
  const pending = await delivered()
  expect(
    await changePasswordWithCurrent(
      'synthetic-correct',
      'synthetic-new-password'
    )
  ).toEqual({ success: true })
  expect(
    (
      await db.query<{ password_hash: string }>(
        'SELECT password_hash FROM user_profiles WHERE id=$1',
        [OWNER]
      )
    ).rows[0].password_hash
  ).toBe('new-synthetic-hash')
  expect(
    (await db.query('SELECT 1 FROM auth_sessions WHERE revoked_at IS NULL'))
      .rows
  ).toEqual([])
  expect(
    (
      await db.query(
        'SELECT 1 FROM password_reset_tokens WHERE used_at IS NULL'
      )
    ).rows
  ).toEqual([])
  expect(
    (await consumeEmailChangeRequest({ token: pending.token }, '192.0.2.1'))
      .success
  ).toBe(false)
})

test('password changes roll back when required audit evidence fails', async () => {
  failAudit = true
  await expect(
    changePasswordWithCurrent('synthetic-correct', 'synthetic-new-password')
  ).rejects.toThrow('synthetic audit outage')
  expect(
    (
      await db.query<{ password_hash: string }>(
        'SELECT password_hash FROM user_profiles WHERE id=$1',
        [OWNER]
      )
    ).rows[0].password_hash
  ).toBe('synthetic-owner-hash')
  expect(
    (await db.query('SELECT 1 FROM auth_sessions WHERE revoked_at IS NULL'))
      .rows
  ).toHaveLength(1)
})
test.each(['audit', 'contact'])(
  '%s failure rolls email, contacts, session revocation and token consumption back',
  async (mode) => {
    const result = await delivered()
    if (mode === 'audit') failAudit = true
    else
      await db.exec(
        "ALTER TABLE caregiver_members ADD CONSTRAINT synthetic_contact_failure CHECK(email<>'company@example.invalid')"
      )
    try {
      await expect(
        consumeEmailChangeRequest({ token: result.token }, '192.0.2.1')
      ).rejects.toThrow()
      expect(
        (
          await db.query<{ email: string }>(
            'SELECT email FROM user_profiles WHERE id=$1',
            [OWNER]
          )
        ).rows[0].email
      ).toBe('owner@example.invalid')
      expect(
        (await db.query('SELECT 1 FROM auth_sessions WHERE revoked_at IS NULL'))
          .rows
      ).toHaveLength(1)
      expect(
        (
          await db.query(
            'SELECT 1 FROM password_reset_tokens WHERE used_at IS NULL'
          )
        ).rows
      ).toHaveLength(1)
      expect(
        (
          await db.query(
            'SELECT 1 FROM user_email_change_requests WHERE used_at IS NULL'
          )
        ).rows
      ).toHaveLength(1)
    } finally {
      if (mode === 'contact')
        await db.exec(
          'ALTER TABLE caregiver_members DROP CONSTRAINT synthetic_contact_failure'
        )
    }
  }
)

const actAsOwner = () =>
  jest.mocked(getSession).mockResolvedValue({
    user: { id: OWNER },
    profile: { role: 'company_owner', agency_id: AGENCY },
    agencyRoles: [
      { agency_id: AGENCY, role: 'company_owner', status: 'active' },
    ],
  } as Awaited<ReturnType<typeof getSession>>)
const personInput = () => ({
  agencyId: AGENCY,
  userProfileId: OWNER,
  keyStaffId: id(14),
  values: {
    firstName: 'Synthetic',
    lastName: 'Owner',
    phone: '',
    contactEmail: 'owner@example.invalid',
    officerRoles: [],
    credential: 'company_owner',
  },
})
const privateInput = () => ({
  birth_date: '',
  hire_date: '2026-01-02',
  job_title: 'Reviewed title',
  department: 'Synthetic Team',
  work_location: 'Synthetic Office',
  ssn: '',
  ssn_action: 'keep' as const,
  home_address_street: '',
  home_address_city: '',
  home_address_state: '',
  home_address_zip: '',
})

async function contactForConversion(){
  actAsOwner()
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,telephone,officer_role,officer_roles,is_licensed,license_type,ownership_percentage)
    VALUES($1,$2,'conversion@example.invalid','Original Synthetic','2025550100','president',ARRAY['president','secretary'],true,'rn','25')`,[id(1080),AGENCY])
  const target={agencyId:AGENCY,keyStaffId:id(1080)}
  expect((await savePersonnelDetails(target,{...privateInput(),birth_date:'1980-01-01',ssn:'000000000',ssn_action:'replace',
    home_address_street:'Synthetic Street',home_address_city:'Synthetic City',home_address_state:'CA',home_address_zip:'90001'})).success).toBe(true)
  return {target,input:{firstName:'Converted',lastName:'Synthetic',email:'conversion@example.invalid'}}
}

test('unchanged General identity preserves archived contact mirrors and cannot directly change login email', async () => {
  actAsOwner()
  await db.query(
    "UPDATE agency_key_staff SET full_legal_name='Archived contact label',email='archived@example.invalid' WHERE id=$1",
    [id(14)]
  )
  const input = personInput()
  input.values.contactEmail = 'injected@example.invalid'
  expect(await saveAgencyPerson(input)).toEqual({ success: true })
  expect(
    (await db.query('SELECT email FROM user_profiles WHERE id=$1', [OWNER]))
      .rows[0]
  ).toEqual({ email: 'owner@example.invalid' })
  expect(
    (
      await db.query(
        'SELECT full_legal_name,email FROM agency_key_staff WHERE id=$1',
        [id(14)]
      )
    ).rows[0]
  ).toEqual({
    full_legal_name: 'Archived contact label',
    email: 'archived@example.invalid',
  })
})

test('legacy officer roles can be retained, but new unrecognized values cannot be injected', async () => {
  actAsOwner()
  await db.query(
    "UPDATE agency_key_staff SET officer_role='legacy_responsibility',officer_roles=ARRAY['legacy_responsibility'] WHERE id=$1",
    [id(14)]
  )
  const input = personInput()
  input.values.officerRoles = ['legacy_responsibility'] as never[]
  expect(await saveAgencyPerson(input)).toEqual({ success: true })
  input.values.officerRoles = ['invented_privilege'] as never[]
  expect(await saveAgencyPerson(input)).toMatchObject({
    success: false,
    fieldErrors: { 'values.officerRoles': expect.any(Array) },
  })
  expect(
    (
      await db.query('SELECT officer_roles FROM agency_key_staff WHERE id=$1', [
        id(14),
      ])
    ).rows[0]
  ).toEqual({ officer_roles: ['legacy_responsibility'] })
})

test('a person cannot change their own system credential through General', async () => {
  actAsOwner()
  const input = personInput()
  input.values.credential = 'care_coordinator'
  expect((await saveAgencyPerson(input)).success).toBe(false)
  expect(
    (await db.query('SELECT role FROM user_profiles WHERE id=$1', [OWNER]))
      .rows[0]
  ).toEqual({ role: 'company_owner' })
})

test('055 verifies forced RLS and employment guards without changing legacy values', async () => {
  const result = await db.transaction(async (tx) => {
    await tx.exec('SET LOCAL ROLE mycaresight_schema_owner')
    return tx.query<Record<string, boolean>>(
      readFileSync(
        join(
          process.cwd(),
          'scripts/migrations/055-verify-agency-managed-employment.sql'
        ),
        'utf8'
      )
    )
  })
  expect(Object.values(result.rows[0]).every(Boolean)).toBe(true)
  expect(
    (
      await db.query(
        'SELECT job_title,start_date::text FROM user_profiles WHERE id=$1',
        [OWNER]
      )
    ).rows[0]
  ).toEqual({ job_title: 'Legacy profile title', start_date: '2020-01-02' })
})

test('confirmed emails synchronize linked key staff by UUID and leave independent contacts untouched', async () => {
  const result = await delivered()
  expect(
    (await consumeEmailChangeRequest({ token: result.token }, '192.0.2.1'))
      .success
  ).toBe(true)
  expect(
    (await db.query('SELECT email FROM agency_key_staff WHERE id=$1', [id(14)]))
      .rows[0]
  ).toEqual({ email: 'company@example.invalid' })
  expect(
    (await db.query('SELECT email FROM agency_key_staff WHERE id=$1', [id(15)]))
      .rows[0]
  ).toEqual({ email: 'owner@example.invalid' })
})

test('the combined person editor updates shared identity without fetching or creating unopened private details', async () => {
  actAsOwner()
  const input = personInput()
  input.values.firstName = 'Updated'
  input.values.phone = '2025550100'
  expect(await saveAgencyPerson(input)).toEqual({ success: true })
  expect(
    (
      await db.query(
        'SELECT full_name,phone,email FROM user_profiles WHERE id=$1',
        [OWNER]
      )
    ).rows[0]
  ).toEqual({
    full_name: 'Updated Owner',
    phone: '2025550100',
    email: 'owner@example.invalid',
  })
  expect(
    (
      await db.query(
        'SELECT full_legal_name,telephone FROM agency_key_staff WHERE id=$1',
        [id(14)]
      )
    ).rows[0]
  ).toEqual({ full_legal_name: 'Updated Owner', telephone: '2025550100' })
  expect(
    (await db.query('SELECT 1 FROM agency_personnel_private')).rows
  ).toHaveLength(0)
  expect(
    (await db.query('SELECT 1 FROM auth_sessions WHERE revoked_at IS NULL'))
      .rows
  ).toHaveLength(1)
})

test('employment review saves the agency record in the same transaction and preserves the legacy profile date', async () => {
  actAsOwner()
  const view = await readPersonnelDetails({
    agencyId: AGENCY,
    userProfileId: OWNER,
  })
  expect(view).toMatchObject({
    success: true,
    data: {
      hire_date: '',
      legacy_profile_start_date: '2020-01-02',
      job_title: 'Legacy profile title',
      employment_needs_review: true,
    },
  })
  const before = transactionStarts
  expect(
    await saveAgencyPerson({ ...personInput(), personnel: privateInput() })
  ).toEqual({ success: true })
  expect(transactionStarts - before).toBe(1)
  expect(
    (
      await db.query(
        'SELECT hire_date::text,job_title,employment_reviewed_at IS NOT NULL AS reviewed FROM agency_personnel_private WHERE user_id=$1',
        [OWNER]
      )
    ).rows[0]
  ).toEqual({
    hire_date: '2026-01-02',
    job_title: 'Reviewed title',
    reviewed: true,
  })
  expect(
    (
      await db.query(
        'SELECT start_date::text,job_title FROM user_profiles WHERE id=$1',
        [OWNER]
      )
    ).rows[0]
  ).toEqual({ start_date: '2020-01-02', job_title: 'Legacy profile title' })
})

test('private audit failure rolls back the whole general/employment save', async () => {
  actAsOwner()
  failPrivateAudit = true
  const auditsBefore = (await db.query('SELECT * FROM audit_log')).rows
  const input = personInput()
  input.values.firstName = 'Must Roll Back'
  expect(
    (await saveAgencyPerson({ ...input, personnel: privateInput() })).success
  ).toBe(false)
  expect(
    (await db.query('SELECT full_name FROM user_profiles WHERE id=$1', [OWNER]))
      .rows[0]
  ).toEqual({ full_name: 'Synthetic Owner' })
  expect(
    (await db.query('SELECT 1 FROM agency_personnel_private')).rows
  ).toHaveLength(0)
  expect((await db.query('SELECT * FROM audit_log')).rows).toEqual(auditsBefore)
})

test('cross-agency person targets fail before mutation', async () => {
  actAsOwner()
  const auditsBefore = (await db.query('SELECT * FROM audit_log')).rows
  expect(
    (await saveAgencyPerson({ ...personInput(), agencyId: id(99) })).success
  ).toBe(false)
  expect((await db.query('SELECT * FROM audit_log')).rows).toEqual(auditsBefore)
})

test('People hides foreign-account links and foreign source rows while retaining own contacts without logins', async () => {
  actAsOwner()
  await db.exec(`INSERT INTO agencies VALUES('${id(1000)}');
    INSERT INTO user_profiles(id,email,role,agency_id,full_name) VALUES('${id(1001)}','foreign@example.invalid','company_owner','${id(1000)}','Synthetic Foreign');
    INSERT INTO agency_key_staff(id,agency_id,user_profile_id,full_legal_name) VALUES
      ('${id(1002)}','${AGENCY}','${id(1001)}','Invalid linked contact'),
      ('${id(1003)}','${id(1000)}',NULL,'Other agency contact');
    INSERT INTO agency_admins(id,agency_id,user_id) VALUES('${id(1004)}','${AGENCY}','${id(1001)}');
    INSERT INTO care_coordinators(id,agency_id,user_id) VALUES('${id(1005)}','${AGENCY}','${id(1001)}');`)
  const result = await getPeopleForAgency(AGENCY)
  expect(result.error).toBeNull()
  expect(result.keyStaff.map((row) => row.id).sort()).toEqual(
    [id(14), id(15)].sort()
  )
  expect(result.admins.map((row) => row.id)).toEqual([id(10)])
  expect(result.coordinators.some((row) => row.id === id(1005))).toBe(false)
  expect(JSON.stringify(result)).not.toContain('foreign@example.invalid')
})

test('a valid different account in the same agency remains editable', async () => {
  actAsOwner()
  await db.exec(`INSERT INTO user_profiles(id,email,role,agency_id,full_name) VALUES('${id(1010)}','colleague@example.invalid','care_coordinator','${AGENCY}','Synthetic Colleague');
    INSERT INTO agency_key_staff(id,agency_id,user_profile_id) VALUES('${id(1011)}','${AGENCY}','${id(1010)}')`)
  const input = {
    ...personInput(),
    userProfileId: id(1010),
    keyStaffId: id(1011),
  }
  input.values.firstName = 'Edited'
  input.values.lastName = 'Colleague'
  input.values.credential = 'care_coordinator'
  expect(await saveAgencyPerson(input)).toEqual({ success: true })
  expect(
    (
      await db.query('SELECT full_name FROM user_profiles WHERE id=$1', [
        id(1010),
      ])
    ).rows[0]
  ).toEqual({ full_name: 'Edited Colleague' })
})

test('an inconsistent same-agency contact link never authorizes editing the foreign account', async () => {
  actAsOwner()
  await db.exec(`INSERT INTO agencies VALUES('${id(1000)}');INSERT INTO user_profiles(id,email,role,agency_id,full_name)
    VALUES('${id(1001)}','foreign@example.invalid','company_owner','${id(1000)}','Synthetic Foreign');
    INSERT INTO agency_key_staff(id,agency_id,user_profile_id) VALUES('${id(1002)}','${AGENCY}','${id(1001)}')`)
  expect(
    (
      await saveAgencyPerson({
        ...personInput(),
        userProfileId: id(1001),
        keyStaffId: id(1002),
      })
    ).success
  ).toBe(false)
  expect(
    (
      await db.query('SELECT full_name FROM user_profiles WHERE id=$1', [
        id(1001),
      ])
    ).rows[0]
  ).toEqual({ full_name: 'Synthetic Foreign' })
})

test('General edits synchronize only the selected agency, leaving foreign contact mirrors unchanged', async () => {
  actAsOwner()
  await db.exec(`INSERT INTO agencies VALUES('${id(1000)}');
    INSERT INTO agency_key_staff(id,agency_id,user_profile_id,full_legal_name) VALUES('${id(1002)}','${id(1000)}','${OWNER}','Preserved synthetic mirror');
    INSERT INTO agency_admins(id,agency_id,user_id,contact_name) VALUES('${id(1004)}','${id(1000)}','${OWNER}','Preserved synthetic mirror')`)
  const input = personInput()
  input.values.firstName = 'Edited'
  expect(await saveAgencyPerson(input)).toEqual({ success: true })
  expect(
    (
      await db.query(
        'SELECT full_legal_name FROM agency_key_staff WHERE id=$1',
        [id(1002)]
      )
    ).rows[0]
  ).toEqual({ full_legal_name: 'Preserved synthetic mirror' })
  expect(
    (
      await db.query('SELECT contact_name FROM agency_admins WHERE id=$1', [
        id(1004),
      ])
    ).rows[0]
  ).toEqual({ contact_name: 'Preserved synthetic mirror' })
})

test.each(['inactive-membership', 'inactive-actor', 'foreign-primary-agency'])(
  'fresh authorization rejects stale People access: %s',
  async (reason) => {
    actAsOwner()
    if (reason === 'inactive-membership')
      await db.query(
        "UPDATE user_agency_roles SET status='inactive' WHERE user_id=$1",
        [OWNER]
      )
    if (reason === 'inactive-actor')
      await db.query('UPDATE user_profiles SET is_active=false WHERE id=$1', [
        OWNER,
      ])
    if (reason === 'foreign-primary-agency')
      await db.query('UPDATE user_profiles SET agency_id=$1 WHERE id=$2', [
        id(1000),
        OWNER,
      ])
    const result = await getPeopleForAgency(AGENCY)
    expect(result.error).not.toBeNull()
    expect(result.keyStaff).toEqual([])
    expect(result.admins).toEqual([])
    expect(result.coordinators).toEqual([])
  }
)

test('caregiver list establishes RLS context, scopes business records by agency, and caps requested page size at 50', async () => {
  actAsOwner()
  await db.exec(`INSERT INTO agencies VALUES('${id(1000)}');
    INSERT INTO user_profiles(id,email,role,agency_id) VALUES('${id(1001)}','foreign@example.invalid','staff_member','${id(1000)}');
    INSERT INTO caregiver_members(id,agency_id,user_id,first_name,status) VALUES
      ('${id(1020)}','${AGENCY}',NULL,'Own synthetic caregiver','active'),
      ('${id(1021)}','${AGENCY}','${id(1001)}','Invalid linked caregiver','active'),
      ('${id(1023)}','${AGENCY}','${OWNER}','Own caregiver with another portal role','active'),
      ('${id(1022)}','${id(1000)}','${id(1001)}','Other agency caregiver','active');
    ALTER TABLE caregiver_members ENABLE ROW LEVEL SECURITY;ALTER TABLE caregiver_members FORCE ROW LEVEL SECURITY;
    CREATE POLICY synthetic_agency_read ON caregiver_members FOR SELECT TO mycaresight_app
      USING(agency_id=nullif(current_setting('app.current_agency_id',true),'')::uuid);`)
  try {
    const result = await getStaffMembersByAgencyIdPaginated(AGENCY, {
      status: 'active',
      pageSize: 5000,
    })
    expect(result.error).toBeNull()
    expect(result.count).toBe(3)
    expect(result.data.map((row) => row.id).sort()).toEqual([id(1020),id(1021),id(1023)].sort())
    const directory=await getAgencyUserDirectory(AGENCY)
    expect(directory.error).toBeNull()
    expect(directory.data?.caregivers.map(row=>row.id).sort()).toEqual([id(12),id(1020),id(1021),id(1023)].sort())
    expect((await getAgencyUserDirectory(id(1000))).data).toBeNull()
    expect((await getStaffMembersByAgencyIdPaginated(id(1000))).data).toEqual(
      []
    )
  } finally {
    await db.exec(
      'ALTER TABLE caregiver_members DISABLE ROW LEVEL SECURITY;ALTER TABLE caregiver_members NO FORCE ROW LEVEL SECURITY;DROP POLICY synthetic_agency_read ON caregiver_members;'
    )
  }
})

test('directory auditing failures do not return partially loaded people or caregivers', async () => {
  actAsOwner()
  failAudit = true
  const people = await getPeopleForAgency(AGENCY)
  expect(people.error).not.toBeNull()
  expect(people.keyStaff).toEqual([])
  const caregivers = await getStaffMembersByAgencyIdPaginated(AGENCY)
  expect(caregivers.error).not.toBeNull()
  expect(caregivers.data).toEqual([])
})

test.each([false,true])('status changes validate linked agency ownership and roll back inconsistent links (foreign=%s)',async foreign=>{
  actAsOwner()
  await db.exec(`INSERT INTO agencies VALUES('${id(1000)}');
    INSERT INTO user_profiles(id,email,role,agency_id,full_name) VALUES('${id(1030)}','status-target@example.invalid','company_owner','${foreign?id(1000):AGENCY}','Synthetic status target');
    INSERT INTO agency_admins(id,agency_id,user_id,status) VALUES('${id(1031)}','${AGENCY}','${id(1030)}','active');`)
  const result=await updateAgencyAdminStatus(AGENCY,id(1031),'inactive')
  expect(result.error===null).toBe(!foreign)
  expect((await db.query('SELECT status FROM agency_admins WHERE id=$1',[id(1031)])).rows[0]).toEqual({status:foreign?'active':'inactive'})
  expect((await db.query('SELECT is_active FROM user_profiles WHERE id=$1',[id(1030)])).rows[0]).toEqual({is_active:foreign})
  expect((await db.query("SELECT 1 FROM audit_log WHERE action='UPDATE_STATUS' AND record_id=$1",[id(1031)])).rows).toHaveLength(foreign?0:1)
})

test('legacy key-staff actions cannot update or deactivate another agency record',async()=>{
  actAsOwner()
  await db.exec(`INSERT INTO agencies VALUES('${id(1000)}');INSERT INTO agency_key_staff(id,agency_id,full_legal_name)
    VALUES('${id(1040)}','${id(1000)}','Foreign preserved')`)
  expect((await updateKeyStaffById(AGENCY,id(1040),{full_legal_name:'Denied'})).error).not.toBeNull()
  expect((await removeKeyStaff(AGENCY,id(1040))).error).not.toBeNull()
  expect((await db.query('SELECT full_legal_name,status FROM agency_key_staff WHERE id=$1',[id(1040)])).rows[0]).toEqual({full_legal_name:'Foreign preserved',status:'active'})
})

test('new person email validation is case-insensitive, agency-scoped and leaves existing records unchanged',async()=>{
  actAsOwner()
  const attempt=await addKeyStaffWithRoles(AGENCY,{officer_roles:['president'],full_legal_name:'Duplicate Attempt',email:' OWNER@EXAMPLE.INVALID '})
  expect(attempt.error).toContain('already exists in this agency')
  expect((await db.query("SELECT 1 FROM agency_key_staff WHERE full_legal_name='Duplicate Attempt'")).rows).toEqual([])
  await db.query("INSERT INTO agency_key_staff(id,agency_id,full_legal_name,email) VALUES($1,$2,'Independent Contact','contact@example.invalid')",[id(1050),AGENCY])
  const result=await saveAgencyPerson({...personInput(),userProfileId:null,keyStaffId:id(1050),values:{...personInput().values,credential:'',contactEmail:' OWNER@example.invalid '}})
  expect(result.success).toBe(false)
  expect(result.fieldErrors?.['values.contactEmail']).toBeDefined()
  expect((await db.query('SELECT email FROM agency_key_staff WHERE id=$1',[id(1050)])).rows[0]).toEqual({email:'contact@example.invalid'})
})

test('granting contact system access is atomic and duplicate retries do not create a second account',async()=>{
  actAsOwner()
  await db.query("INSERT INTO agency_key_staff(id,agency_id,full_legal_name,email) VALUES($1,$2,'Synthetic New Person','new-person@example.invalid')",[id(1050),AGENCY])
  const input={firstName:'Synthetic',lastName:'New Person',email:'new-person@example.invalid'}
  failAudit=true
  await expect(provisionAgencyPersonLogin(AGENCY,id(1050),'care_coordinator',input)).rejects.toThrow()
  failAudit=false
  expect((await db.query("SELECT 1 FROM user_profiles WHERE email='new-person@example.invalid'")).rows).toEqual([])
  expect((await db.query('SELECT user_profile_id FROM agency_key_staff WHERE id=$1',[id(1050)])).rows[0]).toEqual({user_profile_id:null})
  expect(await provisionAgencyPersonLogin(AGENCY,id(1050),'care_coordinator',input)).toMatchObject({email:input.email})
  await expect(provisionAgencyPersonLogin(AGENCY,id(1050),'care_coordinator',input)).rejects.toThrow()
  expect((await db.query("SELECT 1 FROM user_profiles WHERE email='new-person@example.invalid'")).rows).toHaveLength(1)
  expect((await db.query("SELECT 1 FROM audit_log WHERE action='GRANT_SYSTEM_ACCESS'")).rows).toHaveLength(1)
})

test('066 verifier passes and the new employment fields reject direct coordinator writes and oversize values',async()=>{
  await db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE mycaresight_schema_owner')
    const row=(await tx.query<Record<string,boolean>>(readFileSync(join(process.cwd(),'scripts/migrations/066-verify-contact-personnel-employment.sql'),'utf8'))).rows[0]
    expect(Object.values(row).every(Boolean)).toBe(true)
  })
  await db.query("UPDATE user_profiles SET role='care_coordinator' WHERE id=$1",[OWNER])
  await db.query("UPDATE user_agency_roles SET role='care_coordinator' WHERE user_id=$1",[OWNER])
  await expect(db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query("SELECT set_config('app.current_user_id',$1,true)",[OWNER])
    await tx.query("UPDATE agency_key_staff SET job_title='Denied' WHERE id=$1",[id(15)])
  })).rejects.toThrow('Contact employment changes require agency administration')
  await expect(db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query("SELECT set_config('app.current_user_id',$1,true)",[OWNER])
    await tx.query("INSERT INTO agency_key_staff(id,agency_id,job_title) VALUES($1,$2,'Denied')",[id(1070),AGENCY])
  })).rejects.toThrow('Contact employment changes require agency administration')
  await db.query("UPDATE user_profiles SET role='company_owner' WHERE id=$1",[OWNER])
  await db.query("UPDATE user_agency_roles SET role='company_owner' WHERE user_id=$1",[OWNER])
  await expect(db.transaction(async tx=>{
    await tx.exec('SET LOCAL ROLE mycaresight_app')
    await tx.query("SELECT set_config('app.current_user_id',$1,true)",[OWNER])
    await tx.query('UPDATE agency_key_staff SET job_title=$1 WHERE id=$2',['x'.repeat(201),id(15)])
  })).rejects.toThrow()
})

test('contact personnel saves with General atomically, keeps encrypted identifiers private, and carries forward on login provisioning',async()=>{
  actAsOwner()
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,officer_role,officer_roles,date_of_birth)
    VALUES($1,$2,'contact-personnel@example.invalid','Synthetic Contact','president',ARRAY['president'],'1980-01-01')`,[id(1070),AGENCY])
  const target={agencyId:AGENCY,keyStaffId:id(1070)}
  const before=(await readPersonnelDetails(target))
  expect(before).toMatchObject({success:true,data:{birth_date:'1980-01-01',can_edit_sensitive:true,job_title:''}})
  const count=(await db.query('SELECT id FROM user_profiles')).rows.length
  const input={...personInput(),userProfileId:null,keyStaffId:id(1070),values:{...personInput().values,
    firstName:'Updated',lastName:'Contact',contactEmail:'contact-personnel@example.invalid',credential:'',officerRoles:['president']},
    personnel:{...privateInput(),birth_date:'1980-01-01',ssn:'000000000',ssn_action:'replace' as const,
      home_address_street:'Synthetic Contact Street',home_address_city:'Synthetic City',home_address_state:'CA',home_address_zip:'90001'}}
  expect(await saveAgencyPerson(input)).toEqual({success:true})
  expect(encryptSSNWithMetadata).toHaveBeenCalledWith('000000000',{agencyId:AGENCY,recordId:id(1070),field:'key_staff_ssn'})
  expect((await db.query('SELECT id FROM user_profiles')).rows).toHaveLength(count)
  expect((await db.query('SELECT user_profile_id,full_legal_name FROM agency_key_staff WHERE id=$1',[id(1070)])).rows[0])
    .toEqual({user_profile_id:null,full_legal_name:'Updated Contact'})
  const saved=await readPersonnelDetails(target)
  expect(saved).toMatchObject({success:true,data:{job_title:'Reviewed title',department:'Synthetic Team',work_location:'Synthetic Office',
    birth_date:'1980-01-01',hire_date:'2026-01-02',home_address_street:'Synthetic Contact Street',ssn_last4:'0000'}})
  expect(JSON.stringify(saved)).not.toContain('synthetic-ciphertext')
  expect(JSON.stringify(saved)).not.toContain('000000000')
  expect((await savePersonnelDetails(target,{...input.personnel,ssn:'',ssn_action:'keep'})).success).toBe(true)
  expect(encryptSSNWithMetadata).toHaveBeenCalledTimes(1)
  // Adding another responsibility must preserve these newly editable person fields too.
  expect((await saveKeyStaffAdmin(AGENCY,'secretary',{email:'contact-personnel@example.invalid',is_licensed:false})).error).toBeNull()
  expect((await readPersonnelDetails(target)).data).toEqual(saved.data)
  expect((await provisionAgencyPersonLogin(AGENCY,id(1070),'care_coordinator',{
    firstName:'Updated',lastName:'Contact',email:'contact-personnel@example.invalid'})).email).toBe('contact-personnel@example.invalid')
  const linked=(await db.query<{user_profile_id:string}>('SELECT user_profile_id FROM agency_key_staff WHERE id=$1',[id(1070)])).rows[0]
  expect(encryptSSNWithMetadata).toHaveBeenLastCalledWith('000000000',{agencyId:AGENCY,recordId:linked.user_profile_id,field:'personnel_ssn'})
  expect((await readPersonnelDetails({agencyId:AGENCY,userProfileId:linked.user_profile_id})).data).toMatchObject(saved.data!)
  expect((await readPersonnelDetails(target)).success).toBe(false)
  expect((await savePersonnelDetails(target,privateInput())).success).toBe(false)
})

test.each([
  ['company_owner','company_owner'],['company_owner','care_coordinator'],
  ['admin','company_owner'],['admin','care_coordinator'],
])('real encrypted contact details survive %s provisioning a %s account and remain editable',async(actorRole,targetRole)=>{
  const key={id:'synthetic_review_key',key:Buffer.alloc(32,7)}
  const cipher=createSensitiveFieldCipher({getActiveKey:async()=>key,getKey:async kid=>{
    if(kid!==key.id) throw Error('Synthetic key unavailable')
    return key
  }},'development')
  jest.mocked(encryptSSNWithMetadata).mockImplementation(async(value,context)=>({ciphertext:await cipher.encrypt(value,context),keyId:key.id}))
  jest.mocked(decryptSSN).mockImplementation((value,context)=>cipher.decrypt(value,context))
  const {target,input}=await contactForConversion()
  const original=(await db.query<{ssn_encrypted:string}>('SELECT ssn_encrypted FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]
  if(actorRole==='admin') jest.mocked(getSession).mockResolvedValue({user:{id:ADMIN},profile:{role:'admin'}} as Awaited<ReturnType<typeof getSession>>)
  await provisionAgencyPersonLogin(AGENCY,target.keyStaffId,targetRole,input)
  const linked=(await db.query<{user_profile_id:string;officer_roles:string[];is_licensed:boolean;license_type:string;ownership_percentage:string;full_legal_name:string}>
    ('SELECT user_profile_id,officer_roles,is_licensed,license_type,ownership_percentage,full_legal_name FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]
  expect(linked).toMatchObject({officer_roles:['president','secretary'],is_licensed:true,license_type:'rn',ownership_percentage:'25',full_legal_name:'Converted Synthetic'})
  const account=(await db.query('SELECT full_name,phone,role,password_hash FROM user_profiles WHERE id=$1',[linked.user_profile_id])).rows[0]
  expect(account).toEqual({full_name:'Converted Synthetic',phone:'2025550100',role:targetRole,password_hash:null})
  const privateRow=(await db.query<{ssn_encrypted:string;ssn_key_id:string;employment_reviewed_at:string}>('SELECT ssn_encrypted,ssn_key_id,employment_reviewed_at FROM agency_personnel_private WHERE user_id=$1',[linked.user_profile_id])).rows[0]
  expect(privateRow.ssn_encrypted).not.toBe(original.ssn_encrypted)
  const newContext={agencyId:AGENCY,recordId:linked.user_profile_id,field:'personnel_ssn'}
  await expect(cipher.decrypt(privateRow.ssn_encrypted,newContext)).resolves.toBe('000000000')
  await expect(cipher.decrypt(privateRow.ssn_encrypted,{agencyId:AGENCY,recordId:target.keyStaffId,field:'key_staff_ssn'})).rejects.toThrow()
  expect(privateRow.ssn_key_id).toBe(key.id);expect(privateRow.employment_reviewed_at).not.toBeNull()
  const accountTarget={agencyId:AGENCY,userProfileId:linked.user_profile_id}
  expect((await readPersonnelDetails(accountTarget)).data).toMatchObject({job_title:'Reviewed title',department:'Synthetic Team',work_location:'Synthetic Office',
    birth_date:'1980-01-01',hire_date:'2026-01-02',home_address_street:'Synthetic Street',home_address_city:'Synthetic City',home_address_state:'CA',home_address_zip:'90001',ssn_last4:'0000'})
  expect((await savePersonnelDetails(accountTarget,{...privateInput(),birth_date:'1980-01-01',job_title:'After conversion title'})).success).toBe(true)
  expect((await readPersonnelDetails(accountTarget)).data?.job_title).toBe('After conversion title')
  expect((await readPersonnelDetails(target)).success).toBe(false)
  expect((await saveAgencyPerson({...personInput(),userProfileId:null,keyStaffId:target.keyStaffId,
    values:{...personInput().values,credential:'',contactEmail:input.email},personnel:privateInput()})).success).toBe(false)
  expect((await readPersonnelDetails(accountTarget)).data?.job_title).toBe('After conversion title')
  await expect(provisionAgencyPersonLogin(AGENCY,target.keyStaffId,targetRole,input)).rejects.toThrow()
  expect((await db.query("SELECT id FROM user_profiles WHERE email='conversion@example.invalid'")).rows).toHaveLength(1)
  const audits=(await db.query<{details:{private_details_copied:boolean}}>("SELECT details FROM audit_log WHERE action='GRANT_SYSTEM_ACCESS'")).rows
  expect(audits).toHaveLength(1);expect(audits[0].details.private_details_copied).toBe(true)
})

test.each(['company_owner','care_coordinator'])('failed private transfer or audit rolls back the complete %s conversion',async targetRole=>{
  const {target,input}=await contactForConversion()
  const original=(await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]
  failAudit=true
  await expect(provisionAgencyPersonLogin(AGENCY,target.keyStaffId,targetRole,input)).rejects.toThrow()
  failAudit=false
  expect((await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]).toEqual(original)
  expect((await db.query("SELECT id FROM user_profiles WHERE email='conversion@example.invalid'")).rows).toHaveLength(0)
  expect((await db.query('SELECT id FROM agency_personnel_private')).rows).toHaveLength(0)
  expect((await db.query('SELECT agency_admin_ids FROM agencies WHERE id=$1',[AGENCY])).rows[0]).toEqual({agency_admin_ids:[]})
  await db.exec(`CREATE FUNCTION synthetic_skip_private_transfer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
    CREATE TRIGGER synthetic_skip_private_transfer BEFORE INSERT ON agency_personnel_private FOR EACH ROW EXECUTE FUNCTION synthetic_skip_private_transfer()`)
  try{
    await expect(provisionAgencyPersonLogin(AGENCY,target.keyStaffId,targetRole,input)).rejects.toThrow('Private personnel transfer was not recorded')
    expect((await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]).toEqual(original)
    expect((await db.query("SELECT id FROM user_profiles WHERE email='conversion@example.invalid'")).rows).toHaveLength(0)
    expect((await db.query("SELECT 1 FROM audit_log WHERE action='GRANT_SYSTEM_ACCESS'")).rows).toHaveLength(0)
  }finally{await db.exec('DROP TRIGGER synthetic_skip_private_transfer ON agency_personnel_private;DROP FUNCTION synthetic_skip_private_transfer()')}
})

test.each(['decrypt','encrypt'])('a %s provider failure leaves the original contact and private data intact',async stage=>{
  const {target,input}=await contactForConversion()
  const original=(await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]
  if(stage==='decrypt') jest.mocked(decryptSSN).mockRejectedValueOnce(new Error('Synthetic key unavailable'))
  else jest.mocked(encryptSSNWithMetadata).mockRejectedValueOnce(new Error('Synthetic key unavailable'))
  await expect(provisionAgencyPersonLogin(AGENCY,target.keyStaffId,'company_owner',input)).rejects.toThrow()
  expect((await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]).toEqual(original)
  expect((await db.query("SELECT id FROM user_profiles WHERE email='conversion@example.invalid'")).rows).toHaveLength(0)
})

test.each(['job_title','date_of_birth','date_of_hire','home_address_city','ssn_encrypted'])('expert cannot strand a contact with %s by granting a login',async field=>{
  actAsOwner()
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email) VALUES($1,$2,'expert-conversion@example.invalid')",[id(1080),AGENCY])
  const privateData={...privateInput(),hire_date:'',job_title:'',department:'',work_location:''}
  if(field==='job_title') privateData.job_title='Synthetic title'
  if(field==='date_of_birth') privateData.birth_date='1980-01-01'
  if(field==='date_of_hire') privateData.hire_date='2020-01-01'
  if(field==='home_address_city') privateData.home_address_city='Synthetic City'
  expect((await savePersonnelDetails({agencyId:AGENCY,keyStaffId:id(1080)},field==='ssn_encrypted'
    ? {...privateData,ssn:'000000000',ssn_action:'replace'}:privateData)).success).toBe(true)
  const original=(await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[id(1080)])).rows[0]
  await db.query("UPDATE user_profiles SET role='expert',agency_id=NULL WHERE id=$1",[OWNER])
  jest.mocked(getSession).mockResolvedValue({user:{id:OWNER},profile:{role:'expert',agency_id:null}} as Awaited<ReturnType<typeof getSession>>)
  jest.mocked(encryptSSNWithMetadata).mockClear();jest.mocked(decryptSSN).mockClear()
  const input={firstName:'Synthetic',lastName:'Person',email:'expert-conversion@example.invalid'}
  await expect(provisionAgencyPersonLogin(AGENCY,id(1080),'care_coordinator',input)).rejects.toBeInstanceOf(ContactProvisioningRequiresAdministratorError)
  expect(await promoteKeyStaffToUser(id(1080),AGENCY,'care_coordinator',input)).toEqual({error:'Ask an agency administrator to grant system access to this contact.'})
  expect((await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[id(1080)])).rows[0]).toEqual(original)
  expect((await db.query("SELECT id FROM user_profiles WHERE email='expert-conversion@example.invalid'")).rows).toHaveLength(0)
  expect(encryptSSNWithMetadata).not.toHaveBeenCalled();expect(decryptSSN).not.toHaveBeenCalled()
  expect(sendAccountSetupEmail).not.toHaveBeenCalled()
})

test('expert can still provision a contact that has no private details',async()=>{
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email) VALUES($1,$2,'expert-empty@example.invalid')",[id(1080),AGENCY])
  await db.query("UPDATE user_profiles SET role='expert',agency_id=NULL WHERE id=$1",[OWNER])
  jest.mocked(getSession).mockResolvedValue({user:{id:OWNER},profile:{role:'expert',agency_id:null}} as Awaited<ReturnType<typeof getSession>>)
  expect(await provisionAgencyPersonLogin(AGENCY,id(1080),'care_coordinator',{firstName:'Synthetic',lastName:'Person',email:'expert-empty@example.invalid'}))
    .toMatchObject({email:'expert-empty@example.invalid'})
  expect((await db.query('SELECT id FROM agency_personnel_private')).rows).toHaveLength(0)
})

test.each(['inactive','foreign','revoked'])('conversion rejects an %s target or access state without touching private details',async state=>{
  const {target,input}=await contactForConversion()
  if(state==='inactive') await db.query("UPDATE agency_key_staff SET status='inactive' WHERE id=$1",[target.keyStaffId])
  if(state==='revoked') await db.query("UPDATE user_agency_roles SET status='inactive' WHERE user_id=$1",[OWNER])
  const original=(await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]
  await expect(provisionAgencyPersonLogin(state==='foreign'?OTHER:AGENCY,target.keyStaffId,'company_owner',input)).rejects.toThrow()
  expect((await db.query('SELECT * FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]).toEqual(original)
  expect((await db.query("SELECT id FROM user_profiles WHERE email='conversion@example.invalid'")).rows).toHaveLength(0)
})

test('intentionally blank contact employment remains blank after granting access instead of using legacy profile defaults',async()=>{
  const {target,input}=await contactForConversion()
  expect((await savePersonnelDetails(target,{...privateInput(),job_title:'',department:'',work_location:''})).success).toBe(true)
  await provisionAgencyPersonLogin(AGENCY,target.keyStaffId,'company_owner',input)
  const linked=(await db.query<{user_profile_id:string}>('SELECT user_profile_id FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]
  expect((await readPersonnelDetails({agencyId:AGENCY,userProfileId:linked.user_profile_id})).data)
    .toMatchObject({job_title:'',department:'',work_location:'',employment_needs_review:false})
})

test.each(['company_owner','care_coordinator'])('setup-mail failure retains the complete %s account/private transfer and prevents a duplicate retry',async role=>{
  const {target,input}=await contactForConversion()
  jest.mocked(sendAccountSetupEmail).mockResolvedValue({success:false})
  expect(await promoteKeyStaffToUser(target.keyStaffId,AGENCY,role as 'company_owner'|'care_coordinator',input))
    .toEqual({error:'The account was created, but the setup email could not be sent. Ask the user to use Forgot password.'})
  expect(sendAccountSetupEmail).toHaveBeenCalledTimes(1)
  const linked=(await db.query<{user_profile_id:string}>('SELECT user_profile_id FROM agency_key_staff WHERE id=$1',[target.keyStaffId])).rows[0]
  expect(linked.user_profile_id).not.toBeNull()
  expect((await readPersonnelDetails({agencyId:AGENCY,userProfileId:linked.user_profile_id})).data)
    .toMatchObject({job_title:'Reviewed title',department:'Synthetic Team',work_location:'Synthetic Office',birth_date:'1980-01-01',hire_date:'2026-01-02',ssn_last4:'0000'})
  expect((await promoteKeyStaffToUser(target.keyStaffId,AGENCY,role as 'company_owner'|'care_coordinator',input)).error).not.toBeNull()
  expect((await db.query("SELECT id FROM user_profiles WHERE email='conversion@example.invalid'")).rows).toHaveLength(1)
  expect(sendAccountSetupEmail).toHaveBeenCalledTimes(1)
})

test('private contact audit failure rolls back General and employment; failed read returns no private fields',async()=>{
  actAsOwner()
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name) VALUES($1,$2,'private-failure@example.invalid','Original Synthetic')",[id(1070),AGENCY])
  const input={...personInput(),userProfileId:null,keyStaffId:id(1070),values:{...personInput().values,
    contactEmail:'private-failure@example.invalid',credential:''},personnel:privateInput()}
  failAudit=true
  expect((await saveAgencyPerson(input)).success).toBe(false)
  const read=await readPersonnelDetails({agencyId:AGENCY,keyStaffId:id(1070)})
  expect(read.success).toBe(false);expect(read.data).toBeUndefined()
  failAudit=false
  expect((await db.query('SELECT full_legal_name,job_title,date_of_hire FROM agency_key_staff WHERE id=$1',[id(1070)])).rows[0])
    .toEqual({full_legal_name:'Original Synthetic',job_title:null,date_of_hire:null})
})

test('contact identifier clear removes all encryption metadata without decrypting or creating an account',async()=>{
  actAsOwner()
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email,ssn_encrypted,ssn_last4,ssn_key_id) VALUES($1,$2,'clear-contact@example.invalid','synthetic-old-envelope','0000','synthetic-old-key')",[id(1070),AGENCY])
  expect((await savePersonnelDetails({agencyId:AGENCY,keyStaffId:id(1070)},{...privateInput(),ssn_action:'clear'})).success).toBe(true)
  expect((await db.query('SELECT ssn_encrypted,ssn_last4,ssn_key_id,user_profile_id FROM agency_key_staff WHERE id=$1',[id(1070)])).rows[0])
    .toEqual({ssn_encrypted:null,ssn_last4:null,ssn_key_id:null,user_profile_id:null})
  expect(encryptSSNWithMetadata).not.toHaveBeenCalled()
})

test.each(['care_coordinator','expert','admin','staff_member'])('contact private read/write rejects %s even with forged editor visibility',async role=>{
  await db.query('UPDATE user_profiles SET role=$1 WHERE id=$2',[role,OWNER])
  await db.query('UPDATE user_agency_roles SET role=$1 WHERE user_id=$2',[role,OWNER])
  jest.mocked(getSession).mockResolvedValue({user:{id:OWNER},profile:{role,agency_id:AGENCY},
    agencyRoles:[{agency_id:AGENCY,role,status:'active'}]} as Awaited<ReturnType<typeof getSession>>)
  const target={agencyId:AGENCY,keyStaffId:id(15)}
  expect((await readPersonnelDetails(target)).success).toBe(false)
  expect((await savePersonnelDetails(target,{...privateInput(),ssn:'000000000',ssn_action:'replace'})).success).toBe(false)
  expect(encryptSSNWithMetadata).not.toHaveBeenCalled()
})

test('contact private requests reject foreign agencies, multiple target kinds and revoked membership',async()=>{
  actAsOwner()
  expect((await readPersonnelDetails({agencyId:OTHER,keyStaffId:id(15)})).success).toBe(false)
  expect((await readPersonnelDetails({agencyId:AGENCY,keyStaffId:id(15),userProfileId:OWNER})).success).toBe(false)
  await db.query("UPDATE user_agency_roles SET status='inactive' WHERE user_id=$1",[OWNER])
  expect((await readPersonnelDetails({agencyId:AGENCY,keyStaffId:id(15)})).success).toBe(false)
  expect((await savePersonnelDetails({agencyId:AGENCY,keyStaffId:id(15)},privateInput())).success).toBe(false)
})

test('SSN-key failure during credentialed editing is diagnosed safely and rolls back General while ordinary employment can save',async()=>{
  actAsOwner()
  const info=jest.spyOn(console,'info').mockImplementation(()=>{})
  const privateFailure=Object.assign(new SensitiveDataKeyError('KEY_PERMISSION_DENIED'),{
    query:'synthetic-private-query',value:'synthetic-private-key-material',ssn:'000000000',
  })
  jest.mocked(encryptSSNWithMetadata).mockRejectedValue(privateFailure)
  try{
    const input={...personInput(),values:{...personInput().values,firstName:'Changed'},
      personnel:{...privateInput(),ssn:'000000000',ssn_action:'replace' as const}}
    expect(await saveAgencyPerson(input)).toMatchObject({success:false,
      error:'Unable to securely save the SSN. Please try again or contact support.'})
    expect((await db.query('SELECT full_name FROM user_profiles WHERE id=$1',[OWNER])).rows[0]).toEqual({full_name:'Synthetic Owner'})
    expect((await db.query('SELECT id FROM agency_personnel_private')).rows).toHaveLength(0)
    const lines=info.mock.calls.map(([line])=>String(line)).filter(line=>line.startsWith('[database] '))
    expect(lines.some(line=>{
      const data=JSON.parse(line.replace('[database] ',''));return data.stage==='personnel-save-encryption'&&data.codes.includes('KEY_PERMISSION_DENIED')
    })).toBe(true)
    expect(JSON.stringify(lines)).not.toMatch(/000000000|synthetic-private-query|synthetic-private-key-material|owner@example/)
    expect(await saveAgencyPerson({...input,personnel:{...privateInput(),ssn:'',ssn_action:'keep'}})).toEqual({success:true})
    expect(encryptSSNWithMetadata).toHaveBeenCalledTimes(1)
  }finally{info.mockRestore()}
})

test('legacy role saves retain one canonical contact across multiple role slots and refuse a stale cipher target',async()=>{
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,officer_role,officer_roles) VALUES($1,$2,'multi@example.invalid','Synthetic Multi','president',ARRAY['president','secretary'])",[id(1060),AGENCY])
  const saved=await upsertKeyStaffMember(AGENCY,'secretary',{full_legal_name:'Updated Synthetic Multi',email:' MULTI@EXAMPLE.INVALID '},id(1060))
  expect(saved.error).toBeNull();expect(saved.data?.id).toBe(id(1060))
  const owner=await upsertKeyStaffMember(AGENCY,'member_owner',{email:'multi@example.invalid'})
  expect(owner.error).toBeNull();expect(owner.data?.id).toBe(id(1060))
  expect(owner.data?.officer_roles.sort()).toEqual(['member_owner','president','secretary'])
  expect((await upsertKeyStaffMember(AGENCY,'secretary',{ssn_encrypted:'synthetic-envelope'},id(1061))).error).not.toBeNull()
  expect((await db.query("SELECT id FROM agency_key_staff WHERE lower(btrim(email))='multi@example.invalid'")).rows).toEqual([{id:id(1060)}])
})

test('adding and retrying a role preserves all existing person fields, while explicit edits update shared licensing',async()=>{
  actAsOwner()
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,full_legal_name,officer_role,officer_roles,
    is_licensed,license_type,professional_license_number,date_of_birth,date_of_hire,home_address_street,
    ssn_encrypted,ssn_last4,ssn_key_id,telephone,ownership_percentage,employment_type)
    VALUES($1,$2,'licensed@example.invalid','Synthetic Licensed','rn_supervisor',ARRAY[]::text[],
    true,'rn','synthetic-license','1980-01-01','2020-01-01','Synthetic Street',
    'synthetic-existing-envelope','0000','synthetic-existing-key','2025550100','25','full_time')`,[id(1060),AGENCY])
  const readPerson=async()=>{
    const row=(await db.query<Record<string,unknown>>('SELECT * FROM agency_key_staff WHERE id=$1',[id(1060)])).rows[0]
    const {officer_roles: _roles,updated_at: _updated,...fields}=row
    return fields
  }
  const original=await readPerson()
  const defaults={email:' LICENSED@EXAMPLE.INVALID ',full_legal_name:'Different Synthetic',is_licensed:false,
    license_type:'',professional_license_number:'',date_of_birth:'',home_address_street:'',ownership_percentage:''}
  for(let attempt=0;attempt<2;attempt++){
    const result=await saveKeyStaffAdmin(AGENCY,'administrator',defaults)
    expect(result.error).toBeNull()
    expect(result.notice).toContain('personal and licensing details were retained')
    expect(await readPerson()).toEqual(original)
  }
  expect((await db.query('SELECT officer_roles FROM agency_key_staff WHERE id=$1',[id(1060)])).rows[0])
    .toEqual({officer_roles:['administrator','rn_supervisor']})
  expect((await db.query("SELECT id FROM agency_key_staff WHERE lower(btrim(email))='licensed@example.invalid'")).rows).toHaveLength(1)
  const audit=(await db.query<{details:{changed_fields:string[]}}>("SELECT details FROM audit_log WHERE action='ADD_OFFICER_ROLE'")).rows
  expect(audit).toHaveLength(2)
  expect(audit.every(row=>JSON.stringify(row.details.changed_fields)==='["officer_roles"]')).toBe(true)
  expect((await saveKeyStaffAdmin(AGENCY,'administrator',defaults,id(1061))).error).toContain('Person changed')
  expect(await readPerson()).toEqual(original)
  const edited=await saveKeyStaffAdmin(AGENCY,'administrator',{
    email:'licensed@example.invalid',full_legal_name:'Synthetic Licensed',is_licensed:true,
    license_type:'physician',professional_license_number:'synthetic-updated-license',
  },id(1060))
  expect(edited.error).toBeNull();expect(edited.notice).toBeUndefined()
  expect(edited.data).toMatchObject({id:id(1060),is_licensed:true,license_type:'physician',
    professional_license_number:'synthetic-updated-license',officer_roles:['administrator','rn_supervisor']})
  expect((await db.query("SELECT 1 FROM audit_log WHERE action='UPDATE_KEY_STAFF'")).rows).toHaveLength(1)
})

test('role assignment refuses another agency and stale explicit person targets without changing licensing',async()=>{
  actAsOwner()
  expect((await saveKeyStaffAdmin(AGENCY,'invalid-role',{})).error).toBe('Invalid person or officer role.')
  expect((await saveKeyStaffAdmin(AGENCY,'president',{},'invalid-id')).error).toBe('Invalid person or officer role.')
  expect((await saveKeyStaffAdmin(OTHER,'administrator',{email:'owner@example.invalid',is_licensed:false})).error).toBe('Forbidden')
  expect((await upsertKeyStaffMember(AGENCY,'administrator',{email:'owner@example.invalid'},id(9999),'edit-person')).error).not.toBeNull()
  expect((await db.query("SELECT 1 FROM audit_log WHERE action IN ('ADD_OFFICER_ROLE','CREATE_KEY_STAFF')")).rows).toEqual([])
})

test('role assignment rolls back on audit failure and rejects revoked membership',async()=>{
  actAsOwner()
  await db.query(`INSERT INTO agency_key_staff(id,agency_id,email,officer_role,officer_roles,is_licensed,license_type)
    VALUES($1,$2,'audit-role@example.invalid','rn_supervisor',ARRAY['rn_supervisor'],true,'rn')`,[id(1060),AGENCY])
  failAudit=true
  expect((await saveKeyStaffAdmin(AGENCY,'administrator',{email:'audit-role@example.invalid',is_licensed:false})).error).not.toBeNull()
  failAudit=false
  expect((await db.query('SELECT officer_roles,is_licensed,license_type FROM agency_key_staff WHERE id=$1',[id(1060)])).rows[0])
    .toEqual({officer_roles:['rn_supervisor'],is_licensed:true,license_type:'rn'})
  await db.query("UPDATE user_agency_roles SET status='inactive' WHERE user_id=$1",[OWNER])
  expect((await saveKeyStaffAdmin(AGENCY,'administrator',{email:'audit-role@example.invalid'})).error).toBe('Forbidden')
  expect((await db.query("SELECT 1 FROM audit_log WHERE action='ADD_OFFICER_ROLE'")).rows).toEqual([])
})

test('removing the owner responsibility keeps the same person and their remaining officer roles active',async()=>{
  actAsOwner()
  await db.query("INSERT INTO agency_key_staff(id,agency_id,email,officer_role,officer_roles) VALUES($1,$2,'roles@example.invalid','member_owner',ARRAY['member_owner','president','secretary'])",[id(1060),AGENCY])
  expect((await removeKeyStaff(AGENCY,id(1060),'member_owner')).error).toBeNull()
  expect((await db.query('SELECT status,officer_roles FROM agency_key_staff WHERE id=$1',[id(1060)])).rows[0]).toEqual({status:'active',officer_roles:expect.arrayContaining(['president','secretary'])})
  expect((await db.query("SELECT 1 FROM agency_key_staff WHERE id=$1 AND 'member_owner'=ANY(officer_roles)",[id(1060)])).rows).toEqual([])
  expect((await db.query("SELECT 1 FROM audit_log WHERE action='REMOVE_OFFICER_ROLE'")).rows).toHaveLength(1)
})

test('People directory returns bounded stable server pages, filters before pagination and excludes private fields',async()=>{
  actAsOwner()
  await db.exec('DELETE FROM agency_key_staff;DELETE FROM agency_admins;DELETE FROM care_coordinators')
  for(let n=0;n<123;n++) await db.query(`INSERT INTO agency_key_staff(id,agency_id,full_legal_name,email,officer_roles,ssn_encrypted)
    VALUES($1,$2,'Synthetic same',$3,$4,'must-not-project')`,[id(2000+n),AGENCY,`synthetic-${n}@example.invalid`,n%2?['secretary']:['president']])
  const first=await readAgencyPeopleDirectory(AGENCY)
  const second=await readAgencyPeopleDirectory(AGENCY,{page:1})
  const last=await readAgencyPeopleDirectory(AGENCY,{page:99})
  expect(first.rows).toHaveLength(50);expect(first.totalCount).toBe(123)
  expect(second.rows).toHaveLength(50);expect(last.rows).toHaveLength(23);expect(last.page).toBe(2)
  expect(new Set([...first.rows,...second.rows,...last.rows].map(row=>row.rowKey)).size).toBe(123)
  expect(JSON.stringify(first)).not.toContain('must-not-project')
  const filtered=await readAgencyPeopleDirectory(AGENCY,{role:'secretary',sortKey:'email',sortDir:'desc'})
  expect(filtered.totalCount).toBe(61);expect(filtered.rows.every(row=>row.officerRoles.includes('secretary'))).toBe(true)
  expect((await readAgencyPeopleDirectory(AGENCY,{search:'%'})).totalCount).toBe(0)
  expect((await readAgencyPeopleDirectory(AGENCY,{search:'synthetic-122@'})).rows).toHaveLength(1)
  expect((await readAgencyPeopleDirectory(AGENCY,{sortKey:'role'})).rows[0].officerRoles).toEqual(['president'])
})

test('People directory keeps account role/status authoritative, isolates agencies and fails closed on audit errors',async()=>{
  actAsOwner()
  const initial=await readAgencyPeopleDirectory(AGENCY)
  expect(initial.rows.filter(row=>row.userProfileId===OWNER)).toHaveLength(1)
  expect(initial.rows.find(row=>row.userProfileId===OWNER)?.credential).toBe('company_owner')
  await db.query('UPDATE user_profiles SET is_active=false WHERE id=$1',[OWNER])
  await expect(readAgencyPeopleDirectory(AGENCY)).rejects.toThrow()
  await db.query('UPDATE user_profiles SET is_active=true WHERE id=$1',[OWNER])
  await db.exec(`INSERT INTO agencies(id) VALUES('${id(1000)}');INSERT INTO user_profiles(id,email,role,agency_id)
    VALUES('${id(1001)}','foreign-page@example.invalid','company_owner','${id(1000)}');
    INSERT INTO agency_key_staff(id,agency_id,user_profile_id) VALUES('${id(1002)}','${AGENCY}','${id(1001)}')`)
  expect(JSON.stringify(await readAgencyPeopleDirectory(AGENCY))).not.toContain('foreign-page@example.invalid')
  await expect(readAgencyPeopleDirectory(id(1000))).rejects.toThrow('Forbidden')
  failAudit=true
  await expect(readAgencyPeopleDirectory(AGENCY)).rejects.toThrow()
})

test('archived contacts without logins appear only in Inactive with bounded pages, accurate totals and private-field exclusion',async()=>{
  actAsOwner()
  await db.exec('DELETE FROM agency_key_staff;DELETE FROM agency_admins;DELETE FROM care_coordinators')
  for(let n=0;n<123;n++) await db.query(`INSERT INTO agency_key_staff(id,agency_id,full_legal_name,email,officer_roles,status,ssn_encrypted)
    VALUES($1,$2,$3,$4,$5,'inactive','synthetic-private-not-in-directory')`,[id(4000+n),AGENCY,
    'Archived Synthetic '+String(n).padStart(3,'0'),`archived-${n}@example.invalid`,n%2?['secretary']:['president']])
  await db.query("INSERT INTO agency_key_staff(id,agency_id,full_legal_name,email) VALUES($1,$2,'Active Synthetic','active-only@example.invalid')",[id(5000),AGENCY])
  await db.query('INSERT INTO agencies(id) VALUES($1)',[id(6000)])
  await db.query("INSERT INTO agency_key_staff(id,agency_id,full_legal_name,email,status) VALUES($1,$2,'Foreign Archived','foreign-archived@example.invalid','inactive')",[id(6001),id(6000)])
  const active=await readAgencyPeopleDirectory(AGENCY)
  expect(active.totalCount).toBe(1);expect(active.inactiveCount).toBe(123)
  expect(active.rows.map(row=>row.keyStaffId)).toEqual([id(5000)])
  const first=await readAgencyPeopleDirectory(AGENCY,{status:'inactive'})
  const next=await readAgencyPeopleDirectory(AGENCY,{status:'inactive',page:1})
  const last=await readAgencyPeopleDirectory(AGENCY,{status:'inactive',page:99})
  expect(first.totalCount).toBe(123);expect(first.inactiveCount).toBe(123);expect(first.rows).toHaveLength(50)
  expect(first.rows.every(row=>row.status==='inactive'&&row.credential===null&&row.userProfileId===null)).toBe(true)
  expect(next.rows).toHaveLength(50);expect(last.rows).toHaveLength(23);expect(last.page).toBe(2)
  expect(new Set([...first.rows,...next.rows,...last.rows].map(row=>row.rowKey)).size).toBe(123)
  const filtered=await readAgencyPeopleDirectory(AGENCY,{status:'inactive',role:'secretary',credential:'__none__',search:'Archived Synthetic',sortKey:'email',sortDir:'desc'})
  expect(filtered.totalCount).toBe(61);expect(filtered.inactiveCount).toBe(123)
  expect((await readAgencyPeopleDirectory(AGENCY,{status:'inactive',credential:'company_owner'})).totalCount).toBe(0)
  expect(JSON.stringify(first)).not.toContain('synthetic-private-not-in-directory')
  expect(JSON.stringify(first)).not.toContain('foreign-archived@example.invalid')
  expect((await db.query("SELECT status FROM agency_key_staff WHERE id=$1",[id(4000)])).rows[0]).toEqual({status:'inactive'})
  failAudit=true
  await expect(readAgencyPeopleDirectory(AGENCY,{status:'inactive'})).rejects.toThrow('synthetic audit outage')
})

test('archived unlinked contacts do not alter live account identity, credential grouping or login state',async()=>{
  actAsOwner()
  await db.query("UPDATE agency_key_staff SET status='inactive' WHERE id=$1",[id(15)])
  // An inactive historical mirror must not become another active login row.
  await db.query("INSERT INTO agency_key_staff(id,agency_id,user_profile_id,email,status) VALUES($1,$2,$3,'owner@example.invalid','inactive')",[id(7000),AGENCY,OWNER])
  const active=await readAgencyPeopleDirectory(AGENCY)
  expect(active.rows.filter(row=>row.userProfileId===OWNER)).toHaveLength(1)
  expect(active.rows.find(row=>row.userProfileId===OWNER)?.keyStaffId).toBe(id(14))
  const inactive=await readAgencyPeopleDirectory(AGENCY,{status:'inactive'})
  expect(inactive.inactiveCount).toBe(1);expect(inactive.totalCount).toBe(1)
  expect(inactive.rows[0]).toMatchObject({keyStaffId:id(15),credential:null,userProfileId:null,status:'inactive'})
  expect((await db.query('SELECT is_active FROM user_profiles WHERE id=$1',[OWNER])).rows[0]).toEqual({is_active:true})
  expect((await db.query('SELECT status FROM agency_admins WHERE id=$1',[id(10)])).rows[0]).toEqual({status:'active'})
  expect((await db.query('SELECT revoked_at FROM auth_sessions WHERE user_id=$1',[OWNER])).rows[0]).toEqual({revoked_at:null})
})

test('caregiver directory sorts the full scoped result before limiting each server page',async()=>{
  actAsOwner()
  await db.exec('DELETE FROM caregiver_members')
  for(let n=0;n<105;n++)await db.query(`INSERT INTO caregiver_members(id,agency_id,first_name,last_name,email,role,status)
    VALUES($1,$2,$3,'Caregiver',$4,'Caregiver','active')`,[id(3000+n),AGENCY,'Synthetic '+String(n).padStart(3,'0'),`caregiver-${n}@example.invalid`])
  const first=await getStaffMembersByAgencyIdPaginated(AGENCY,{sortKey:'name',sortDir:'asc',page:0,pageSize:50})
  const next=await getStaffMembersByAgencyIdPaginated(AGENCY,{sortKey:'name',sortDir:'asc',page:1,pageSize:50})
  expect(first.error).toBeNull();expect(first.count).toBe(105);expect(first.data).toHaveLength(50)
  expect(first.data[0].first_name).toBe('Synthetic 000');expect(next.data[0].first_name).toBe('Synthetic 050')
  expect(new Set([...first.data,...next.data].map(row=>row.id)).size).toBe(100)
  const invalid=await getStaffMembersByAgencyIdPaginated(AGENCY,{sortKey:'name; DROP TABLE caregiver_members',sortDir:'invalid'})
  expect(invalid.error).toBeNull();expect(invalid.count).toBe(105)
})

test('legacy key-staff edits reject ownership fields while valid own contact edits remain available',async()=>{
  actAsOwner()
  expect((await updateKeyStaffById(AGENCY,id(15),{agency_id:id(1000)} as never)).error).not.toBeNull()
  expect((await updateKeyStaffById(AGENCY,id(15),{full_legal_name:'Updated own contact'})).error).toBeNull()
  expect((await db.query('SELECT agency_id,full_legal_name FROM agency_key_staff WHERE id=$1',[id(15)])).rows[0]).toEqual({agency_id:AGENCY,full_legal_name:'Updated own contact'})
})

test('new key-staff contacts cannot link a foreign account',async()=>{
  actAsOwner()
  await db.exec(`INSERT INTO agencies VALUES('${id(1000)}');INSERT INTO user_profiles(id,email,role,agency_id)
    VALUES('${id(1041)}','foreign@example.invalid','company_owner','${id(1000)}')`)
  expect((await addKeyStaffWithRoles(AGENCY,{officer_roles:['president'],full_legal_name:'Invalid linked contact',user_profile_id:id(1041)})).error).not.toBeNull()
  expect((await db.query('SELECT id FROM agency_key_staff WHERE user_profile_id=$1',[id(1041)])).rows).toEqual([])
})

test('legacy contact deactivation rolls back if its audit cannot be recorded',async()=>{
  actAsOwner();failAudit=true
  expect((await removeKeyStaff(AGENCY,id(15))).error).not.toBeNull()
  expect((await db.query('SELECT status FROM agency_key_staff WHERE id=$1',[id(15)])).rows[0]).toEqual({status:'active'})
})

test('legacy private contact edits use the current database role rather than stale owner claims',async()=>{
  actAsOwner()
  await db.query("UPDATE user_profiles SET role='care_coordinator' WHERE id=$1",[OWNER])
  await db.query("UPDATE user_agency_roles SET role='care_coordinator' WHERE user_id=$1",[OWNER])
  expect((await updateMemberOwner(id(15),AGENCY,{full_legal_name:'Denied'})).error).not.toBeNull()
  expect((await db.query('SELECT full_legal_name FROM agency_key_staff WHERE id=$1',[id(15)])).rows[0]).toEqual({full_legal_name:null})
})

test('legacy global employment cannot be edited through the runtime role', async () => {
  await expect(
    db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE mycaresight_app')
      await tx.query("SELECT set_config('app.current_user_id',$1,true)", [
        OWNER,
      ])
      await tx.query(
        "UPDATE user_profiles SET job_title='Injected' WHERE id=$1",
        [OWNER]
      )
    })
  ).rejects.toMatchObject({ code: '42501' })
})

test('care coordinators cannot change employment in the API or directly in SQL', async () => {
  await db.query(
    "UPDATE user_profiles SET role='care_coordinator',agency_id=$1 WHERE id=$2",
    [AGENCY, OTHER]
  )
  await db.query(
    "INSERT INTO user_agency_roles VALUES($1,$2,'care_coordinator','active')",
    [OTHER, AGENCY]
  )
  jest.mocked(getSession).mockResolvedValue({
    user: { id: OTHER },
    profile: { role: 'care_coordinator', agency_id: AGENCY },
    agencyRoles: [
      { agency_id: AGENCY, role: 'care_coordinator', status: 'active' },
    ],
  } as Awaited<ReturnType<typeof getSession>>)
  expect(
    await savePersonnelDetails(
      { agencyId: AGENCY, userProfileId: OWNER },
      privateInput()
    )
  ).toMatchObject({
    success: false,
    error: expect.stringContaining('employment'),
  })
  await expect(
    db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE mycaresight_app')
      await tx.query("SELECT set_config('app.current_user_id',$1,true)", [
        OTHER,
      ])
      await tx.query(
        "INSERT INTO agency_personnel_private(agency_id,user_id,job_title) VALUES($1,$2,'Injected')",
        [AGENCY, OWNER]
      )
    })
  ).rejects.toMatchObject({ code: '42501' })
})

test('an agency owner can initiate a verified change for another account in the same agency', async () => {
  actAsOwner()
  const target = id(70)
  await db.query(
    "INSERT INTO user_profiles(id,email,role,agency_id,full_name,password_hash) VALUES($1,'teammate@example.invalid','company_owner',$2,'Synthetic Teammate','synthetic-hash')",
    [target, AGENCY]
  )
  await db.query(
    "INSERT INTO user_agency_roles VALUES($1,$2,'company_owner','active')",
    [target, AGENCY]
  )
  await db.query(
    "INSERT INTO agency_admins(id,user_id,agency_id,contact_email) VALUES($1,$2,$3,'teammate@example.invalid')",
    [id(71), target, AGENCY]
  )
  const result = await createEmailChangeRequest({
    userId: target,
    email: 'team-company@example.invalid',
    currentPassword: 'synthetic-correct',
  })
  if (!result.success) throw Error(result.error)
  await recordEmailChangeDelivery(result.id, true)
  expect(
    (await consumeEmailChangeRequest({ token: result.token }, '192.0.2.1'))
      .success
  ).toBe(true)
  expect(
    (await db.query('SELECT email FROM user_profiles WHERE id=$1', [target]))
      .rows[0]
  ).toEqual({ email: 'team-company@example.invalid' })
  expect(
    (await db.query('SELECT 1 FROM auth_sessions WHERE revoked_at IS NULL'))
      .rows
  ).toHaveLength(1)
})

test('coordinator address edits preserve existing employment and restricted fields without an INSERT', async () => {
  actAsOwner()
  const input = { ...privateInput(), birth_date: '1960-01-02' }
  expect(
    (
      await savePersonnelDetails(
        { agencyId: AGENCY, userProfileId: OWNER },
        input
      )
    ).success
  ).toBe(true)
  await db.query(
    "UPDATE user_profiles SET role='care_coordinator',agency_id=$1 WHERE id=$2",
    [AGENCY, OTHER]
  )
  await db.query(
    "INSERT INTO user_agency_roles VALUES($1,$2,'care_coordinator','active')",
    [OTHER, AGENCY]
  )
  jest.mocked(getSession).mockResolvedValue({
    user: { id: OTHER },
    profile: { role: 'care_coordinator', agency_id: AGENCY },
    agencyRoles: [
      { agency_id: AGENCY, role: 'care_coordinator', status: 'active' },
    ],
  } as Awaited<ReturnType<typeof getSession>>)
  expect(
    await savePersonnelDetails(
      { agencyId: AGENCY, userProfileId: OWNER },
      { ...input, home_address_city: 'Synthetic City' }
    )
  ).toMatchObject({ success: true })
  expect(
    (
      await db.query(
        'SELECT birth_date::text,hire_date::text,job_title,home_address_city FROM agency_personnel_private WHERE user_id=$1',
        [OWNER]
      )
    ).rows[0]
  ).toEqual({
    birth_date: '1960-01-02',
    hire_date: '2026-01-02',
    job_title: 'Reviewed title',
    home_address_city: 'Synthetic City',
  })
})
