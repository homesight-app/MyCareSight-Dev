'use server'
import { readAdminAgencyDetail } from '@/lib/repositories/admin-agency-detail'
import type { AdminAgencyDetailRequest } from '@/lib/schemas/admin-agency-detail'
export async function getAdminAgencyDetail(input: AdminAgencyDetailRequest) {
  try {
    return { data: await readAdminAgencyDetail(input), error: null }
  } catch {
    return {
      data: null,
      error:
        'Unable to load this agency section. Try again; if it persists, contact support.',
    }
  }
}
