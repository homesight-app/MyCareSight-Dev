/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { getSession } from '@/lib/auth'
import {
  readPipelineReport,
  readRevenueReport,
  readLeadSummary,
} from '@/lib/repositories/lead-report-reads'
import { readCaregiverDirectory } from '@/lib/repositories/caregiver-directory'
import { changeCaregiverDocuments } from '@/lib/repositories/caregiver-document-writes'
import {
  updateUserProfile,
  updateUserProfileById,
} from '@/lib/supabase/query/users'
import { reportDatabaseDiagnostic } from '@/lib/observability/database-diagnostics'
import { readAdminAgencyDetail } from '@/lib/repositories/admin-agency-detail'
import { readFileSync } from 'node:fs'
import { createLicenseForAgency } from '@/app/actions/licenses'
import {
  removeLicenseDocumentMetadata,
  cleanupDetachedLicenseDocument,
} from '@/lib/repositories/license-document-writes'
import { removeFiles } from '@/lib/storage/client'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/storage/client', () => ({
  getFileMetadata: jest.fn(async () => ({ contentLength: 100 })),
  removeFiles: jest.fn(async () => ({ error: null })),
  normalizeBlobPath: (bucket: string, path: string) =>
    path.includes('/storage/v1/object/')
      ? path.split('/object/public/' + bucket + '/')[1]
      : path,
}))
jest.mock('@/lib/feature-access', () => ({
  assertAgencyCapability: jest.fn(async () => {}),
}))
jest.mock('@/app/actions/configuration-values', () => ({
  getConfigurationValues: jest.fn(),
}))
let db: PGlite,
  executor: Pick<PGlite, 'query'>,
  inTransaction = false,
  failAudit = false,
  queries = 0
jest.mock('@/db', () => {
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (!Array.isArray(strings)) return { record: strings, keys: values }
    const fragment = {
      strings,
      values,
      then(
        resolve: (value: unknown[]) => unknown,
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
              'record' in value &&
              'keys' in value
            ) {
              const insertion = value as {
                record: Record<string, unknown>
                keys: string[]
              }
              const keys = insertion.keys.length
                ? insertion.keys
                : Object.keys(insertion.record)
              if (keys.some((key) => !/^[a-z_]+$/.test(key)))
                throw new Error('Invalid synthetic identifier')
              const placeholders = keys.map((key) => {
                params.push(insertion.record[key])
                return '$' + params.length
              })
              return (
                text +
                chunk +
                '(' +
                keys.map((key) => '"' + key + '"').join(',') +
                ') VALUES(' +
                placeholders.join(',') +
                ')'
              )
            }
            if (
              value &&
              typeof value === 'object' &&
              'strings' in value &&
              'values' in value
            )
              return text + chunk + compile(value as typeof part)
            params.push(value)
            return text + chunk + '$' + params.length
          }, '')
        const query = compile(fragment)
        queries++
        if (failAudit && query.includes('INSERT INTO public.audit_log'))
          return Promise.reject(new Error('synthetic audit outage')).then(
            resolve,
            reject
          )
        return executor
          .query(query, params)
          .then((result) => result.rows)
          .then(resolve, reject)
      },
    }
    return fragment
  }
  return {
    __esModule: true,
    default: Object.assign(sql, { json: (value: unknown) => JSON.stringify(value) }),
    withActorContext: async (_id: string, run: () => Promise<unknown>) => {
      if (inTransaction) return run()
      return db.transaction(async (tx) => {
        executor = tx
        inTransaction = true
        try {
          return await run()
        } finally {
          inTransaction = false
          executor = db
        }
      })
    },
  }
})
const user = '82000000-0000-4000-8000-000000000001',
  agency = '82000000-0000-4000-8000-000000000002',
  caregiver = '82000000-0000-4000-8000-000000000003'
beforeAll(async () => {
  db = new PGlite()
  executor = db
}, 60000)
afterAll(async () => {
  await db.close()
})
beforeEach(async () => {
  failAudit = false
  queries = 0
  await db.exec(`DROP SCHEMA public CASCADE;CREATE SCHEMA public;
    CREATE TABLE user_profiles(id uuid,role text,agency_id uuid,is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid,agency_id uuid,role text,status text);
    CREATE TABLE audit_log(agency_id uuid,table_name text,record_id uuid,action text,performed_by_user_id uuid,details jsonb);
    INSERT INTO user_profiles VALUES('${user}','admin','${agency}',true);
    INSERT INTO user_agency_roles VALUES('${user}','${agency}','company_owner','active');
    CREATE TABLE leads(id uuid,agency_id uuid,lead_type text,stage text,status text,price numeric,retainer_paid_date date,
      retainer_amount numeric,installments integer,installment_amount numeric,contact_first_name text,contact_last_name text,
      company_name text,service_type text,signed_date date,created_at timestamptz);
    INSERT INTO leads SELECT md5(i::text)::uuid,'${agency}','agency',CASE WHEN i%2=0 THEN 'signed' ELSE 'lost' END,
      CASE WHEN i%3=0 THEN 'archived' ELSE 'active' END,100,'2026-12-01',20,2,10,'Synthetic','Deal',NULL,NULL,'2026-12-01','2026-12-01T12:00:00Z'
      FROM generate_series(1,1200) i;
    INSERT INTO leads(id,lead_type,stage,price,created_at) VALUES(md5('patient')::uuid,'patient','signed',999999,'2026-12-01T12:00:00Z');
    CREATE TABLE caregiver_members(id uuid,agency_id uuid,user_id uuid,first_name text,last_name text,email text,phone text,role text,job_title text,status text,documents jsonb);
    INSERT INTO caregiver_members SELECT md5(('caregiver'||i)::text)::uuid,'${agency}',NULL,'Synthetic',i::text,'synthetic@example.invalid',NULL,'caregiver',NULL,'active','[]'
      FROM generate_series(1,1200) i;
    INSERT INTO caregiver_members(id,agency_id,documents,status) VALUES('${caregiver}','${agency}','[]','inactive');
  `)
  jest.mocked(getSession).mockResolvedValue({
    user: { id: user },
    profile: { role: 'admin', agency_id: agency },
  } as Awaited<ReturnType<typeof getSession>>)
})
test('pipeline and revenue totals include all 1,200 agency leads and archived rows; details stay bounded', async () => {
  const pipeline = await readPipelineReport()
  expect(pipeline).toMatchObject({
    totalLeads: 1200,
    totalPipelineValue: 120000,
    totalSignedValue: 60000,
    winRate: 50,
  })
  const first = await readRevenueReport(0),
    next = await readRevenueReport(1)
  expect(first).toMatchObject({
    totalDeals: 600,
    totalContractValue: 60000,
    retainerCollected: 12000,
    installmentRevenue: 12000,
    projectedRemaining: 36000,
  })
  expect(first.signedDeals).toHaveLength(50)
  expect(next.signedDeals).toHaveLength(50)
  expect(
    new Set([...first.signedDeals, ...next.signedDeals].map((row) => row.id))
      .size
  ).toBe(100)
})
test('summary uses complete aggregate scope and bounded chart buckets without transferring raw leads', async () => {
  const start = '2026-12-01T00:00:00.000Z',
    end = '2026-12-02T00:00:00.000Z'
  expect(
    await readLeadSummary({
      start,
      end,
      buckets: [{ start, end, label: 'Day' }],
    })
  ).toMatchObject({
    total: 1200,
    won: 600,
    lost: 600,
    archivedLeads: 400,
    bars: [{ label: 'Day', count: 1200 }],
  })
  await expect(
    readLeadSummary({
      start,
      end,
      buckets: Array(8).fill({ start, end, label: 'Day' }),
    })
  ).rejects.toThrow()
})
test('reports reject inactive/non-admin users and fail closed when their audit cannot commit', async () => {
  await db.exec("UPDATE user_profiles SET role='company_owner'")
  await expect(readPipelineReport()).rejects.toThrow()
  await db.exec("UPDATE user_profiles SET role='admin',is_active=false")
  await expect(readRevenueReport()).rejects.toThrow()
  await db.exec('UPDATE user_profiles SET is_active=true')
  failAudit = true
  await expect(readRevenueReport()).rejects.toThrow('Unable to load lead report. Please try again.')
  expect((await db.query('SELECT * FROM audit_log')).rows).toHaveLength(0)
})
test('caregiver page bounds, full count, literal search and stable ties survive page changes', async () => {
  const first = await readCaregiverDirectory(agency, { search: 'Synthetic' }),
    next = await readCaregiverDirectory(agency, {
      page: 1,
      search: 'Synthetic',
    })
  expect(first).toMatchObject({
    totalCount: 1200,
    inactiveCount: 1,
    pageSize: 50,
  })
  expect(first.rows).toHaveLength(50)
  expect(next.rows).toHaveLength(50)
  expect(new Set([...first.rows, ...next.rows].map((row) => row.id)).size).toBe(
    100
  )
  expect(
    (await readCaregiverDirectory(agency, { search: '%' })).totalCount
  ).toBe(0)
  await db.exec(
    "UPDATE user_profiles SET role='company_owner';UPDATE user_agency_roles SET status='pending'"
  )
  await expect(readCaregiverDirectory(agency)).rejects.toThrow()
})
test('caregiver document updates preserve existing additions and roll back on required audit failure', async () => {
  const document = {
    id: 'synthetic',
    name: 'Synthetic file',
    path: caregiver + '/synthetic.pdf',
    uploaded_at: '2026-12-04T00:00:00Z',
    size: 100,
  }
  await changeCaregiverDocuments(caregiver, { append: [document] })
  failAudit = true
  await expect(
    changeCaregiverDocuments(caregiver, { remove: document.path })
  ).rejects.toThrow()
  expect(
    (
      await db.query<{ documents: unknown[] }>(
        'SELECT documents FROM caregiver_members WHERE id=$1',
        [caregiver]
      )
    ).rows[0].documents
  ).toEqual([document])
  failAudit = false
  expect(
    (await changeCaregiverDocuments(caregiver, { remove: document.path }))
      .documents
  ).toEqual([])
  const audits = (
    await db.query<{ details: unknown }>('SELECT details FROM audit_log')
  ).rows
  expect(JSON.stringify(audits)).not.toContain(document.path)
  expect(JSON.stringify(audits)).not.toContain(document.name)
})
test('retired arbitrary profile writes never execute SQL, including runtime field injection', async () => {
  const before = queries
  expect((await updateUserProfile(user, { role: 'admin' })).error).toBeTruthy()
  expect(
    (
      await updateUserProfileById(user, {
        is_active: true,
        email: 'synthetic@example.invalid',
      })
    ).error
  ).toBeTruthy()
  expect(queries).toBe(before)
})
test('fixed database diagnostics omit raw content and arbitrary codes', () => {
  const log = jest.spyOn(console, 'info').mockImplementation(() => {})
  reportDatabaseDiagnostic('query-bridge', 'failed', {
    code: 'ETIMEDOUT',
    message: 'synthetic private SQL',
    query: 'private value',
    cause: { code: 'private-code' },
  })
  const output = String(log.mock.calls[0][0])
  expect(output).toContain('ETIMEDOUT')
  expect(output).not.toMatch(/private|SQL/)
  log.mockRestore()
})

test('admin agency tables are independently bounded and preserve global counts/progress without child payloads', async () => {
  await db.exec(`CREATE TABLE agencies(id uuid PRIMARY KEY);INSERT INTO agencies VALUES('${agency}');
    CREATE TABLE configuration_values(id uuid PRIMARY KEY,name text);
    CREATE TABLE licenses(id uuid PRIMARY KEY,agency_id uuid,license_name text,license_number text,state text,status text,
      activated_date date,first_issued_date date,expiry_date date,renewal_due_date date,issuing_body text,previous_version_id uuid,category_id uuid,created_at timestamptz);
    INSERT INTO licenses(id,agency_id,license_name,status) SELECT md5(('license'||i)::text)::uuid,'${agency}','Synthetic license','active' FROM generate_series(1,121)i;
    CREATE TABLE applications(id uuid PRIMARY KEY,agency_id uuid,application_name text,state text,status text,assigned_expert_id uuid,created_at timestamptz);
    INSERT INTO applications SELECT md5(('application'||i)::text)::uuid,'${agency}','Synthetic program','FL','in_progress',NULL,'2026-12-01' FROM generate_series(1,101)i;
    CREATE TABLE application_playbook_items(id uuid,application_id uuid,status text);
    INSERT INTO application_playbook_items SELECT md5((a.id||s.status)::text)::uuid,a.id,s.status
      FROM applications a CROSS JOIN (VALUES('approved'),('not_applicable'))s(status);
    ALTER TABLE leads ADD COLUMN converted_agency_id uuid;ALTER TABLE leads ADD COLUMN converted_at timestamptz;ALTER TABLE leads ADD COLUMN source text;
    UPDATE leads SET converted_agency_id='${agency}',converted_at='2026-12-01' WHERE lead_type='agency';
  `)
  const first = await readAdminAgencyDetail({
      agencyId: agency,
      surface: 'licenses',
    }),
    next = await readAdminAgencyDetail({
      agencyId: agency,
      surface: 'licenses',
      page: 1,
    })
  expect(first.licenseTotal).toBe(121)
  expect(first.licenses).toHaveLength(50)
  expect(first.licenseStats?.active).toBe(121)
  expect(
    new Set([...first.licenses!, ...next.licenses!].map((row) => row.id)).size
  ).toBe(100)
  expect(first.programs).toBeUndefined()
  expect(first.licenses![0].license_documents).toBeUndefined()
  const programs = await readAdminAgencyDetail({
    agencyId: agency,
    surface: 'programs',
    sortKey: 'progress',
    sortDir: 'desc',
  })
  expect(programs.programTotal).toBe(101)
  expect(programs.programs).toHaveLength(50)
  expect(programs.programs![0]).toMatchObject({
    application_playbook_items: [],
    progress_summary: { total: 2, approved: 1, notApplicable: 1 },
  })
  const defaultPage=await readAdminAgencyDetail({agencyId:agency,surface:'programs'})
  const nextPage=await readAdminAgencyDetail({agencyId:agency,surface:'programs',page:1})
  expect(defaultPage.programs).toHaveLength(50)
  expect(new Set([...defaultPage.programs!,...nextPage.programs!].map(row=>row.id)).size).toBe(100)
  expect(defaultPage.programs![0].progress_summary).toEqual({total:2,approved:1,notApplicable:1})
  const [nullable]=(await db.query<{id:string}>('SELECT id FROM applications ORDER BY id LIMIT 1')).rows
  await db.query('INSERT INTO application_playbook_items VALUES(gen_random_uuid(),$1,NULL)',[nullable.id])
  const sorted=await readAdminAgencyDetail({agencyId:agency,surface:'programs',sortKey:'progress',sortDir:'asc'})
  expect(sorted.programs![0]).toMatchObject({id:nullable.id,progress_summary:{total:3,approved:1,notApplicable:1}})
  const leads = await readAdminAgencyDetail({
    agencyId: agency,
    surface: 'leads',
  })
  expect(leads.agencyLeads).toHaveLength(50)
  expect(leads.leadFinancials).toMatchObject({
    totalDeals: 1200,
    totalValue: 120000,
    signedValue: 120000,
  })
  expect(
    (
      await readAdminAgencyDetail({
        agencyId: agency,
        surface: 'licenses',
        search: 'missing',
      })
    ).licenseTotal
  ).toBe(0)
  await db.exec("UPDATE user_profiles SET role='expert'")
  await expect(
    readAdminAgencyDetail({ agencyId: agency, surface: 'licenses' })
  ).rejects.toThrow()
})

test('managed 056 builds valid non-unique read indexes and leaves data unchanged', async () => {
  const indexDb = new PGlite()
  try {
    await indexDb.exec(`CREATE ROLE mycaresight_schema_owner;GRANT CREATE,USAGE ON SCHEMA public TO mycaresight_schema_owner;
      SET ROLE mycaresight_schema_owner;
      CREATE TABLE leads(id uuid,lead_type text,created_at timestamptz,signed_date date,stage text,converted_agency_id uuid);
      CREATE TABLE caregiver_members(id uuid,agency_id uuid,status text);`)
    await indexDb.transaction(async (tx) => {
      await tx.exec(
        readFileSync(
          'scripts/migrations/056-high-priority-read-indexes.sql',
          'utf8'
        )
      )
    })
    expect(
      (
        await indexDb.query(
          readFileSync(
            'scripts/migrations/056-verify-high-priority-read-indexes.sql',
            'utf8'
          )
        )
      ).rows
    ).toEqual([{ isolated_owner: true, read_indexes_valid: true }])
    await indexDb.exec('DROP INDEX leads_report_signed_idx')
    expect(
      (
        await indexDb.query<{ read_indexes_valid: boolean }>(
          readFileSync(
            'scripts/migrations/056-verify-high-priority-read-indexes.sql',
            'utf8'
          )
        )
      ).rows[0].read_indexes_valid
    ).toBe(false)
  } finally {
    await indexDb.close()
  }
})

test('agency certification, attachments and required audits commit or roll back together', async () => {
  await db.exec(`CREATE TABLE licenses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agency_id uuid,company_owner_id uuid,
    state text,license_name text,license_number text,status text,activated_date date,expiry_date date,renewal_due_date date,
    created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),issuing_body text,first_issued_date date,previous_version_id uuid,category_id uuid,subcategory_id uuid);
    CREATE TABLE license_documents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),license_id uuid,document_name text,document_url text,document_type text);`)
  const input = {
    agencyId: agency,
    license_name: 'Synthetic certification',
    activated_date: '2026-12-01',
    expiry_date: '2027-12-01',
    documents: [
      {
        url:
          'agency-' +
          agency +
          '/license-uploads/82000000-0000-4000-8000-000000000004.pdf',
        name: 'Synthetic document',
        type: null,
      },
    ],
  }
  const log = jest.spyOn(console, 'info').mockImplementation(() => {})
  failAudit = true
  expect((await createLicenseForAgency(input)).error).toBeTruthy()
  expect((await db.query('SELECT * FROM licenses')).rows).toHaveLength(0)
  expect((await db.query('SELECT * FROM license_documents')).rows).toHaveLength(
    0
  )
  failAudit = false
  expect((await createLicenseForAgency(input)).error).toBeNull()
  expect((await db.query('SELECT * FROM licenses')).rows).toHaveLength(1)
  expect((await db.query('SELECT * FROM license_documents')).rows).toHaveLength(
    1
  )
  const audits = JSON.stringify(
    (await db.query('SELECT details FROM audit_log')).rows
  )
  expect(audits).not.toContain('Synthetic')
  expect(audits).not.toContain('.pdf')
  const [document] = (
    await db.query<{ id: string }>('SELECT id FROM license_documents')
  ).rows
  failAudit = true
  await expect(
    removeLicenseDocumentMetadata(document.id, agency)
  ).rejects.toThrow()
  expect((await db.query('SELECT * FROM license_documents')).rows).toHaveLength(
    1
  )
  failAudit = false
  const removed = await removeLicenseDocumentMetadata(document.id, agency)
  const legacy =
    'https://legacy.example.invalid/storage/v1/object/public/application-documents/' +
    removed.path
  await db.query(
    'INSERT INTO license_documents(license_id,document_url) VALUES($1,$2)',
    [removed.licenseId, legacy]
  )
  jest.mocked(removeFiles).mockClear()
  await cleanupDetachedLicenseDocument(agency, removed)
  expect(removeFiles).not.toHaveBeenCalled()
  const [alias] = (
    await db.query<{ id: string }>('SELECT id FROM license_documents')
  ).rows
  const removedAlias = await removeLicenseDocumentMetadata(alias.id, agency)
  await cleanupDetachedLicenseDocument(agency, removedAlias)
  expect(removeFiles).toHaveBeenCalledWith(
    'application-documents',
    [removed.path],
    { strict: true }
  )
  log.mockRestore()
})
