/** @jest-environment node */
import { listClientDocumentsAction } from '@/app/actions/client-documents'
import { readClientDocumentPage } from '@/lib/repositories/client-documents'
import { CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE } from '@/lib/client-documents'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/repositories/client-documents', () => ({
  readClientDocumentPage: jest.fn(), commitClientDocument: jest.fn(),
  removeClientDocument: jest.fn(), discardUnattachedIncident: jest.fn(),
}))

let log: jest.SpyInstance
beforeEach(() => { jest.resetAllMocks(); log = jest.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => log.mockRestore())

test('a missing relation reports an incomplete database update without exposing SQL or private metadata', async () => {
  jest.mocked(readClientDocumentPage).mockRejectedValueOnce({ code: '42P01', message: 'Synthetic private provider context' })
  expect(await listClientDocumentsAction({})).toEqual({ success: false, error: CLIENT_DOCUMENT_DATABASE_UPDATE_MESSAGE })
  expect(log).toHaveBeenCalledWith('[storage] Read failed', { stage: 'document-list', code: '42P01' })
})

test('permission errors retain the access failure without being misclassified as missing migration', async () => {
  jest.mocked(readClientDocumentPage).mockRejectedValueOnce({ code: '42501', message: 'Synthetic private provider context' })
  expect(await listClientDocumentsAction({})).toEqual({ success: false, error: 'Unable to load documents. Check your access and try again.' })
  expect(log).toHaveBeenCalledWith('[storage] Read failed', { stage: 'document-list', code: '42501' })
})

test('successful pages retain the bounded repository result', async () => {
  const data = { rows: [], totalCount: 0, types: [] }
  jest.mocked(readClientDocumentPage).mockResolvedValueOnce(data)
  expect(await listClientDocumentsAction({})).toEqual({ success: true, data })
  expect(log).not.toHaveBeenCalled()
})
