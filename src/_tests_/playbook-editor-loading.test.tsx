/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import PlaybookTab from '@/components/PlaybookTab'
import PlaybookItemModal from '@/components/PlaybookItemModal'
import type { PlaybookItem, ValidationRule } from '@/lib/supabase/query/playbooks'
import { getPlaybookItemRules, getValidationRuleLibrary, updatePlaybookItem, setPlaybookItemRules } from '@/app/actions/playbooks'

jest.mock('@/components/AddPlaybookItemModal', () => () => null)
jest.mock('@/components/CopyPlaybookItemModal', () => () => null)
jest.mock('@/app/actions/playbooks', () => ({
  getPlaybookItemRules: jest.fn(), getValidationRuleLibrary: jest.fn(), updatePlaybookItem: jest.fn(),
  setPlaybookItemRules: jest.fn(), addPlaybookItem: jest.fn(), deletePlaybookItem: jest.fn(), reorderPlaybookItems: jest.fn(), importFromRequirement: jest.fn(),
}))
const item = (id: string): PlaybookItem => ({ id, playbook_id: 'synthetic-playbook', item_order: 1,
  item_type: 'document', name: 'Synthetic document ' + id, description: '', instructions: '',
  estimated_days: null, document_type: '', phase: '', assignment: 'client', requirement_type: 'required',
  source_step_id: null, source_document_id: null, created_at: '', updated_at: '',
})
const rule: ValidationRule = { id: 'synthetic-rule', name: 'Synthetic validation', description: null, field_key: 'synthetic', is_active: true, sort_order: 1 }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }
const saved = () => screen.getByRole('button', { name: 'Save Changes' })
beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(getValidationRuleLibrary).mockResolvedValue({ error: null, rules: [rule] })
  jest.mocked(getPlaybookItemRules).mockResolvedValue({ error: null, ruleIds: [rule.id] })
  jest.mocked(updatePlaybookItem).mockResolvedValue({ error: null })
  jest.mocked(setPlaybookItemRules).mockResolvedValue({ error: null })
})

test('unopened editors do not read selections; pending rules block fields and save, then retain saved checks', async () => {
  const read = deferred<Awaited<ReturnType<typeof getPlaybookItemRules>>>()
  jest.mocked(getPlaybookItemRules).mockReturnValueOnce(read.promise)
  render(<PlaybookTab playbookId="synthetic" initialItems={[item('A')]} />)
  expect(getPlaybookItemRules).not.toHaveBeenCalled()
  fireEvent.click(screen.getByTitle('Edit'))
  expect(saved()).toBeDisabled()
  expect(screen.getByLabelText(/Name/)).toBeDisabled()
  fireEvent.submit(saved().closest('form')!)
  expect(updatePlaybookItem).not.toHaveBeenCalled()
  await act(async () => read.resolve({ error: null, ruleIds: [rule.id] }))
  await waitFor(() => expect(saved()).toBeEnabled())
  expect(screen.getByRole('checkbox', { name: rule.name })).toBeChecked()
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Edited synthetic document' } })
  fireEvent.click(saved())
  await waitFor(() => expect(setPlaybookItemRules).toHaveBeenCalledWith('A', [rule.id]))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument())
})

test('failed saved-rule reads stay blocked until retry succeeds, including a confirmed empty selection', async () => {
  jest.mocked(getPlaybookItemRules).mockResolvedValueOnce({ error: 'synthetic read failure', ruleIds: [] })
  render(<PlaybookTab playbookId="synthetic" initialItems={[item('A')]} />)
  fireEvent.click(screen.getByTitle('Edit'))
  await screen.findByRole('button', { name: 'Retry saved rules' })
  expect(saved()).toBeDisabled()
  fireEvent.submit(saved().closest('form')!)
  expect(setPlaybookItemRules).not.toHaveBeenCalled()
  jest.mocked(getPlaybookItemRules).mockResolvedValueOnce({ error: null, ruleIds: [] })
  fireEvent.click(screen.getByRole('button', { name: 'Retry saved rules' }))
  await waitFor(() => expect(saved()).toBeEnabled())
  expect(screen.getByRole('checkbox', { name: rule.name })).not.toBeChecked()
  fireEvent.click(saved())
  await waitFor(() => expect(setPlaybookItemRules).toHaveBeenCalledWith('A', []))
})

test('closing and opening another record ignores a late response from the first editor', async () => {
  const first = deferred<Awaited<ReturnType<typeof getPlaybookItemRules>>>()
  jest.mocked(getPlaybookItemRules).mockReturnValueOnce(first.promise).mockResolvedValueOnce({ error: null, ruleIds: [] })
  render(<PlaybookTab playbookId="synthetic" initialItems={[item('A'), item('B')]} />)
  fireEvent.click(screen.getAllByTitle('Edit')[0])
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getAllByTitle('Edit')[1])
  await waitFor(() => expect(saved()).toBeEnabled())
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Draft B' } })
  await act(async () => first.resolve({ error: null, ruleIds: [rule.id] }))
  expect(screen.getByLabelText(/Name/)).toHaveValue('Draft B')
  expect(screen.getByRole('checkbox', { name: rule.name })).not.toBeChecked()
  fireEvent.click(saved())
  await waitFor(() => expect(setPlaybookItemRules).toHaveBeenCalledWith('B', []))
})

test('failed rule-library reads block document saves; retry retains stored rules missing from active choices', async () => {
  jest.mocked(getValidationRuleLibrary).mockRejectedValueOnce(new Error('synthetic network failure'))
  jest.mocked(getPlaybookItemRules).mockResolvedValueOnce({ error: null, ruleIds: ['retired-rule'] })
  render(<PlaybookTab playbookId="synthetic" initialItems={[item('A')]} />)
  fireEvent.click(screen.getByTitle('Edit'))
  await screen.findByRole('button', { name: 'Retry rule choices' })
  expect(saved()).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry rule choices' }))
  await waitFor(() => expect(saved()).toBeEnabled())
  const retained = screen.getByRole('checkbox', { name: /Previously assigned rule/ })
  expect(retained).toBeChecked(); expect(retained).toBeDisabled()
  fireEvent.click(saved())
  await waitFor(() => expect(setPlaybookItemRules).toHaveBeenCalledWith('A', ['retired-rule']))
})

test('a rule save error is visible inside the editor and does not pretend that both writes succeeded', async () => {
  jest.mocked(setPlaybookItemRules).mockResolvedValueOnce({ error: 'synthetic write failure' })
  render(<PlaybookTab playbookId="synthetic" initialItems={[item('A')]} />)
  fireEvent.click(screen.getByTitle('Edit'))
  await waitFor(() => expect(saved()).toBeEnabled())
  fireEvent.click(saved())
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Item changes were saved, but validation rules could not be confirmed'))
  expect(saved()).toBeEnabled()
})

test('rerenders never replace a loaded draft selection; reopening starts with that record saved selection', async () => {
  const onSave = jest.fn().mockResolvedValue(undefined), onClose = jest.fn(), record = item('A')
  const view = render(<PlaybookItemModal isOpen onClose={onClose} onSave={onSave} editItem={record} initialSelectedRuleIds={[rule.id]} ruleLibrary={[rule]} />)
  fireEvent.click(screen.getByRole('checkbox', { name: rule.name }))
  view.rerender(<PlaybookItemModal isOpen onClose={onClose} onSave={onSave} editItem={record} initialSelectedRuleIds={[rule.id]} ruleLibrary={[rule]} />)
  expect(screen.getByRole('checkbox', { name: rule.name })).not.toBeChecked()
  fireEvent.click(saved())
  await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.anything(), []))
  view.rerender(<PlaybookItemModal isOpen={false} onClose={onClose} onSave={onSave} editItem={record} />)
  view.rerender(<PlaybookItemModal isOpen onClose={onClose} onSave={onSave} editItem={record} initialSelectedRuleIds={[rule.id]} ruleLibrary={[rule]} />)
  expect(screen.getByRole('checkbox', { name: rule.name })).toBeChecked()
})


test('step validation is inline, preserves zero days and stored Both assignment, and maps server errors', async () => {
  const record = { ...item('A'), item_type: 'step' as const, assignment: 'both' as const, estimated_days: 0 }
  const save = jest.fn().mockResolvedValue(undefined), close = jest.fn()
  const view = render(<PlaybookItemModal isOpen editItem={record} onSave={save} onClose={close} />)
  expect(screen.getByLabelText('Assignment')).toHaveValue('both')
  fireEvent.change(screen.getByLabelText('Estimated Days'), { target: { value: '-1' } })
  fireEvent.blur(screen.getByLabelText('Estimated Days'))
  await screen.findByRole('alert')
  fireEvent.submit(saved().closest('form')!)
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Estimated Days'), { target: { value: '0' } })
  fireEvent.click(saved())
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ estimated_days: 0, assignment: 'both' }), []))
  view.rerender(<PlaybookItemModal isOpen editItem={record} onSave={save} onClose={close} fieldErrors={{ name: ['Synthetic server validation'] }} />)
  await screen.findByText('Synthetic server validation')
  expect(screen.getByLabelText(/Name/)).toHaveAttribute('aria-invalid', 'true')
})
