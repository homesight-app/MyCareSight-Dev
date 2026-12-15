/** @jest-environment node */
import sql from '@/db'
import { updateRepresentative, deleteRepresentative } from '@/lib/supabase/query/patients-representatives'

jest.mock('@/db', () => ({ __esModule: true, default: jest.fn() }))
const id = '67000000-0000-4000-8000-000000000001'
const mockSql = sql as unknown as jest.Mock

beforeEach(() => { jest.clearAllMocks() })

test.each(['update', 'delete'])('a denied or missing representative %s cannot report success', async operation => {
  mockSql.mockResolvedValue([])
  const result = operation === 'update'
    ? await updateRepresentative(id, { name: 'Synthetic' })
    : await deleteRepresentative(id)
  expect(result).toMatchObject({ data: null, error: { message: 'Representative not found or not authorized.' } })
})

test.each(['update', 'delete'])('a confirmed representative %s preserves the existing public result shape', async operation => {
  mockSql.mockResolvedValue([{ id }])
  const result = operation === 'update'
    ? await updateRepresentative(id, { name: 'Synthetic' })
    : await deleteRepresentative(id)
  expect(result).toEqual({ data: null, error: null })
})
