import type { UserRole } from '@/types/auth'

/** Keep archived employment attributes out of the self-service client payload. */
export function personalProfileView(
  profile:
    | {
        full_name?: string | null
        role?: UserRole
        email?: string | null
        phone?: string | null
      }
    | null
    | undefined
) {
  if (!profile) return null
  return {
    full_name: profile.full_name,
    role: profile.role,
    email: profile.email,
    phone: profile.phone,
  }
}
