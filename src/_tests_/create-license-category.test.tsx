/** @jest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import CreateLicenseModal from '@/components/CreateLicenseModal'
import { createLicenseForAgency, createCertificationAndLink } from '@/app/actions/licenses'
import { uploadLicenseDocumentsForCreationAction, removeUploadedLicenseFilesAction } from '@/app/actions/license-documents'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}))
jest.mock('next-auth/react', () => ({
  useSession: () => ({ data: null }),
}))
jest.mock('@/app/actions/query-bridge', () => ({
  insertLicenseReturning: jest.fn(),
  updateLicenseById: jest.fn(),
}))
jest.mock('@/app/actions/licenses', () => ({
  createLicenseForAgency: jest.fn(),
  createCertificationAndLink: jest.fn(),
  linkProgramToCertification: jest.fn(),
  revalidateLicensesPage: jest.fn(),
}))
jest.mock('@/app/actions/license-documents', () => ({
  uploadLicenseDocumentAction: jest.fn(),
  uploadLicenseDocumentsForCreationAction: jest.fn(),
  removeUploadedLicenseFilesAction: jest.fn(),
}))
jest.mock('@/lib/form-validation-toast', () => ({
  showValidationToast: jest.fn(),
  showSuccessToast: jest.fn(),
}))

const AGENCY_ID = '30000000-0000-4000-8000-000000000001'
const CATEGORY_ID = '30000000-0000-4000-8000-000000000002'

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(createLicenseForAgency).mockResolvedValue({
    error: null,
    data: { id: '30000000-0000-4000-8000-000000000003' },
  })
})

test('shows Category before creation and submits the selected category id', async () => {
  render(
    <CreateLicenseModal
      isOpen
      onClose={jest.fn()}
      onSuccess={jest.fn()}
      agencyId={AGENCY_ID}
      agencyName="Synthetic Agency"
      categoryOptions={[{ id: CATEGORY_ID, name: 'State License' }]}
    />
  )

  expect(screen.getByLabelText(/Category/)).toBeInTheDocument()

  fireEvent.change(screen.getByLabelText(/License Name/), { target: { value: 'Synthetic License' } })
  fireEvent.change(screen.getByLabelText(/Category/), { target: { value: CATEGORY_ID } })
  fireEvent.change(screen.getByLabelText(/Activated Date/), { target: { value: '2026-01-01' } })
  fireEvent.change(screen.getByLabelText(/Expiry Date/), { target: { value: '2027-01-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add License' }))

  await waitFor(() => expect(createLicenseForAgency).toHaveBeenCalledTimes(1))
  expect(jest.mocked(createLicenseForAgency).mock.calls[0][0]).toMatchObject({
    agencyId: AGENCY_ID,
    license_name: 'Synthetic License',
    category_id: CATEGORY_ID,
  })
})

test.each([false, true])('creation failure passes upload proofs to cleanup without raw-path deletion (linked=%s)', async linked => {
  const upload = { url: 'synthetic/opaque.pdf', name: 'Synthetic document', type: 'license', cleanupToken: 'synthetic-proof' }
  jest.mocked(uploadLicenseDocumentsForCreationAction).mockResolvedValue({ data: [upload], error: null })
  jest.mocked(removeUploadedLicenseFilesAction).mockResolvedValue({ error: 'This file is already attached to a saved document' })
  jest.mocked(createLicenseForAgency).mockResolvedValue({ error: 'Synthetic creation failed', data: null })
  jest.mocked(createCertificationAndLink).mockResolvedValue({ error: 'Synthetic creation failed' })
  render(<CreateLicenseModal isOpen onClose={jest.fn()} onSuccess={jest.fn()} agencyId={AGENCY_ID}
    agencyName="Synthetic Agency" lockedProgramId={linked ? '30000000-0000-4000-8000-000000000005' : undefined} />)
  fireEvent.change(screen.getByLabelText(/License Name/), { target: { value: 'Synthetic License' } })
  fireEvent.change(screen.getByLabelText(/Activated Date/), { target: { value: '2026-01-01' } })
  fireEvent.change(screen.getByLabelText(/Expiry Date/), { target: { value: '2027-01-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add document' }))
  const fileInput = document.querySelector('input[type="file"]')!
  fireEvent.change(fileInput, { target: { files: [new File(['pdf'], 'synthetic.pdf', { type: 'application/pdf' })] } })
  const typeSelect = screen.getAllByRole('combobox').find(element => element.querySelector('option[value="license"]'))!
  fireEvent.change(typeSelect, { target: { value: 'license' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add License' }))
  await waitFor(() => expect(removeUploadedLicenseFilesAction).toHaveBeenCalledWith([{ path: upload.url, cleanupToken: upload.cleanupToken }]))
})
