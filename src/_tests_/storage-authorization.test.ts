/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite'
import { getSession } from '@/lib/auth'
import { findAgencyDocumentUpload, lockAgencyDocumentUpload } from '@/lib/repositories/agency-documents'
import {
  auditStoredObjectAccess,
  authorizeStoredObject,
  authorizeClientDocument,
  authorizeStorageUpload,
  STORAGE_BUCKET,
} from '@/lib/storage/authorization'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/feature-access',()=>({assertAgencyCapability:jest.fn()}))

let db: PGlite

jest.mock('@/db', () => {
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const fragment = {
      strings,
      values,
      then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
        const params: unknown[] = []
        const compile = (part: { strings: readonly string[]; values: unknown[] }): string =>
          part.strings.reduce((text, chunk, index) => {
            if (index === part.values.length) return text + chunk
            const value = part.values[index]
            if (value && typeof value === 'object' && 'strings' in value && 'values' in value) {
              return text + chunk + compile(value as typeof part)
            }
            params.push(value)
            return text + chunk + '$' + params.length
          }, '')
        return db.query(compile(fragment), params).then(result => result.rows).then(resolve, reject)
      },
    }
    return fragment
  }
  return { __esModule: true, default: tag }
})

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
const OWNER = id(1), OTHER = id(2), ADMIN = id(3), STAFF = id(4), AGENCY = id(10), OTHER_AGENCY = id(11)
const APP = id(20), APP_DOC = id(21), PATIENT = id(30), INCIDENT = id(31), TEMPLATE = id(40)
const CAREGIVER = id(50), LICENSE = id(60), REQUIREMENT = id(70), PLAYBOOK = id(71)
const LEAD = id(80), LEAD_DOCUMENT = id(81), AGENCY_DOCUMENT = id(82)

function login(userId: string) {
  jest.mocked(getSession).mockResolvedValue({ user: { id: userId } } as Awaited<ReturnType<typeof getSession>>)
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE TABLE user_profiles(id uuid PRIMARY KEY, role text, is_active boolean);
    CREATE TABLE user_agency_roles(user_id uuid, agency_id uuid, role text, status text);
    CREATE TABLE caregiver_members(id uuid PRIMARY KEY, agency_id uuid, user_id uuid, status text, documents jsonb DEFAULT '[]');
    CREATE TABLE applications(id uuid PRIMARY KEY, agency_id uuid, assigned_expert_id uuid, company_owner_id uuid, caregiver_member_id uuid);
    CREATE TABLE application_documents(id uuid PRIMARY KEY, application_id uuid, document_url text);
    -- Matches both approved source/target schema artifacts: licenses has no caregiver_member_id.
    CREATE TABLE licenses(id uuid PRIMARY KEY, agency_id uuid, company_owner_id uuid);
    CREATE TABLE license_documents(id uuid PRIMARY KEY, license_id uuid, document_url text);
    CREATE TABLE caregiver_credentials(id uuid PRIMARY KEY, agency_id uuid, caregiver_member_id uuid, user_id uuid, document_url text);
    CREATE TABLE patients(id uuid PRIMARY KEY, agency_id uuid, documents jsonb);
    CREATE TABLE client_document_files(id uuid PRIMARY KEY,agency_id uuid,patient_id uuid,storage_bucket text,storage_path text,file_name text,removed_at timestamptz);
    CREATE TABLE patient_incidents(id uuid PRIMARY KEY, patient_id uuid, file_path text, file_name text);
    CREATE TABLE license_requirement_templates(id uuid PRIMARY KEY, file_url text);
    CREATE TABLE playbook_templates(id uuid PRIMARY KEY, file_url text);
    CREATE TABLE license_requirements(id uuid PRIMARY KEY);
    CREATE TABLE playbooks(id uuid PRIMARY KEY);
    CREATE TABLE leads(id uuid PRIMARY KEY, agency_id uuid);
    CREATE TABLE agencies(id uuid PRIMARY KEY);
    CREATE TABLE lead_documents(id uuid PRIMARY KEY, lead_id uuid, file_url text, file_name text, document_name text);
    CREATE TABLE agency_documents(id uuid PRIMARY KEY, agency_id uuid, file_url text, file_name text, document_name text, document_type text, created_at timestamptz DEFAULT now());
    CREATE TABLE audit_log(
      id uuid DEFAULT gen_random_uuid(), agency_id uuid, table_name text, record_id uuid,
      action text, performed_by_user_id uuid, details jsonb
    );
  `)
}, 60000)

beforeEach(async () => {
  await db.exec(`
    TRUNCATE client_document_files,audit_log, agency_documents, agencies, lead_documents, leads, playbooks, license_requirements, playbook_templates, license_requirement_templates, patient_incidents,
      patients, caregiver_credentials, license_documents, licenses, application_documents,
      applications, caregiver_members, user_agency_roles, user_profiles;
  `)
  await db.query(`INSERT INTO user_profiles VALUES ($1,'company_owner',true),($2,'company_owner',true),($3,'admin',true),($4,'staff_member',true)`, [OWNER, OTHER, ADMIN, STAFF])
  await db.query(`INSERT INTO user_agency_roles VALUES ($1,$3,'company_owner','active'),($2,$4,'company_owner','active')`, [OWNER, OTHER, AGENCY, OTHER_AGENCY])
  await db.query(`INSERT INTO applications VALUES ($1,$2,NULL,$3,NULL)`, [APP, AGENCY, OWNER])
  await db.query(`INSERT INTO application_documents VALUES ($1,$2,'applications/synthetic.pdf')`, [APP_DOC, APP])
  await db.query(`INSERT INTO patients VALUES ($1,$2,$3::jsonb)`, [PATIENT, AGENCY, JSON.stringify([{ path: 'patients/synthetic.pdf' }])])
  await db.query(`INSERT INTO patient_incidents(id,patient_id,file_path) VALUES ($1,$2,NULL)`, [INCIDENT, PATIENT])
  await db.query(`INSERT INTO caregiver_members(id,agency_id,user_id,status) VALUES ($1,$2,$3,'active')`, [CAREGIVER, AGENCY, STAFF])
  await db.query(`INSERT INTO licenses VALUES ($1,$2,$3)`, [LICENSE, AGENCY, OWNER])
  await db.query(`INSERT INTO license_requirement_templates VALUES ($1,'templates/synthetic.pdf')`, [TEMPLATE])
  await db.query(`INSERT INTO license_requirements VALUES ($1)`, [REQUIREMENT])
  await db.query(`INSERT INTO playbooks VALUES ($1)`, [PLAYBOOK])
  await db.query(`INSERT INTO leads VALUES ($1,$2)`, [LEAD, AGENCY])
  await db.query(`INSERT INTO agencies VALUES ($1),($2)`, [AGENCY, OTHER_AGENCY])
  await db.query(`INSERT INTO lead_documents VALUES ($1,$2,'${LEAD}/synthetic.pdf','Original Lead File.pdf','Lead document')`, [LEAD_DOCUMENT, LEAD])
  await db.query(`INSERT INTO agency_documents(id,agency_id,file_url,file_name,document_name) VALUES ($1,$2,'${AGENCY}/synthetic.pdf','Original Agency File.pdf','Agency document')`, [AGENCY_DOCUMENT, AGENCY])
  login(OWNER)
})

test('scopes agency uploads to active managers and platform staff, denying foreign, revoked and caregiver access', async () => {
  expect(await authorizeStorageUpload('agency-document', AGENCY)).toMatchObject({
    agencyId: AGENCY, recordId: AGENCY, tableName: 'agencies', bucket: 'agency-documents', pathPrefix: `${AGENCY}/`,
  })
  expect(await authorizeStorageUpload('agency-document', OTHER_AGENCY)).toBeNull()
  await db.query(`UPDATE user_profiles SET role='care_coordinator' WHERE id=$1`, [OWNER])
  await db.query(`UPDATE user_agency_roles SET role='care_coordinator' WHERE user_id=$1`, [OWNER])
  expect(await authorizeStorageUpload('agency-document', AGENCY)).not.toBeNull()
  await db.exec(`UPDATE user_agency_roles SET status='pending'`)
  expect(await authorizeStorageUpload('agency-document', AGENCY)).toBeNull()
  login(STAFF)
  expect(await authorizeStorageUpload('agency-document', AGENCY)).toBeNull()
  login(ADMIN)
  expect(await authorizeStorageUpload('agency-document', AGENCY)).not.toBeNull()
  await db.query(`UPDATE user_profiles SET role='expert' WHERE id=$1`, [ADMIN])
  expect(await authorizeStorageUpload('agency-document', AGENCY)).not.toBeNull()
  await db.query(`UPDATE user_profiles SET is_active=false WHERE id=$1`, [ADMIN])
  expect(await authorizeStorageUpload('agency-document', AGENCY)).toBeNull()
})

test('an active platform expert can download an agency document they are allowed to upload', async () => {
  await db.query(`UPDATE user_profiles SET role='expert' WHERE id=$1`, [ADMIN])
  login(ADMIN)
  expect(await authorizeStorageUpload('agency-document', AGENCY)).not.toBeNull()
  expect(await authorizeStoredObject(STORAGE_BUCKET.AGENCY, `${AGENCY}/synthetic.pdf`)).not.toBeNull()
})

test('pre-creation license uploads require an active platform actor and an existing agency', async () => {
  expect(await authorizeStorageUpload('license-creation-document', AGENCY)).toBeNull()
  login(STAFF)
  expect(await authorizeStorageUpload('license-creation-document', AGENCY)).toBeNull()
  login(ADMIN)
  expect(await authorizeStorageUpload('license-creation-document', AGENCY)).toMatchObject({
    agencyId: AGENCY, recordId: AGENCY, tableName: 'agencies', bucket: 'application-documents',
    pathPrefix: `agency-${AGENCY}/license-uploads/`,
  })
  expect(await authorizeStorageUpload('license-creation-document', id(999))).toBeNull()
  await db.query(`UPDATE user_profiles SET is_active=false WHERE id=$1`, [ADMIN])
  expect(await authorizeStorageUpload('license-creation-document', AGENCY)).toBeNull()
})

test('the upload repository locks and reads one exact agency/object without leaking a different agency record', async () => {
  await db.exec('BEGIN')
  try {
    await lockAgencyDocumentUpload(`${AGENCY}/synthetic.pdf`)
    expect(await findAgencyDocumentUpload(AGENCY, `${AGENCY}/synthetic.pdf`)).toMatchObject({
      id: AGENCY_DOCUMENT, document_name: 'Agency document', file_name: 'Original Agency File.pdf', created_at: expect.any(String),
    })
    expect(await findAgencyDocumentUpload(OTHER_AGENCY, `${AGENCY}/synthetic.pdf`)).toBeNull()
    expect(await findAgencyDocumentUpload(AGENCY, `${AGENCY}/missing.pdf`)).toBeNull()
  } finally { await db.exec('ROLLBACK') }
})

afterAll(async () => { await db.close() })

test('document IDs resolve only safe registered paths for active authorized members', async () => {
  const documentId = id(90)
  await db.query(`INSERT INTO client_document_files VALUES ($1,$2,$3,'patient-documents','patients/synthetic.pdf','Synthetic.pdf',NULL)`, [documentId, AGENCY, PATIENT])
  expect(await authorizeClientDocument(documentId)).toMatchObject({ recordId: documentId, path: 'patients/synthetic.pdf' })
  login(OTHER)
  expect(await authorizeClientDocument(documentId)).toBeNull()
  login(OWNER)
  await db.query(`UPDATE user_agency_roles SET status='inactive' WHERE user_id=$1`, [OWNER])
  expect(await authorizeClientDocument(documentId)).toBeNull()
  await db.query(`UPDATE user_agency_roles SET status='active' WHERE user_id=$1`, [OWNER])
  await db.query(`UPDATE client_document_files SET storage_path='../unsafe.pdf' WHERE id=$1`, [documentId])
  expect(await authorizeClientDocument(documentId)).toBeNull()
  expect(await authorizeClientDocument('not-a-document-id')).toBeNull()
})

test('denied storage access retains only operation and identifier audit evidence', async () => {
  await auditStoredObjectAccess(OWNER, { agencyId: AGENCY, recordId: id(90), tableName: 'client_document_files' }, 'ACCESS_DENIED')
  const result = await db.query(`SELECT action,details FROM audit_log WHERE performed_by_user_id=$1`, [OWNER])
  expect(result.rows).toEqual([{ action: 'ACCESS_DENIED', details: { operation: 'ACCESS_DENIED' } }])
})

test('authorizes an exact application document for its owner and platform admin', async () => {
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'applications/synthetic.pdf')).toEqual({
    agencyId: AGENCY,
    recordId: APP,
    tableName: 'application_documents',
  })
  login(ADMIN)
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'applications/synthetic.pdf')).not.toBeNull()
})

test('denies cross-agency, unregistered, traversal, and inactive-membership paths', async () => {
  login(OTHER)
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'applications/synthetic.pdf')).toBeNull()
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'applications/missing.pdf')).toBeNull()
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, '../synthetic.pdf')).toBeNull()

  login(OWNER)
  await db.query(`UPDATE user_agency_roles SET status='inactive' WHERE user_id=$1`, [OWNER])
  expect(await authorizeStoredObject(STORAGE_BUCKET.PATIENT, 'patients/synthetic.pdf')).toBeNull()
})

test('authorizes an agency-scoped patient JSON document and an active reference template', async () => {
  expect(await authorizeStoredObject(STORAGE_BUCKET.PATIENT, 'patients/synthetic.pdf')).toEqual({
    agencyId: AGENCY,
    recordId: PATIENT,
    tableName: 'patients',
  })
  login(OTHER)
  expect(await authorizeStoredObject(STORAGE_BUCKET.LICENSE_TEMPLATES, 'templates/synthetic.pdf')).toEqual({
    agencyId: null,
    recordId: TEMPLATE,
    tableName: 'license_requirement_templates',
  })
})

test('writes identifier-only signing evidence without storing the object path', async () => {
  const object = await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'applications/synthetic.pdf')
  expect(object).not.toBeNull()
  await auditStoredObjectAccess(OWNER, object!, 'SIGNED_URL')
  const result = await db.query<{ details: unknown }>('SELECT details FROM audit_log')
  expect(result.rows).toHaveLength(1)
  expect(result.rows[0].details).toEqual({ operation: 'SIGNED_URL' })
  expect(JSON.stringify(result.rows[0])).not.toContain('synthetic.pdf')
})

test.each(['DOWNLOAD', 'METADATA'] as const)('writes identifier-only %s evidence as a read without storing the object path', async operation => {
  const object = await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'applications/synthetic.pdf')
  expect(object).not.toBeNull()
  await auditStoredObjectAccess(OWNER, object!, operation)
  const result = await db.query<{ action: string; details: unknown }>('SELECT action, details FROM audit_log')
  expect(result.rows).toEqual([{ action: 'READ', details: { operation } }])
  expect(JSON.stringify(result.rows[0])).not.toContain('synthetic.pdf')
})

test('generates server-owned upload scopes and denies cross-agency resources', async () => {
  expect(await authorizeStorageUpload('patient-document', PATIENT)).toMatchObject({
    bucket: STORAGE_BUCKET.PATIENT,
    pathPrefix: `${PATIENT}/`,
    recordId: PATIENT,
    tableName: 'patients',
  })
  expect(await authorizeStorageUpload('application-document', APP)).toMatchObject({
    bucket: STORAGE_BUCKET.APPLICATION,
    pathPrefix: `${APP}/`,
    recordId: APP,
  })
  expect(await authorizeStorageUpload('patient-incident', INCIDENT)).toMatchObject({
    bucket: STORAGE_BUCKET.PATIENT,
    pathPrefix: `${PATIENT}/incidents/${INCIDENT}_`,
    recordId: INCIDENT,
  })
  expect(await authorizeStorageUpload('lead-document', LEAD)).toMatchObject({
    bucket: STORAGE_BUCKET.LEAD,
    pathPrefix: `${LEAD}/`,
    recordId: LEAD,
    tableName: 'leads',
  })
  expect(await authorizeStoredObject(STORAGE_BUCKET.LEAD, `${LEAD}/synthetic.pdf`)).toMatchObject({
    agencyId: AGENCY,
    recordId: LEAD_DOCUMENT,
    tableName: 'lead_documents',
    downloadFileName: 'Original Lead File.pdf',
  })
  expect(await authorizeStoredObject(STORAGE_BUCKET.AGENCY, `${AGENCY}/synthetic.pdf`)).toMatchObject({
    agencyId: AGENCY,
    recordId: AGENCY_DOCUMENT,
    tableName: 'agency_documents',
    downloadFileName: 'Original Agency File.pdf',
  })

  login(OTHER)
  expect(await authorizeStorageUpload('patient-document', PATIENT)).toBeNull()
  expect(await authorizeStorageUpload('application-document', APP)).toBeNull()
  expect(await authorizeStorageUpload('patient-incident', INCIDENT)).toBeNull()
  expect(await authorizeStorageUpload('lead-document', LEAD)).toBeNull()
  expect(await authorizeStoredObject(STORAGE_BUCKET.LEAD, `${LEAD}/synthetic.pdf`)).toBeNull()
  expect(await authorizeStoredObject(STORAGE_BUCKET.AGENCY, `${AGENCY}/synthetic.pdf`)).toBeNull()

  await db.query(`INSERT INTO user_agency_roles VALUES ($1,$2,'staff_member','active')`, [STAFF, AGENCY])
  login(STAFF)
  expect(await authorizeStorageUpload('patient-document', PATIENT)).toBeNull()
})

test('allows own caregiver certification upload without inventing a caregiver link on agency licenses', async () => {
  login(STAFF)
  expect(await authorizeStorageUpload('caregiver-certification', null)).toMatchObject({
    agencyId: AGENCY,
    recordId: CAREGIVER,
    pathPrefix: `certifications/${STAFF}/`,
  })
  expect(await authorizeStorageUpload('license-document', LICENSE)).toBeNull()

  await db.query(`UPDATE caregiver_members SET status='inactive' WHERE id=$1`, [CAREGIVER])
  expect(await authorizeStorageUpload('caregiver-certification', null)).toBeNull()
  expect(await authorizeStorageUpload('license-document', LICENSE)).toBeNull()
})

test('authorizes license documents against the actual schema and denies unrelated users', async () => {
  await db.query(`INSERT INTO license_documents VALUES ($1,$2,$3)`, [id(61), LICENSE, 'licenses/synthetic.pdf'])
  const expected = { agencyId: AGENCY, recordId: LICENSE, tableName: 'license_documents' }
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'licenses/synthetic.pdf')).toEqual(expected)
  login(ADMIN)
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'licenses/synthetic.pdf')).toEqual(expected)
  expect(await authorizeStorageUpload('license-document', LICENSE)).toMatchObject({ recordId: LICENSE })
  login(OTHER)
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'licenses/synthetic.pdf')).toBeNull()
  expect(await authorizeStorageUpload('license-document', LICENSE)).toBeNull()
  login(OWNER)
  await db.query(`UPDATE user_profiles SET is_active=false WHERE id=$1`, [OWNER])
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'licenses/synthetic.pdf')).toBeNull()
})

test('reaches own caregiver credential documents after the agency-license lookup', async () => {
  await db.query(`INSERT INTO caregiver_credentials VALUES ($1,$2,$3,$4,$5)`,
    [id(62), AGENCY, CAREGIVER, STAFF, 'credentials/synthetic.pdf'])
  login(STAFF)
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'credentials/synthetic.pdf')).toMatchObject({
    recordId: id(62), tableName: 'caregiver_credentials',
  })
  login(OTHER)
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'credentials/synthetic.pdf')).toBeNull()
})

test('retains active agency membership access to license documents and rejects revoked membership', async () => {
  await db.query(`INSERT INTO license_documents VALUES ($1,$2,$3)`, [id(61), LICENSE, 'licenses/synthetic.pdf'])
  await db.query(`INSERT INTO user_agency_roles VALUES ($1,$2,'company_owner','active')`, [OTHER, AGENCY])
  login(OTHER)
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'licenses/synthetic.pdf')).toMatchObject({
    recordId: LICENSE, agencyId: AGENCY,
  })
  expect(await authorizeStorageUpload('license-document', LICENSE)).toMatchObject({ recordId: LICENSE })
  await db.query(`UPDATE user_agency_roles SET status='inactive' WHERE user_id=$1 AND agency_id=$2`, [OTHER, AGENCY])
  expect(await authorizeStoredObject(STORAGE_BUCKET.APPLICATION, 'licenses/synthetic.pdf')).toBeNull()
  expect(await authorizeStorageUpload('license-document', LICENSE)).toBeNull()
})

test('limits reference-template uploads to platform admins', async () => {
  expect(await authorizeStorageUpload('license-requirement-template', REQUIREMENT)).toBeNull()
  login(ADMIN)
  expect(await authorizeStorageUpload('license-requirement-template', REQUIREMENT)).toMatchObject({
    bucket: STORAGE_BUCKET.LICENSE_TEMPLATES,
    pathPrefix: `${REQUIREMENT}/`,
  })
  expect(await authorizeStorageUpload('playbook-template', PLAYBOOK)).toMatchObject({
    bucket: STORAGE_BUCKET.LICENSE_TEMPLATES,
    pathPrefix: `playbooks/${PLAYBOOK}/`,
  })
})


test.each(['null', JSON.stringify('legacy-encoded-value'), '{}'])('incident reads do not fail on unrelated non-array JSON: %s', async documents => {
  await db.query('UPDATE patients SET documents=$1::jsonb WHERE id=$2', [documents, PATIENT])
  await db.query('UPDATE patient_incidents SET file_path=$1,file_name=$2 WHERE id=$3', ['synthetic/incident.pdf','Synthetic incident.pdf', INCIDENT])
  expect(await authorizeStoredObject(STORAGE_BUCKET.PATIENT,'synthetic/incident.pdf')).toEqual({recordId:INCIDENT,agencyId:AGENCY,tableName:'patient_incidents',downloadFileName:'Synthetic incident.pdf'})
  expect(await authorizeStoredObject(STORAGE_BUCKET.PATIENT,'synthetic/missing.pdf')).toBeNull()
  login(OTHER)
  expect(await authorizeStoredObject(STORAGE_BUCKET.PATIENT,'synthetic/incident.pdf')).toBeNull()
})
