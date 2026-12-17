import { act, fireEvent, render, screen } from '@testing-library/react'
import CaregiverVisitExecutionContent from '@/components/CaregiverVisitExecutionContent'
import VisitLocationExceptionDetails from '@/components/VisitLocationExceptionDetails'
import { caregiverClockInAction, caregiverClockOutAction } from '@/app/actions/caregiver-visit-execution'
import type { CaregiverVisitExecutionDTO } from '@/lib/caregiver-visit-execution'
import { caregiverClockSchema } from '@/lib/schemas/caregiver-visit-execution'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))
jest.mock('@/app/actions/caregiver-visit-execution', () => ({
  caregiverClockInAction: jest.fn(), caregiverClockOutAction: jest.fn(),
  caregiverSaveVisitNotesAction: jest.fn(), caregiverSetTaskCompletedAction: jest.fn(),
}))
jest.mock('@/components/Modal', () => ({
  __esModule: true,
  default: ({ isOpen, title, children }: { isOpen: boolean; title: string; children: React.ReactNode }) =>
    isOpen ? <div role="dialog" aria-label={title}>{children}</div> : null,
}))

const initial: CaregiverVisitExecutionDTO = {
  visitId: '90000000-0000-4000-8000-000000000001', clientName: 'Synthetic Client', serviceName: 'Personal Care',
  dateLabel: 'Friday', dateLabelLong: 'Friday, December 18, 2026', timeLabel: '09:00 - 10:00',
  durationLabel: '(60 min)', locationLine: 'Synthetic Address', locationShort: 'Synthetic City',
  visitStatus: 'scheduled', statusLabel: 'Not Started', tasks: [], timeEntryId: null,
  clockInAt: null, clockOutAt: null, caregiverNotes: null, canExecute: true,
}

const getCurrentPosition = jest.fn()
const originalGeolocation = Object.getOwnPropertyDescriptor(window.navigator, 'geolocation')
beforeEach(() => {
  jest.clearAllMocks()
  getCurrentPosition.mockReset()
  Object.defineProperty(window.navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } })
  jest.mocked(caregiverClockInAction).mockImplementation(async (_visitId, _lat, _lng, reason) => ({
    ok: true, recordedAt: '2026-12-18T17:00:00Z', locationException: reason ?? null,
  }))
  jest.mocked(caregiverClockOutAction).mockImplementation(async (_visitId, _lat, _lng, reason) => ({
    ok: true, recordedAt: '2026-12-18T18:00:00Z', locationException: reason ?? null,
  }))
})
afterEach(() => {
  if (originalGeolocation) Object.defineProperty(window.navigator, 'geolocation', originalGeolocation)
  else Reflect.deleteProperty(window.navigator, 'geolocation')
})

async function click(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}

test('a failed location check waits for confirmation, and a successful retry records coordinates only', async () => {
  getCurrentPosition.mockImplementationOnce((_success, failure) => failure({ code: 1 }))
  getCurrentPosition.mockImplementationOnce(success => success({ coords: { latitude: 0, longitude: 0 } }))
  render(<CaregiverVisitExecutionContent initial={initial} />)
  await click('Clock In')
  await click('Confirm Clock In')
  expect(screen.getByRole('status')).toHaveTextContent('Device did not grant location access')
  expect(caregiverClockInAction).not.toHaveBeenCalled()
  await click('Retry Location')
  expect(caregiverClockInAction).toHaveBeenCalledWith(initial.visitId, 0, 0, undefined)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a caregiver can confirm missing location separately on both punches and retry a failed save', async () => {
  getCurrentPosition.mockImplementationOnce((_success, failure) => failure({ code: 2 }))
  getCurrentPosition.mockImplementationOnce((_success, failure) => failure({ code: 3 }))
  jest.mocked(caregiverClockOutAction).mockResolvedValueOnce({ error: 'Synthetic connection error' })
  render(<CaregiverVisitExecutionContent initial={initial} />)
  await click('Clock In')
  await click('Confirm Clock In')
  await click('Record Without Location')
  expect(caregiverClockInAction).toHaveBeenCalledWith(initial.visitId, null, null, 'position_unavailable')
  await click('Clock Out')
  await click('Confirm Clock Out')
  expect(caregiverClockOutAction).not.toHaveBeenCalled()
  await click('Record Without Location')
  expect(screen.getByRole('alert')).toHaveTextContent('Synthetic connection error')
  await click('Record Without Location')
  expect(getCurrentPosition).toHaveBeenCalledTimes(2)
  expect(caregiverClockOutAction).toHaveBeenCalledTimes(2)
  expect(caregiverClockOutAction).toHaveBeenLastCalledWith(initial.visitId, null, null, 'timed_out')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('the shared server schema requires either a valid coordinate pair or a known exception', () => {
  const input = { visitId: initial.visitId, latitude: null, longitude: null }
  expect(caregiverClockSchema.safeParse(input).success).toBe(false)
  expect(caregiverClockSchema.safeParse({ ...input, locationException: 'timed_out' }).success).toBe(true)
  expect(caregiverClockSchema.safeParse({ ...input, locationException: 'free text' }).success).toBe(false)
  expect(caregiverClockSchema.safeParse({ ...input, latitude: 0, locationException: 'timed_out' }).success).toBe(false)
  expect(caregiverClockSchema.safeParse({ ...input, latitude: 0, longitude: 0 }).success).toBe(true)
  expect(caregiverClockSchema.safeParse({ ...input, latitude: 0, longitude: 0, locationException: 'timed_out' }).success).toBe(false)
})

test('manager views distinguish the original reason for each punch', () => {
  render(<VisitLocationExceptionDetails clockInLocationException="permission_denied" clockOutLocationException="timed_out" needsReview />)
  expect(screen.getByText('Location needs review')).toBeInTheDocument()
  expect(screen.getByText('Clock-in · Device did not grant location access')).toBeInTheDocument()
  expect(screen.getByText('Clock-out · Location request timed out')).toBeInTheDocument()
})
