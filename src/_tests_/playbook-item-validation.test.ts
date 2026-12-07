/** @jest-environment node */
import { updatePlaybookItem } from '@/app/actions/playbooks'
import { getSession } from '@/lib/auth'
import * as query from '@/lib/supabase/query'

jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }))
jest.mock('@/db', () => ({ __esModule: true, default: jest.fn(), withUserContext: jest.fn() }))
jest.mock('@/lib/supabase/query', () => ({ updatePlaybookItem: jest.fn(), insertAuditLog: jest.fn() }))
jest.mock('@/lib/storage/client', () => ({}))
jest.mock('@/lib/storage', () => ({ STORAGE_BUCKET: {} }))
jest.mock('@/lib/storage/server', () => ({}))
jest.mock('@/lib/repositories/application-access', () => ({}))
jest.mock('@/lib/repositories/internal-note-reads', () => ({}))
jest.mock('@/lib/repositories/internal-note-writes', () => ({}))

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(getSession).mockResolvedValue({ user: { id: 'synthetic-user' }, profile: { role: 'admin' } } as never)
  jest.mocked(query.updatePlaybookItem).mockResolvedValue({ data: null, error: null })
  jest.mocked(query.insertAuditLog).mockResolvedValue({ data: null, error: null } as never)
})
test('authentication is checked before validating or updating an item', async () => {
  jest.mocked(getSession).mockResolvedValue(null)
  expect(await updatePlaybookItem('synthetic-item', { name: '' })).toEqual({ error: 'Not authenticated' })
  expect(query.updatePlaybookItem).not.toHaveBeenCalled()
})
test('invalid fields return shared inline errors before a write', async () => {
  const result = await updatePlaybookItem('synthetic-item', { name: ' ', estimated_days: -1 })
  expect(result.fieldErrors).toMatchObject({ name: ['Name is required'], estimated_days: expect.any(Array) })
  expect(query.updatePlaybookItem).not.toHaveBeenCalled()
  expect(query.insertAuditLog).not.toHaveBeenCalled()
})
test('valid partial edits use normalized values and retain the existing metadata-only audit', async () => {
  expect(await updatePlaybookItem('synthetic-item', { name: ' Synthetic step ', estimated_days: 0 })).toEqual({ error: null })
  expect(query.updatePlaybookItem).toHaveBeenCalledWith('synthetic-item', { name: 'Synthetic step', estimated_days: 0 })
  expect(query.insertAuditLog).toHaveBeenCalledWith(expect.objectContaining({ details: { fields_updated: ['name', 'estimated_days'] } }))
})
