/** @jest-environment node */
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@azure/identity', () => ({ DefaultAzureCredential: jest.fn() }))
jest.mock('@azure/storage-blob', () => ({
  BlobServiceClient: jest.fn().mockImplementation(() => ({
    getContainerClient: () => ({ deleteBlob: deletion }),
  })),
}))
jest.mock('@/lib/observability/performance', () => ({
  measureStorageOperation: (_op: unknown, _size: unknown, run: () => unknown) =>
    run(),
}))
const deletion = jest.fn()
let removeFiles: typeof import('@/lib/storage/client').removeFiles
beforeAll(async () => {
  ;({ removeFiles } = await import('@/lib/storage/client'))
})
beforeEach(() => deletion.mockReset())

test('security-sensitive cleanup reports provider failures instead of claiming deletion succeeded', async () => {
  const error = Object.assign(new Error('synthetic provider failure'), {
    statusCode: 403,
  })
  deletion.mockRejectedValue(error)
  expect(
    (
      await removeFiles('application-documents', ['synthetic.pdf'], {
        strict: true,
      })
    ).error
  ).toBe(error)
})
test('strict cleanup remains idempotent for an already missing blob', async () => {
  deletion.mockRejectedValue({ statusCode: 404 })
  expect(
    await removeFiles('application-documents', ['synthetic.pdf'], {
      strict: true,
    })
  ).toEqual({ error: null })
})
