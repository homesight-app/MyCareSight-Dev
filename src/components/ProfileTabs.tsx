'use client'

import { useState } from 'react'
import { Save } from 'lucide-react'
import Button from '@/components/ui/PrimaryButton'
import SectionCard from '@/components/ui/SectionCard'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  personalInfoSchema,
  type PersonalInfoFormData,
} from '@/lib/schemas/profile'
import { useRouter } from 'next/navigation'
import { UserRole } from '@/types/auth'
import { updatePersonalProfile } from '@/app/actions/users'
import EmailChangeForm from '@/components/EmailChangeForm'
import PhoneInput from '@/components/ui/PhoneInput'

interface ProfileTabsProps {
  user: {
    id: string
    email?: string | null
  }
  profile: {
    full_name?: string | null
    role?: UserRole
    email?: string | null
    phone?: string | null
  } | null
}

export default function ProfileTabs({ user, profile }: ProfileTabsProps) {
  const router = useRouter()
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  // Parse full name
  const fullName = profile?.full_name || ''
  const nameParts = fullName.split(' ')
  const firstName = nameParts[0] || ''
  const lastName = nameParts.slice(1).join(' ') || ''

  const {
    register,
    handleSubmit,
    setError: setFieldError,
    formState: { errors },
  } = useForm<PersonalInfoFormData>({
    resolver: zodResolver(personalInfoSchema),
    mode: 'onBlur',
    defaultValues: {
      firstName,
      lastName,
      phone: profile?.phone || '',
    },
  })

  const onSubmit = async (data: PersonalInfoFormData) => {
    setIsLoading(true)
    setError(null)
    setSuccess(false)

    try {
      const result = await updatePersonalProfile({
        fullName: `${data.firstName} ${data.lastName}`,
        phone: data.phone || null,
      })

      if (result.error) {
        setError(result.error)
        if ('fieldErrors' in result)
          for (const [key, messages] of Object.entries(
            result.fieldErrors ?? {}
          )) {
            const field = key === 'fullName' ? 'firstName' : key
            setFieldError(field as keyof PersonalInfoFormData, {
              message: messages[0],
            })
          }
        setIsLoading(false)
        return
      }

      setSuccess(true)
      setIsLoading(false)
      router.refresh()

      setTimeout(() => {
        setSuccess(false)
      }, 3000)
    } catch (err) {
      setError('An unexpected error occurred. Please try again.')
      setIsLoading(false)
    }
  }

  const getInitials = () => {
    const name = profile?.full_name || ''
    if (name) {
      return name
        .split(' ')
        .map((n) => n[0])
        .join('')
        .toUpperCase()
        .slice(0, 2)
    }
    if (user.email) {
      return user.email[0].toUpperCase()
    }
    return 'U'
  }

  const getRoleDisplay = () => {
    if (!profile?.role) return 'User'
    return profile.role
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-foreground">My Profile</h1>
        <p className="text-sm text-foreground-muted">
          Manage your personal details and account settings.
        </p>
      </div>
      <SectionCard>
        <div className="flex items-center gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-subtle text-sm font-semibold text-primary"
            aria-hidden="true"
          >
            {getInitials()}
          </div>
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold text-foreground">
              {profile?.full_name || user.email || 'User'}
            </p>
            <p className="text-xs text-foreground-muted">{getRoleDisplay()}</p>
          </div>
        </div>
      </SectionCard>
      <SectionCard
        title="Personal information"
        description="Update your name and contact details."
      >
        <form
          noValidate
          onSubmit={handleSubmit(onSubmit)}
          className="space-y-3"
          aria-label="Personal information"
        >
          {error && (
            <div className="rounded-ui-control border border-danger-border bg-danger-subtle px-3 py-2 text-sm text-danger">
              {error}
            </div>
          )}
          {success && (
            <div className="rounded-ui-control border border-success-border bg-success-subtle px-3 py-2 text-sm text-success-subtle-foreground">
              Profile updated successfully!
            </div>
          )}
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="personal-firstName"
                className="block text-sm font-medium text-foreground mb-1"
              >
                First Name <span className="text-danger">*</span>
              </label>
              <input
                id="personal-firstName"
                aria-invalid={!!errors.firstName}
                {...register('firstName')}
                className="h-ui-control-lg w-full min-w-0 rounded-ui-control sm:h-ui-control-md border border-ui-border-strong bg-surface px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-focus"
              />
              {errors.firstName && (
                <p className="mt-1 text-sm text-danger">
                  {errors.firstName.message}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="personal-lastName"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Last Name <span className="text-danger">*</span>
              </label>
              <input
                id="personal-lastName"
                aria-invalid={!!errors.lastName}
                {...register('lastName')}
                className="h-ui-control-lg w-full min-w-0 rounded-ui-control sm:h-ui-control-md border border-ui-border-strong bg-surface px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-focus"
              />
              {errors.lastName && (
                <p className="mt-1 text-sm text-danger">
                  {errors.lastName.message}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="personal-phone"
                className="block text-sm font-medium text-foreground mb-1"
              >
                Phone Number
              </label>
              <PhoneInput
                id="personal-phone"
                error={errors.phone?.message}
                aria-invalid={!!errors.phone}
                {...register('phone')}
                placeholder="(555) 123-4567"
                className="h-ui-control-lg w-full min-w-0 rounded-ui-control sm:h-ui-control-md border border-ui-border-strong bg-surface px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-focus"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button
              type="submit"
              loading={isLoading}
              icon={Save}
              className="h-ui-control-lg sm:h-ui-control-md"
            >
              {isLoading ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </SectionCard>
      <SectionCard
        title="Account settings"
        description="Manage your sign-in email securely."
      >
        <EmailChangeForm
          userId={user.id}
          currentEmail={profile?.email || user.email || ''}
        />
      </SectionCard>
      {profile?.role === 'company_owner' && (
        <SectionCard>
          <a
            href="/pages/agency/configuration?section=agency"
            className="block text-sm text-primary underline"
          >
            Manage Agency Info and branches in Configuration
          </a>
        </SectionCard>
      )}
    </div>
  )
}
