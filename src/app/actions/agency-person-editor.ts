'use server'
import { revalidatePath } from 'next/cache'
import { saveAgencyPerson } from '@/lib/repositories/agency-person-editor'
export async function saveAgencyPersonAction(input: unknown) {
  const result = await saveAgencyPerson(input)
  if (result.success) {
    for (const route of [
      '/pages/admin/users',
      '/pages/agency/user-management',
      '/pages/agency/people',
      '/pages/admin/profile',
      '/pages/agency/profile',
      '/pages/expert/profile',
      '/pages/caregiver/profile',
      '/pages/admin/agencies/[id]',
      '/pages/expert/agencies/[id]',
    ]) {
      try {
        revalidatePath(route, route.includes('[id]') ? 'page' : undefined)
      } catch {
        console.warn('[people] View refresh unavailable')
      }
    }
  }
  return result
}
