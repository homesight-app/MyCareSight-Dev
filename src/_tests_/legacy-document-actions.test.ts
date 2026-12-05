/** @jest-environment node */
import { uploadLicenseDocumentAction } from '@/app/actions/license-documents'
import {
  uploadCaregiverDocumentsAction,
  deleteCaregiverDocumentAction,
} from '@/app/actions/caregiver-documents'
import { getSession } from '@/lib/auth'
import { authorizeStorageUpload } from '@/lib/storage/authorization'
import { uploadFile, removeFiles } from '@/lib/storage/client'
import { cleanupLicenseUpload } from '@/lib/storage/license-upload-cleanup'
import { insertLicenseDocument } from '@/lib/supabase/query'
import {
  withCaregiverDocumentAccess,
  changeCaregiverDocuments,
} from '@/lib/repositories/caregiver-document-writes'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/db', () => ({
  withUserContext: async (
    _id: unknown,
    _role: unknown,
    _agency: unknown,
    run: () => unknown
  ) => run(),
}))
jest.mock('@/lib/storage/authorization', () => ({
  authorizeStorageUpload: jest.fn(),
  auditStoredObjectAccess: jest.fn(),
}))
jest.mock('@/lib/storage/client', () => ({
  uploadFile: jest.fn(),
  removeFiles: jest.fn(),
}))
jest.mock('@/lib/storage/cleanup-token', () => ({
  createStorageCleanupToken: () => 'synthetic-proof',
}))
jest.mock('@/lib/storage/license-upload-cleanup', () => ({
  cleanupLicenseUpload: jest.fn(),
  LicenseUploadCleanupError: class extends Error {},
}))
jest.mock('@/lib/supabase/query', () => ({ insertLicenseDocument: jest.fn() }))
jest.mock('@/lib/repositories/caregiver-document-writes', () => ({
  withCaregiverDocumentAccess: jest.fn(),
  changeCaregiverDocuments: jest.fn(),
}))
const actor = '83000000-0000-4000-8000-000000000001',
  agency = '83000000-0000-4000-8000-000000000002',
  record = '83000000-0000-4000-8000-000000000003'
const input = () => {
  const data = new FormData()
  data.append(
    'file',
    new File(['synthetic'], 'synthetic.pdf', { type: 'application/pdf' })
  )
  return data
}
beforeEach(() => {
  jest.resetAllMocks()
  jest
    .mocked(getSession)
    .mockResolvedValue({
      user: { id: actor },
      profile: { role: 'admin' },
    } as Awaited<ReturnType<typeof getSession>>)
  jest
    .mocked(authorizeStorageUpload)
    .mockResolvedValue({
      agencyId: agency,
      recordId: record,
      tableName: 'licenses',
      bucket: 'application-documents',
      pathPrefix: record + '/',
    })
  jest.mocked(uploadFile).mockResolvedValue({ path: 'synthetic', error: null })
  jest
    .mocked(insertLicenseDocument)
    .mockResolvedValue({ data: null, error: null })
  jest.mocked(withCaregiverDocumentAccess).mockResolvedValue(undefined)
  jest
    .mocked(changeCaregiverDocuments)
    .mockResolvedValue({ documents: [], removed: undefined })
  jest.mocked(removeFiles).mockResolvedValue({ error: null })
})
test('license upload authorizes the parent before bytes and uses its trusted agency', async () => {
  expect(await uploadLicenseDocumentAction(record, null, input())).toEqual({
    error: null,
  })
  expect(authorizeStorageUpload).toHaveBeenCalledWith(
    'license-document',
    record
  )
  expect(insertLicenseDocument).toHaveBeenCalledWith(
    expect.objectContaining({
      license_id: record,
      document_url: expect.stringMatching(
        new RegExp('^' + record + '/[0-9a-f-]+\\.pdf$')
      ),
    })
  )
  expect(removeFiles).not.toHaveBeenCalled()
  jest.mocked(authorizeStorageUpload).mockResolvedValue(null)
  jest.mocked(uploadFile).mockClear()
  expect(
    (await uploadLicenseDocumentAction(record, agency, input())).error
  ).toBeTruthy()
  expect(uploadFile).not.toHaveBeenCalled()
})
test('license failed/ambiguous metadata commit uses guarded cleanup and never raw removal', async () => {
  jest
    .mocked(insertLicenseDocument)
    .mockResolvedValue({
      data: null,
      error: new Error('synthetic private provider error'),
    })
  jest
    .mocked(cleanupLicenseUpload)
    .mockRejectedValue(new Error('Already attached'))
  const result = await uploadLicenseDocumentAction(record, null, input())
  expect(result.error).toContain('Refresh before retrying')
  expect(result.error).not.toContain('private')
  expect(cleanupLicenseUpload).toHaveBeenCalledWith({
    path: expect.stringMatching(new RegExp('^' + record + '/')),
    cleanupToken: 'synthetic-proof',
  })
  expect(removeFiles).not.toHaveBeenCalled()
})
test('caregiver upload never trusts supplied snapshots and preserves possibly committed bytes', async () => {
  const forged = [
    {
      id: 'foreign',
      name: 'Synthetic',
      path: 'foreign/file.pdf',
      uploaded_at: '2026-12-04',
    },
  ]
  expect(
    (await uploadCaregiverDocumentsAction(record, input(), forged)).error
  ).toBeNull()
  const change = jest.mocked(changeCaregiverDocuments).mock.calls[0][1]
  expect(change).toMatchObject({
    append: [
      expect.objectContaining({
        path: expect.stringMatching(new RegExp('^' + record + '/')),
      }),
    ],
  })
  expect(JSON.stringify(change)).not.toContain('foreign')
  jest
    .mocked(changeCaregiverDocuments)
    .mockRejectedValue(new Error('Ambiguous commit'))
  expect(
    (await uploadCaregiverDocumentsAction(record, input(), [])).error
  ).toContain('Refresh before retrying')
  expect(removeFiles).not.toHaveBeenCalled()
})
test('caregiver deletion waits for the metadata/audit commit and removes only the persisted exact path', async () => {
  const document = {
    id: 'synthetic',
    name: 'Synthetic',
    path: record + '/stored.pdf',
    uploaded_at: '2026-12-04',
  }
  jest
    .mocked(changeCaregiverDocuments)
    .mockRejectedValue(new Error('Audit unavailable'))
  expect(
    (await deleteCaregiverDocumentAction(record, document.path, [])).error
  ).toBeTruthy()
  expect(removeFiles).not.toHaveBeenCalled()
  jest
    .mocked(changeCaregiverDocuments)
    .mockResolvedValue({ documents: [], removed: document })
  expect(
    (await deleteCaregiverDocumentAction(record, document.path, [])).error
  ).toBeNull()
  expect(removeFiles).toHaveBeenCalledWith(
    'staff-member-documents',
    [document.path],
    { strict: true }
  )
})
