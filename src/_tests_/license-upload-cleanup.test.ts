/** @jest-environment node */
import {
  removeUploadedLicenseFilesAction,
  uploadLicenseDocumentsForCreationAction,
} from '@/app/actions/license-documents'
import { DELETE } from '@/app/api/storage/upload/route'
import { getSession } from '@/lib/auth'
import {
  authorizeStorageUpload,
  auditStoredObjectAccess,
} from '@/lib/storage/authorization'
import {
  createStorageCleanupToken,
  readStorageCleanupToken,
} from '@/lib/storage/cleanup-token'
import { getFileMetadata, removeFiles, uploadFile } from '@/lib/storage/client'
import {
  licenseDocumentUploadIsAttached,
  lockLicenseDocumentUpload,
} from '@/lib/repositories/license-document-uploads'
import { insertLicenseDocument } from '@/lib/supabase/query/licenses'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/lib/storage/authorization', () => ({
  authorizeStorageUpload: jest.fn(),
  auditStoredObjectAccess: jest.fn(),
}))
jest.mock('@/lib/storage/client', () => ({
  removeFiles: jest.fn(),
  uploadFile: jest.fn(),
  getFileMetadata: jest.fn(),
}))
jest.mock('@/lib/repositories/license-document-uploads', () => ({
  lockLicenseDocumentUpload: jest.fn(),
  licenseDocumentUploadIsAttached: jest.fn(),
}))
jest.mock('@/lib/supabase/query', () => ({}))
jest.mock('@/db', () => {
  const tag = (parts: unknown, ...values: unknown[]) => {
    if (!Array.isArray(parts) || !Object.hasOwn(parts, 'raw'))
      return { values: parts }
    const text = parts.join(' ')
    if (text.includes('INSERT INTO license_documents')) attached = true
    return Promise.resolve(
      text.includes('SELECT id FROM public.licenses') ? [{ id: license }] : []
    )
  }
  return {
    __esModule: true,
    default: tag,
    withUserContext: async (
      _id: unknown,
      _role: unknown,
      _agency: unknown,
      run: () => unknown
    ) => run(),
    withActorContext: async (_id: unknown, run: () => unknown) => run(),
  }
})

const actor = '98000000-0000-4000-8000-000000000001',
  agency = '98000000-0000-4000-8000-000000000002'
const license = '98000000-0000-4000-8000-000000000003'
const prefix = `agency-${agency}/license-uploads/`,
  path = `${prefix}98000000-0000-4000-8000-000000000004.pdf`
let attached = false,
  exists = true
const proof = (overrides = {}, lifetime = 900) => ({
  path,
  cleanupToken: createStorageCleanupToken(
    {
      actorId: actor,
      agencyId: agency,
      bucket: 'application-documents',
      recordId: agency,
      tableName: 'agencies',
      path,
      ...overrides,
    },
    lifetime
  ),
})
const request = (upload: unknown) =>
  new Request('https://app.example.test/api/storage/upload', {
    method: 'DELETE',
    body: JSON.stringify(upload),
  })

beforeEach(() => {
  jest.clearAllMocks()
  attached = false
  exists = true
  process.env.AUTH_SECRET = 'synthetic-license-upload-test-key'
  jest
    .mocked(getSession)
    .mockResolvedValue({
      user: { id: actor },
      profile: { role: 'admin', agency_id: null },
    } as Awaited<ReturnType<typeof getSession>>)
  jest
    .mocked(authorizeStorageUpload)
    .mockResolvedValue({
      agencyId: agency,
      recordId: agency,
      tableName: 'agencies',
      bucket: 'application-documents',
      pathPrefix: prefix,
    })
  jest
    .mocked(licenseDocumentUploadIsAttached)
    .mockImplementation(async () => attached)
  jest.mocked(removeFiles).mockImplementation(async () => {
    exists = false
    return { error: null }
  })
  jest.mocked(uploadFile).mockResolvedValue({ path, error: null })
  jest
    .mocked(getFileMetadata)
    .mockImplementation(async () =>
      exists ? { contentLength: 3, contentType: 'application/pdf' } : null
    )
  jest.mocked(auditStoredObjectAccess).mockResolvedValue(undefined)
})

test('legacy raw path input and unauthenticated calls never reach storage', async () => {
  expect((await removeUploadedLicenseFilesAction([path])).error).toBeTruthy()
  jest.mocked(getSession).mockResolvedValue(null)
  expect(await removeUploadedLicenseFilesAction([proof()])).toEqual({
    error: 'Not authenticated',
  })
  expect((await DELETE(request(proof()))).status).toBe(401)
  expect(removeFiles).not.toHaveBeenCalled()
})

test.each([
  () => ({ ...proof(), cleanupToken: proof().cleanupToken + 'tampered' }),
  () => proof({}, -1),
  () => proof({ actorId: license }),
  () => proof({ agencyId: license }),
  () => proof({ bucket: 'agency-documents' }),
  () => proof({ path: 'another/synthetic.pdf' }),
  () => proof({ tableName: 'applications' }),
])(
  'rejects an invalid/expired/foreign proof before deletion',
  async (input) => {
    expect(
      (await removeUploadedLicenseFilesAction([input()])).error
    ).toBeTruthy()
    expect(removeFiles).not.toHaveBeenCalled()
  }
)

test('current authorization is checked again; revoked access cannot use an old valid ticket', async () => {
  jest.mocked(authorizeStorageUpload).mockResolvedValue(null)
  expect((await removeUploadedLicenseFilesAction([proof()])).error).toBeTruthy()
  expect((await DELETE(request(proof()))).status).toBe(404)
  expect(removeFiles).not.toHaveBeenCalled()
})

test('an own uncommitted upload is audited and deleted through the shared guard', async () => {
  expect(await removeUploadedLicenseFilesAction([proof()])).toEqual({
    error: null,
  })
  expect(lockLicenseDocumentUpload).toHaveBeenCalledWith(path)
  expect(removeFiles).toHaveBeenCalledWith('application-documents', [path], {
    strict: true,
  })
  expect(auditStoredObjectAccess).toHaveBeenCalledWith(
    actor,
    expect.objectContaining({ agencyId: agency }),
    'DELETE'
  )
})

test('a committed document cannot be removed by either entry point', async () => {
  const saved = await insertLicenseDocument({
    license_id: license,
    document_url: path,
    document_name: 'Synthetic document',
  })
  expect(saved.error).toBeNull()
  expect(attached).toBe(true)
  expect((await removeUploadedLicenseFilesAction([proof()])).error).toMatch(
    /already attached/
  )
  expect((await DELETE(request(proof()))).status).toBe(409)
  expect(removeFiles).not.toHaveBeenCalled()
})

test('cleanup winning the object lock prevents a later metadata commit to missing bytes', async () => {
  expect(await removeUploadedLicenseFilesAction([proof()])).toEqual({
    error: null,
  })
  const saved = await insertLicenseDocument({
    license_id: license,
    document_url: path,
    document_name: 'Synthetic document',
  })
  expect(saved.error?.message).toMatch(/Upload is unavailable/)
  expect(attached).toBe(false)
})

test.each([
  ['legacy single-file action', `license-${license}/1790000000000-synthetic.pdf`, false],
  ['existing-license upload route', `${license}/98000000-0000-4000-8000-000000000005.pdf`, true],
  ['agency creation batch', path, true],
] as const)('%s retains the existing metadata payload and optional expiry', async (_label, documentPath, needsMetadata) => {
  const result = await insertLicenseDocument({
    license_id: license,
    document_url: documentPath,
    document_name: 'Synthetic document',
    document_type: null,
    expiry_date: '2027-12-01',
  })
  expect(result.error).toBeNull()
  expect(attached).toBe(true)
  expect(lockLicenseDocumentUpload).toHaveBeenCalledWith(documentPath)
  expect(getFileMetadata).toHaveBeenCalledTimes(needsMetadata ? 1 : 0)
})

test.each([
  `license-${agency}/1790000000000-synthetic.pdf`,
  `${agency}/98000000-0000-4000-8000-000000000005.pdf`,
  'certifications/another-owner/synthetic.pdf',
  'arbitrary/synthetic.pdf',
])('metadata cannot attach a different license or an unsupported key (%s)', async documentPath => {
  const result = await insertLicenseDocument({
    license_id: license,
    document_url: documentPath,
    document_name: 'Synthetic document',
  })
  expect(result.error).toBeTruthy()
  expect(attached).toBe(false)
  expect(getFileMetadata).not.toHaveBeenCalled()
})

test('storage/audit failures are returned without provider paths or raw errors', async () => {
  jest
    .mocked(removeFiles)
    .mockResolvedValue({ error: new Error('synthetic-private-provider-url') })
  expect(await removeUploadedLicenseFilesAction([proof()])).toEqual({
    error: 'File cleanup failed',
  })
  jest
    .mocked(auditStoredObjectAccess)
    .mockRejectedValue(new Error('synthetic-private-audit'))
  jest.mocked(removeFiles).mockClear()
  expect(await removeUploadedLicenseFilesAction([proof()])).toEqual({
    error: 'File cleanup failed',
  })
  expect(removeFiles).not.toHaveBeenCalled()
})

test('document commit rejects foreign scope, missing auth and unexpected fields without a metadata insert', async () => {
  const input = {
    license_id: license,
    document_url: path,
    document_name: 'Synthetic document',
  }
  jest.mocked(authorizeStorageUpload).mockResolvedValue(null)
  expect((await insertLicenseDocument(input)).error?.message).toBe(
    'Document not authorized.'
  )
  expect(attached).toBe(false)
  jest.mocked(getSession).mockResolvedValue(null)
  expect((await insertLicenseDocument(input)).error).toBeTruthy()
  expect(
    (await insertLicenseDocument({ ...input, agency_id: agency })).error
      ?.message
  ).toBe('Invalid license document.')
  expect(attached).toBe(false)
})

test('a ticket for an existing license also cannot delete a committed upload through the generic route', async () => {
  const licensePath = `${license}/98000000-0000-4000-8000-000000000005.pdf`
  jest
    .mocked(authorizeStorageUpload)
    .mockResolvedValue({
      agencyId: agency,
      recordId: license,
      tableName: 'licenses',
      bucket: 'application-documents',
      pathPrefix: `${license}/`,
    })
  const upload = {
    path: licensePath,
    cleanupToken: createStorageCleanupToken({
      actorId: actor,
      agencyId: agency,
      bucket: 'application-documents',
      recordId: license,
      tableName: 'licenses',
      path: licensePath,
    }),
  }
  attached = true
  expect((await DELETE(request(upload))).status).toBe(409)
  expect(removeFiles).not.toHaveBeenCalled()
})

test.each([
  `https://synthetic.blob.core.windows.net/application-documents/${path}`,
  `https://synthetic.supabase.co/storage/v1/object/public/application-documents/${path}`,
  `alias/storage/v1/object/public/application-documents/${path}`,
  `./${path}`,
  `../${path}`,
])('a URL or legacy alias cannot bypass the canonical metadata lock (%s)', async reference => {
  expect((await insertLicenseDocument({ license_id: license, document_url: reference, document_name: 'Synthetic document' })).error?.message).toBe('Invalid license document.')
  expect(attached).toBe(false)
  expect(lockLicenseDocumentUpload).not.toHaveBeenCalled()
})

test('creation uploads authorize the agency and return expiring actor-bound cleanup proofs', async () => {
  const form = new FormData()
  form.append(
    'file',
    new File(['pdf'], 'synthetic.pdf', { type: 'application/pdf' })
  )
  const result = await uploadLicenseDocumentsForCreationAction(agency, form)
  expect(result.error).toBeNull()
  expect(authorizeStorageUpload).toHaveBeenCalledWith(
    'license-creation-document',
    agency
  )
  expect(readStorageCleanupToken(result.data![0].cleanupToken)).toMatchObject({
    actorId: actor,
    agencyId: agency,
    path: result.data![0].url,
  })
  jest.mocked(authorizeStorageUpload).mockResolvedValue(null)
  jest.mocked(uploadFile).mockClear()
  expect(
    (await uploadLicenseDocumentsForCreationAction(agency, form)).error
  ).toBeTruthy()
  expect(uploadFile).not.toHaveBeenCalled()
})
