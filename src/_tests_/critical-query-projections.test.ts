/** @jest-environment node */
import { approvedProjection } from '@/lib/database-projection'
import * as users from '@/lib/supabase/query/users'
import * as agencies from '@/lib/supabase/query/agencies'
import * as experts from '@/lib/supabase/query/experts'
import * as cases from '@/lib/supabase/query/cases'
import * as applications from '@/lib/supabase/query/applications'
import * as requirements from '@/lib/supabase/query/license-requirements'
import { getUserProfilesByIds as bridgeProfiles } from '@/app/actions/query-bridge'
import sql from '@/db'
import { execFileSync } from 'node:child_process'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/db', () => {
  const tag = jest.fn((parts: unknown, ...values: unknown[]) =>
    Array.isArray(parts) && Object.hasOwn(parts, 'raw')
      ? Promise.resolve([])
      : { identifiers: parts, values }
  )
  return {
    __esModule: true,
    default: tag,
    withUserContext: async (
      _id: unknown,
      _role: unknown,
      _agency: unknown,
      run: () => unknown
    ) => run(),
  }
})
jest.mock('@/lib/auth', () => ({
  getSession: async () => ({
    user: { id: 'synthetic-actor' },
    profile: { role: 'company_owner', agency_id: 'synthetic-agency' },
  }),
}))
jest.mock('@/lib/supabase/query', () => ({
  getUserProfilesByIds: (...args: unknown[]) =>
    jest
      .requireActual('@/lib/supabase/query/users')
      .getUserProfilesByIds(...args),
}))
jest.mock('@/lib/repositories/manager-scheduling', () => ({}))
jest.mock('@/lib/repositories/application-access', () => ({}))
jest.mock('@/lib/repositories/client-care-plan-access', () => ({}))
jest.mock('@/lib/feature-access', () => ({}))

const id = '98000000-0000-4000-8000-000000000001'
const reads = [
  [
    'profiles',
    (selection: string) => users.getUserProfilesByIds([id], selection),
  ],
  [
    'profile roles',
    (selection: string) => users.getUserProfilesByRole('expert', selection),
  ],
  [
    'caregivers',
    (selection: string) => users.getStaffMembersByUserIds([id], selection),
  ],
  [
    'coordinators',
    (selection: string) => users.getCareCoordinatorsByUserIds([id], selection),
  ],
  [
    'agency administrators',
    (selection: string) => agencies.getClientsByIds([id], selection),
  ],
  [
    'administrator owners',
    (selection: string) =>
      agencies.getClientsByCompanyOwnerIds([id], selection),
  ],
  [
    'experts',
    (selection: string) => experts.getLicensingExpertsByIds([id], selection),
  ],
  ['cases', (selection: string) => cases.getCasesByClientIds([id], selection)],
  [
    'applications',
    (selection: string) =>
      applications.getApplicationsByAssignedExpertIdSelect(id, selection),
  ],
  [
    'license types',
    (selection: string) =>
      requirements.getLicenseTypesOrderedByStateAndName(selection),
  ],
  [
    'active types',
    (selection: string) => requirements.getLicenseTypesActive(selection),
  ],
  [
    'public server action',
    (selection: string) => bridgeProfiles([id], selection),
  ],
] as const
beforeEach(() => jest.clearAllMocks())

test('the installed driver quotes approved SELECT identifiers without opening a socket', () => {
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import postgres from 'postgres';
    import { approvedProjection } from './src/lib/database-projection.ts';
    const sql=postgres({host:'127.0.0.1',user:'synthetic',database:'synthetic',ssl:'require'});
    const parameters=[],types=[];
    const text=sql(approvedProjection('id, full_name','id, full_name')).build('SELECT ',parameters,types,sql.options);
    assert.equal(text,'"id","full_name"');
    assert.deepEqual(parameters,[]);
    assert.throws(()=>approvedProjection('id, (1+1)','id, full_name'));
    await sql.end();
    console.log('approved identifier builder passed');
  `], { cwd: process.cwd(), encoding: 'utf8', env: { NODE_ENV: 'test', SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } })
  expect(output).toContain('approved identifier builder passed')
})

test.each(reads)(
  '%s rejects SQL expressions before building/executing a query',
  async (_label, read) => {
    const result = await read('id, (1 + 1) AS synthetic_expression')
    expect(result.error).toBeTruthy()
    expect(sql).not.toHaveBeenCalled()
  }
)

test.each(reads)(
  '%s preserves approved identifier lists and safe wildcard expansion',
  async (_label, read) => {
    expect((await read('id')).error).toBeNull()
    expect(sql).toHaveBeenCalledWith(['id'])
    expect((await read('*')).error).toBeNull()
    const identifiers = (
      sql as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls.filter(
      (call) =>
        Array.isArray(call[0]) &&
        !Object.hasOwn(call[0], 'raw') &&
        call[0][0] !== id
    )
    expect(
      identifiers.every((call) =>
        (call[0] as string[]).every((column) =>
          /^[a-z][a-z0-9_]*$/.test(column)
        )
      )
    ).toBe(true)
  }
)

test.each([
  'id FROM another_table --',
  'id; DELETE FROM synthetic',
  'id/*comment*/',
  'id::text',
  'id,unknown',
  '',
  'id,id',
  null,
  {},
  ['id'],
  'x'.repeat(2049),
])(
  'projection resolver rejects unsupported input without echoing it (%j)',
  (input) => {
    expect(() => approvedProjection(input, 'id, name')).toThrow(
      'Invalid column selection.'
    )
  }
)
