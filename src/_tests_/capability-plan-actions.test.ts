/** @jest-environment node */
import { createPlan, updatePlan, assignPlanToAgency } from '@/app/actions/feature-plans'
import * as q from '@/lib/supabase/query'
jest.mock('server-only', () => ({}), { virtual: true })
jest.mock('@/lib/auth', () => ({ getSession: jest.fn(async () => ({ user: { id: '91000000-0000-4000-8000-000000000001' }, profile: { role: 'admin' } })) }))
jest.mock('@/db', () => ({ withUserContext: async (_id: string, _role: string, _agency: string, run: () => Promise<unknown>) => run() }))
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }))
jest.mock('@/lib/supabase/query', () => ({ insertFeaturePlan: jest.fn(), updateFeaturePlanById: jest.fn(), getFeaturePlanById: jest.fn(), updateAgencyPlanId: jest.fn(), insertAuditLog: jest.fn() }))
const id = '91000000-0000-4000-8000-000000000001'
test('server create/update reject missing prerequisites before any writes', async () => {
  const input = { name: 'Synthetic', sortOrder: 0, capabilityKeys: ['care_operations' as const] }
  expect((await createPlan(input)).fieldErrors?.capabilityKeys).toBeDefined()
  expect((await updatePlan({ ...input, planId: id })).fieldErrors?.capabilityKeys).toBeDefined()
  expect(q.insertFeaturePlan).not.toHaveBeenCalled()
  expect(q.updateFeaturePlanById).not.toHaveBeenCalled()
})
test('assignment rejects an invalid existing plan before agency or audit writes', async () => {
  jest.mocked(q.getFeaturePlanById).mockResolvedValue({ data: { plan_capabilities: [{ capability_key: 'care_operations' }] }, error: null } as any)
  const result = await assignPlanToAgency(id, id)
  expect(result.success).toBe(false)
  expect(result.error).toContain('missing Client Management')
  expect(q.updateAgencyPlanId).not.toHaveBeenCalled()
  expect(q.insertAuditLog).not.toHaveBeenCalled()
})
