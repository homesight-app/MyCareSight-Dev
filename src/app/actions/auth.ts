'use server'

import { signOut, resetPassword, updatePassword } from '@/lib/auth'
import { auth } from '@/auth'
import { changePasswordWithCurrent } from '@/lib/repositories/user-email-change'
import { currentPasswordChangeSchema } from '@/lib/schemas/user'

export { signOut }

/** Triggers a password reset email with a time-limited token link. */
export async function sendPasswordResetAction(
  email: string
): Promise<{ error: string | null }> {
  return resetPassword(email)
}

/** Validates a one-time reset token and writes a new Argon2id hash. */
export async function updatePasswordWithTokenAction(
  token: string,
  newPassword: string
): Promise<{ error: string | null }> {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
    return { error: 'Invalid or expired reset link.' }
  if (
    !currentPasswordChangeSchema.shape.newPassword.safeParse(newPassword)
      .success
  )
    return { error: 'Password must be between 8 and 256 characters.' }
  try {
    return await updatePassword(newPassword, token)
  } catch {
    console.warn('[auth] Password reset unavailable')
    return { error: 'Unable to reset password. Try again later.' }
  }
}

/**
 * Verifies the current password then updates to the new one.
 * Used by the authenticated change-password page and ChangePasswordModal.
 */
export async function changePasswordAction(
  currentPassword: string,
  newPassword: string
): Promise<{ error: string | null }> {
  try {
    const result = await changePasswordWithCurrent(currentPassword, newPassword)
    return { error: result.success ? null : result.error }
  } catch {
    console.warn('[auth] Password change unavailable')
    return {
      error: 'Unable to change password. Try signing in before retrying.',
    }
  }
}

/** Retired session-only shortcut: stale clients must use current-password verification. */
export async function updateCurrentUserPasswordAction(
  newPassword: string
): Promise<{ error: string | null }> {
  void newPassword
  return {
    error:
      'Your current password is required. Refresh and use Change Password.',
  }
}

/** Retired unverified shortcut: all email changes use the confirmation workflow. */
export async function updateUserEmailAction(
  email: string
): Promise<{ error: string | null }> {
  const session = await auth()
  if (!session?.user?.id) return { error: 'Not authenticated.' }

  void email
  return {
    error:
      'Email changes now require confirmation. Refresh and use Change login email.',
  }
}
