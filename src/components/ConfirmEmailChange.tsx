'use client'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import Button from '@/components/ui/PrimaryButton'
import { emailChangeConfirmationSchema } from '@/lib/schemas/email-change'
import { confirmUserEmailChangeAction } from '@/app/actions/user-email-change'

export default function ConfirmEmailChange() {
  const initialized = useRef(false)
  const [token, setToken] = useState<string | null>(null),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(false),
    [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    const value = new URLSearchParams(window.location.hash.slice(1)).get(
      'token'
    )
    window.history.replaceState(null, '', '/pages/auth/confirm-email')
    if (emailChangeConfirmationSchema.safeParse({ token: value }).success)
      setToken(value)
    else
      setError(
        'This confirmation link is invalid. Request a new link from your profile or administrator.'
      )
    setReady(true)
  }, [])
  const confirm = async () => {
    if (!token || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await confirmUserEmailChangeAction({ token })
      if (!result.success) {
        setError(result.error)
        return
      }
      setToken(null)
      setDone(true)
    } catch {
      setError(
        'The outcome is unconfirmed. Try signing in before retrying this link.'
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="mx-auto max-w-md space-y-5 px-6 py-12">
      <h1 className="text-xl font-semibold">Confirm login email</h1>
      {done ? (
        <p role="status">
          Your email has changed. Existing sessions have been signed out. Sign
          in with your new email and existing password.
        </p>
      ) : (
        <>
          <p>
            Confirm that you want to use the address where you received this
            link for MyCareSight sign-in. Your current email remains unchanged
            until you confirm.
          </p>
          <Button
            type="button"
            onClick={() => void confirm()}
            disabled={!ready || !token}
            loading={busy}
          >
            Confirm email change
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
      <Link
        className="block text-primary underline"
        href="/pages/auth/login"
        prefetch={false}
      >
        Return to sign in
      </Link>
    </main>
  )
}
