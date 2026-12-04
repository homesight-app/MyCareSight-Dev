'use server'
import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { getAuthOrigin } from '@/lib/auth/url'
import { classifyDatabaseFailure } from '@/lib/observability/database-diagnostics'
import { sendEmailChangeConfirmation, sendEmailChangeNotice } from '@/lib/email'
import {
  createEmailChangeRequest,
  recordEmailChangeDelivery,
  consumeEmailChangeRequest,
} from '@/lib/repositories/user-email-change'

export async function requestUserEmailChangeAction(input: unknown) {
  let stage = 'origin'
  try {
    const origin = getAuthOrigin()
    stage = 'request-transaction'
    const request = await createEmailChangeRequest(input)
    if (!request.success) return request
    const link = new URL('/pages/auth/confirm-email', origin)
    link.hash = 'token=' + encodeURIComponent(request.token)
    stage = 'confirmation-delivery'
    const sent = await sendEmailChangeConfirmation(
      request.email,
      link.toString()
    )
    stage = 'delivery-record'
    await recordEmailChangeDelivery(request.id, sent.success)
    return sent.success
      ? { success: true as const }
      : {
          success: false as const,
          error:
            'Unable to send confirmation. Your current login email is unchanged. Try again later.',
        }
  } catch (error) {
    console.warn('[auth] Email change unavailable', {
      stage,
      ...classifyDatabaseFailure(error),
    })
    return {
      success: false as const,
      error:
        'Unable to request this email change. Your current login email is unchanged. Refresh before retrying.',
    }
  }
}

export async function confirmUserEmailChangeAction(input: unknown) {
  let result: Awaited<ReturnType<typeof consumeEmailChangeRequest>>
  try {
    const requestHeaders = await headers()
    const ip =
      requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      requestHeaders.get('x-real-ip') ||
      null
    result = await consumeEmailChangeRequest(input, ip)
  } catch (error) {
    console.warn('[auth] Email change unavailable', {
      stage: 'confirmation',
      ...classifyDatabaseFailure(error),
    })
    return {
      success: false as const,
      error:
        'Unable to confirm the email change. The outcome is unconfirmed; try signing in before retrying this link.',
    }
  }
  if (!result.success) return result
  // Identity already committed. A notification or cache failure must not report
  // that it rolled back or invite an unsafe automatic retry.
  try {
    await sendEmailChangeNotice(result.oldEmail)
  } catch {
    console.warn('[auth] Email change notice unavailable')
  }
  for (const route of [
    '/pages/admin/users',
    '/pages/admin/profile',
    '/pages/agency/profile',
    '/pages/caregiver/profile',
    '/pages/expert/profile',
    '/pages/auth/profile',
  ]) {
    try {
      revalidatePath(route)
    } catch {
      console.warn('[auth] Email change view refresh unavailable')
    }
  }
  return { success: true as const }
}
