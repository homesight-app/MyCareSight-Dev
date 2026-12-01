import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import ClientCaregiverCompetencies from '@/components/ClientCaregiverCompetencies'
import EditClientCaregiverSkillsModal from '@/components/EditClientCaregiverSkillsModal'
import SkillPicker from '@/components/ui/SkillPicker'
import { searchSkillCatalogAction } from '@/app/actions/skills'
import { upsertPatientCaregiverRequirementsAction } from '@/app/actions/patients'
import type { SkillCatalogOption } from '@/lib/skill-catalog'
jest.mock('@/app/actions/skills',()=>({searchSkillCatalogAction:jest.fn()}))
jest.mock('@/app/actions/patients',()=>({upsertPatientCaregiverRequirementsAction:jest.fn()}))
const id=(n:number)=>`98000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const skill=(n:number):SkillCatalogOption=>({id:id(n),name:`Synthetic skill ${n}`,code:`synthetic_${n}`,categoryId:null,categoryName:'Synthetic category',serviceType:null,scope:'system',agencyId:null,isActive:true})
beforeEach(()=>{
  jest.clearAllMocks()
  jest.mocked(searchSkillCatalogAction).mockResolvedValue({success:true,data:{items:[skill(1),skill(2)],nextOffset:null}})
  jest.mocked(upsertPatientCaregiverRequirementsAction).mockResolvedValue({success:true})
})
test('empty competencies keep both outlines and a single edit action without catalog requests',()=>{
  const edit=jest.fn()
  render(<ClientCaregiverCompetencies required={[]} preferred={[]} onEdit={edit}/>)
  expect(screen.getByRole('region',{name:'Required skills'})).toBeVisible()
  expect(screen.getByRole('region',{name:'Preferred skills'})).toBeVisible()
  expect(screen.getAllByRole('button')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button',{name:'Edit Competencies'}))
  expect(edit).toHaveBeenCalledTimes(1)
  expect(searchSkillCatalogAction).not.toHaveBeenCalled()
})
test('modal deduplicates initial options, prevents cross-list duplicates and saves stable IDs',async()=>{
  const saved=jest.fn()
  render(<EditClientCaregiverSkillsModal isOpen patientId={id(100)} patientName="Synthetic client" initialRequiredSkills={[]} initialPreferredSkills={[]} onClose={jest.fn()} onSaved={saved}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Add Synthetic skill 1 to required skills'}))
  expect(searchSkillCatalogAction).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button',{name:'Add Synthetic skill 1 to preferred skills'})).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'Add Synthetic skill 2 to preferred skills'}))
  fireEvent.click(screen.getByRole('button',{name:'Save Skills'}))
  await waitFor(()=>expect(saved).toHaveBeenCalledTimes(1))
  expect(upsertPatientCaregiverRequirementsAction).toHaveBeenCalledWith({patientId:id(100),requiredSkillIds:[id(1)],preferredSkillIds:[id(2)]})
})
test('failed saves retain selected skills and show the existing form error',async()=>{
  jest.mocked(upsertPatientCaregiverRequirementsAction).mockResolvedValue({success:false,error:'Synthetic save unavailable'})
  const saved=jest.fn()
  render(<EditClientCaregiverSkillsModal isOpen patientId={id(100)} patientName="Synthetic client" initialRequiredSkills={[]} initialPreferredSkills={[]} onClose={jest.fn()} onSaved={saved}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Add Synthetic skill 1 to required skills'}))
  fireEvent.click(screen.getByRole('button',{name:'Save Skills'}))
  expect(await screen.findByRole('alert')).toHaveTextContent('Synthetic save unavailable')
  expect(screen.getByRole('button',{name:'Remove Synthetic skill 1'})).toBeEnabled()
  expect(saved).not.toHaveBeenCalled()
})
test('existing caregiver dropdown stays lazy and rejects a late result after its query changes',async()=>{
  let finish!:(value:Awaited<ReturnType<typeof searchSkillCatalogAction>>)=>void
  jest.mocked(searchSkillCatalogAction).mockReturnValueOnce(new Promise(resolve=>{finish=resolve}))
    .mockResolvedValueOnce({success:true,data:{items:[skill(2)],nextOffset:null}})
  render(<SkillPicker label="Skills" selected={[]} onChange={jest.fn()}/>)
  expect(searchSkillCatalogAction).not.toHaveBeenCalled()
  const input=screen.getByRole('combobox',{name:'Search skills'})
  fireEvent.focus(input)
  await waitFor(()=>expect(searchSkillCatalogAction).toHaveBeenCalledTimes(1))
  fireEvent.change(input,{target:{value:'new'}})
  await screen.findByRole('option',{name:/Synthetic skill 2/})
  await act(async()=>{finish({success:true,data:{items:[skill(1)],nextOffset:null}})})
  expect(screen.queryByRole('option',{name:/Synthetic skill 1/})).not.toBeInTheDocument()
})
test('inline list can load more even when every current option is already selected',async()=>{
  jest.mocked(searchSkillCatalogAction).mockResolvedValueOnce({success:true,data:{items:[skill(1)],nextOffset:25}})
    .mockResolvedValueOnce({success:true,data:{items:[skill(2)],nextOffset:null}})
  render(<SkillPicker variant="inline" label="Required skills" selected={[skill(1)]} onChange={jest.fn()}/>)
  fireEvent.click(await screen.findByRole('button',{name:'Load more'}))
  expect(await within(screen.getByRole('group',{name:'Required skills options'})).findByRole('button',{name:'Add Synthetic skill 2 to required skills'})).toBeVisible()
  expect(searchSkillCatalogAction).toHaveBeenLastCalledWith(expect.objectContaining({offset:25,limit:25}))
})
