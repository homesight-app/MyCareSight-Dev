/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { saveAgencyPerson } from '@/lib/repositories/agency-person-editor'
import {
  readPersonnelDetails,
  savePersonnelDetails,
} from '@/lib/repositories/personnel-details'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { getSession } from '@/lib/auth'
import { verifyPassword } from '@/lib/auth/password'
import {
  createEmailChangeRequest,
  recordEmailChangeDelivery,
  consumeEmailChangeRequest,
  changePasswordWithCurrent,
} from '@/lib/repositories/user-email-change'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/ssn-crypto', () => ({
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
          if (failAudit && query.includes('INSERT INTO public.audit_log')) {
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
      begin: async (
        fn: (tx: ReturnType<typeof makeTag>) => Promise<unknown>
      ) => {
        transactionStarts++
        return db.transaction(async (tx) => {
          await tx.exec('SET LOCAL ROLE mycaresight_app')
          return fn(makeTag(() => tx))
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
 CREATE TABLE caregiver_members(id uuid PRIMARY KEY,user_id uuid,agency_id uuid,first_name text,last_name text,phone text,address text,state text,zip_code text,email text,status text,updated_at timestamptz DEFAULT now());
 CREATE TABLE agencies(id uuid PRIMARY KEY);
 CREATE TABLE agency_key_staff(id uuid PRIMARY KEY,user_profile_id uuid,agency_id uuid,full_legal_name text,telephone text,email text,officer_role text NOT NULL DEFAULT '',officer_roles text[] NOT NULL DEFAULT '{}',date_of_birth date,date_of_hire date,ssn_encrypted text,ssn_last4 char(4),ssn_key_id text,home_address_street text,home_address_city text,home_address_state text,home_address_zip text,status text DEFAULT 'active',created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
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
  jest
    .mocked(getSession)
    .mockResolvedValue({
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
