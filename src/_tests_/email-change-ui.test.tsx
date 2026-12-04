import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import EmailChangeForm from '@/components/EmailChangeForm'
import ConfirmEmailChange from '@/components/ConfirmEmailChange'
import AdminUserEditor from '@/components/AdminUserEditor'
import ProfileTabs from '@/components/ProfileTabs'
import ChangePasswordModal from '@/components/ChangePasswordModal'
import { changePasswordAction } from '@/app/actions/auth'
import { signOut } from 'next-auth/react'
import {
  requestUserEmailChangeAction,
  confirmUserEmailChangeAction,
} from '@/app/actions/user-email-change'
import { updatePersonalProfile } from '@/app/actions/users'
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}))
jest.mock('@/app/actions/users', () => ({ updatePersonalProfile: jest.fn() }))
jest.mock('@/app/actions/auth', () => ({ changePasswordAction: jest.fn() }))
jest.mock('next-auth/react', () => ({ signOut: jest.fn() }))
jest.mock('@/app/actions/user-email-change', () => ({
  requestUserEmailChangeAction: jest.fn(),
  confirmUserEmailChangeAction: jest.fn(),
}))
const userId = 'a6000000-0000-4000-8000-000000000002'
beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(requestUserEmailChangeAction).mockResolvedValue({ success: true })
  jest.mocked(confirmUserEmailChangeAction).mockResolvedValue({ success: true })
  jest
    .mocked(updatePersonalProfile)
    .mockResolvedValue({ error: null, data: { success: true } })
  window.history.replaceState(null, '', '/')
})

test('stacked email presentation focuses the form and Escape closes only that form, clears the password and restores its trigger', () => {
  const onOpenChange = jest.fn()
  render(
    <EmailChangeForm
      userId={userId}
      currentEmail="old@example.invalid"
      stackedModal
      onOpenChange={onOpenChange}
    />
  )
  const trigger = screen.getByRole('button', { name: /Change login email/i })
  fireEvent.click(trigger)
  expect(onOpenChange).toHaveBeenLastCalledWith(true)
  expect(
    screen.getByRole('heading', { name: 'Change Login Email' })
  ).toBeVisible()
  expect(screen.getByLabelText(/New email address/)).toHaveFocus()
  fireEvent.change(screen.getByLabelText(/New email address/), {
    target: { value: 'new@example.invalid' },
  })
  fireEvent.change(screen.getByLabelText(/Your current password/), {
    target: { value: 'synthetic-password' },
  })
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(
    screen.queryByRole('heading', { name: 'Change Login Email' })
  ).not.toBeInTheDocument()
  expect(onOpenChange).toHaveBeenLastCalledWith(false)
  expect(
    screen.getByRole('button', { name: /Change login email/i })
  ).toHaveFocus()
  expect(requestUserEmailChangeAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /Change login email/i }))
  expect(screen.getByLabelText(/Your current password/)).toHaveValue('')
  expect(screen.getByLabelText(/New email address/)).toHaveValue(
    'new@example.invalid'
  )
})

test('reopening the modal clears dismissed validation without submitting a request', async () => {
  render(
    <EmailChangeForm
      userId={userId}
      currentEmail="old@example.invalid"
      stackedModal
    />
  )
  fireEvent.click(screen.getByRole('button', { name: /Change login email/i }))
  fireEvent.blur(screen.getByLabelText(/New email address/))
  await waitFor(() =>
    expect(screen.getByLabelText(/New email address/)).toHaveAttribute(
      'aria-invalid',
      'true'
    )
  )
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: /Change login email/i }))
  expect(screen.getByLabelText(/New email address/)).toHaveAttribute(
    'aria-invalid',
    'false'
  )
  expect(requestUserEmailChangeAction).not.toHaveBeenCalled()
})

test('a pending modal request cannot close and a rejection keeps its inline field error without a second request', async () => {
  let finish!: (
    value: Awaited<ReturnType<typeof requestUserEmailChangeAction>>
  ) => void
  jest.mocked(requestUserEmailChangeAction).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  const onOpenChange = jest.fn()
  render(
    <EmailChangeForm
      userId={userId}
      currentEmail="old@example.invalid"
      stackedModal
      onOpenChange={onOpenChange}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: /Change login email/i }))
  fireEvent.change(screen.getByLabelText(/New email address/), {
    target: { value: 'new@example.invalid' },
  })
  fireEvent.change(screen.getByLabelText(/Your current password/), {
    target: { value: 'synthetic-password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send confirmation' }))
  await waitFor(() =>
    expect(requestUserEmailChangeAction).toHaveBeenCalledTimes(1)
  )
  expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: 'Close modal' }))
  expect(onOpenChange).toHaveBeenLastCalledWith(true)
  await act(async () =>
    finish({
      success: false,
      error: 'Synthetic rejected request.',
      fieldErrors: { currentPassword: ['Synthetic password error.'] },
    })
  )
  await screen.findByText('Synthetic password error.')
  expect(
    screen.getByRole('heading', { name: 'Change Login Email' })
  ).toBeVisible()
  expect(screen.getByLabelText(/Your current password/)).toHaveValue('')
  expect(
    screen.getAllByText('old@example.invalid', { exact: true })
  ).toHaveLength(2)
  expect(requestUserEmailChangeAction).toHaveBeenCalledTimes(1)
})
test('shared email form validates fields and reports pending verification without changing the displayed login', async () => {
  render(<EmailChangeForm userId={userId} currentEmail="old@example.invalid" />)
  fireEvent.click(screen.getByRole('button', { name: /Change login email/i }))
  fireEvent.click(screen.getByRole('button', { name: 'Send confirmation' }))
  await waitFor(() =>
    expect(screen.getByLabelText(/Your current password/)).toHaveAttribute(
      'aria-invalid',
      'true'
    )
  )
  expect(requestUserEmailChangeAction).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText(/New email address/), {
    target: { value: 'New@example.invalid' },
  })
  fireEvent.change(screen.getByLabelText(/Your current password/), {
    target: { value: 'synthetic-password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send confirmation' }))
  await screen.findByRole('status')
  expect(requestUserEmailChangeAction).toHaveBeenCalledWith({
    userId,
    email: 'new@example.invalid',
    currentPassword: 'synthetic-password',
  })
  expect(screen.getByText('old@example.invalid', { exact: true })).toBeVisible()
  expect(screen.getByLabelText(/Your current password/)).toHaveValue('')
})
test('server password errors remain inline and do not report confirmation delivery', async () => {
  jest.mocked(requestUserEmailChangeAction).mockResolvedValue({
    success: false,
    error: 'Current password is incorrect.',
    fieldErrors: { currentPassword: ['Current password is incorrect.'] },
  })
  render(<EmailChangeForm userId={userId} currentEmail="old@example.invalid" />)
  fireEvent.click(screen.getByRole('button', { name: /Change login email/i }))
  fireEvent.change(screen.getByLabelText(/New email address/), {
    target: { value: 'new@example.invalid' },
  })
  fireEvent.change(screen.getByLabelText(/Your current password/), {
    target: { value: 'synthetic-wrong' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send confirmation' }))
  await waitFor(() =>
    expect(screen.getByLabelText(/Your current password/)).toHaveAttribute(
      'aria-invalid',
      'true'
    )
  )
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})
test('confirmation is explicit, removes the fragment and never sends a token on mount', async () => {
  window.history.replaceState(
    null,
    '',
    '/pages/auth/confirm-email#token=' + 'a'.repeat(43)
  )
  render(<ConfirmEmailChange />)
  await act(async () => {})
  expect(window.location.hash).toBe('')
  expect(confirmUserEmailChangeAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm email change' }))
  await screen.findByRole('status')
  expect(confirmUserEmailChangeAction).toHaveBeenCalledWith({
    token: 'a'.repeat(43),
  })
  expect(
    screen.queryByRole('button', { name: 'Confirm email change' })
  ).not.toBeInTheDocument()
})
test('admin general edits omit email, keep self role fixed and reuse the shared email form', async () => {
  const save = jest.fn()
  render(
    <AdminUserEditor
      user={{
        id: userId,
        fullName: 'Synthetic Admin',
        email: 'old@example.invalid',
        role: 'admin',
        agencyId: null,
      }}
      isSelf
      agencies={[]}
      onConfirm={save}
      onClose={jest.fn()}
      isPending={false}
      error={null}
    />
  )
  expect(screen.getByLabelText('Role')).toBeDisabled()
  fireEvent.change(screen.getByLabelText(/Full Name/), {
    target: { value: 'Updated Synthetic Admin' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      fullName: 'Updated Synthetic Admin',
      role: 'admin',
      agencyId: null,
    })
  )
  expect(requestUserEmailChangeAction).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /Change login email/i }))
  expect(screen.getByLabelText(/Your current password/)).toBeVisible()
})
test('profile editing keeps the current email read-only and saves personal fields without requesting an email change', async () => {
  render(
    <ProfileTabs
      user={{ id: userId, email: 'old@example.invalid' }}
      profile={{
        full_name: 'Synthetic User',
        role: 'admin',
        email: 'old@example.invalid',
      }}
    />
  )
  expect(screen.queryByLabelText(/Email Address/)).not.toBeInTheDocument()
  expect(screen.queryByLabelText(/Job Title/)).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText(/First Name/), {
    target: { value: 'Updated' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() => expect(updatePersonalProfile).toHaveBeenCalled())
  expect(
    jest.mocked(updatePersonalProfile).mock.calls[0][0]
  ).not.toHaveProperty('email')
  expect(requestUserEmailChangeAction).not.toHaveBeenCalled()
})

test('password modal requires the current password and signs out after a verified change', async () => {
  jest.mocked(changePasswordAction).mockResolvedValue({ error: null })
  render(<ChangePasswordModal isOpen onClose={jest.fn()} />)
  fireEvent.change(screen.getByLabelText(/^New Password/), {
    target: { value: 'synthetic-new-password' },
  })
  fireEvent.change(screen.getByLabelText(/^Confirm New Password/), {
    target: { value: 'synthetic-new-password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Update Password' }))
  await waitFor(() =>
    expect(screen.getByLabelText(/^Current Password/)).toHaveAttribute(
      'aria-invalid',
      'true'
    )
  )
  expect(changePasswordAction).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText(/^Current Password/), {
    target: { value: 'synthetic-current-password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Update Password' }))
  await waitFor(() =>
    expect(signOut).toHaveBeenCalledWith({
      callbackUrl: '/pages/auth/login?passwordChanged=true',
    })
  )
  expect(changePasswordAction).toHaveBeenCalledWith(
    'synthetic-current-password',
    'synthetic-new-password'
  )
})
