import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import webpack from 'webpack'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import { execFileSync } from 'node:child_process'

let directory: string, bundle: string, css: string
test.beforeAll(async () => {
  test.setTimeout(90000)
  const cache = path.resolve('node_modules/.cache')
  fs.mkdirSync(cache, { recursive: true })
  directory = fs.mkdtempSync(path.join(cache, 'go-live-intake-'))
  fs.writeFileSync(path.join(directory, 'baseline-client.tsx'), execFileSync('git', ['show', 'HEAD:src/components/AddNewClientModal.tsx'], { encoding: 'utf8', windowsHide: true }))
  fs.writeFileSync(path.join(directory, 'baseline-stages.tsx'), execFileSync('git', ['show', 'HEAD:src/components/AgencyLeadStageSettings.tsx'], { encoding: 'utf8', windowsHide: true }))
  fs.writeFileSync(path.join(directory, 'baseline-leads.tsx'), execFileSync('git', ['show', 'HEAD:src/components/LeadsContent.tsx'], { encoding: 'utf8', windowsHide: true }).replaceAll('from "./', 'from "@/components/'))
  const loader = path.join(directory, 'loader.cjs'), adapters = path.join(directory, 'adapters.js'), entry = path.join(directory, 'entry.js')
  fs.writeFileSync(loader, `const ts=require(${JSON.stringify(require.resolve('typescript'))});module.exports=function(source){return ts.transpileModule(source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`)
  fs.writeFileSync(adapters, `
    export const id=n=>'96000000-0000-4000-8000-'+String(n).padStart(12,'0');
    window.intakeReview={writes:[],options:0,closed:0,error:false,orders:[],routes:[]};
    export function useRouter(){return {refresh(){},push(url){window.intakeReview.routes.push(url)}}}
    export function useSearchParams(){return new URLSearchParams()}
    export function useSession(){return {data:{user:{id:id(20)}}}}
    export async function getAgencyIdFromProfile(){return {data:{agency_id:id(21)}}}
    export async function insertPatient(data){return {data:{...data,id:id(10)},error:null}}
    export async function insertPatientAddress(){return {error:null}}
    export function showValidationToast(){};export function showSuccessToast(){}
    export async function createAgencyAdminAccount(){return {error:null}}
    export async function changeClientStatusAction(data){window.intakeReview.writes.push({kind:'status',data});return window.intakeReview.error?{success:false,error:'Synthetic save unavailable'}:{success:true,status:data.status,changed:true}}
    export async function createCareRecipientAction(data){window.intakeReview.writes.push({kind:'client',data});return window.intakeReview.error?{success:false,fieldErrors:{first_name:['Synthetic server validation']}}:{success:true,patient:{...data,id:id(10)}}}
    export async function convertPatientLeadToClientAction(data){window.intakeReview.writes.push({kind:'conversion',data});return {success:true,patient:{id:id(10)}}}
    export async function convertStoredPatientLeadToClientAction(data){window.intakeReview.writes.push({kind:'direct-conversion',data});return {success:true,patient:{id:id(30)}}}
    export async function createLead(data){window.intakeReview.writes.push({kind:'lead',data});return {error:null,leadId:id(10)}}
    export async function updateLead(recordId,data){window.intakeReview.writes.push({kind:'edit',data});return {error:null}}
    export async function updatePatientLeadDetailsAction(){return {error:null}}
    export async function fetchLeadEditDetailsAction(){return {success:true,error:null,data:{poc_name:'Synthetic Representative',poc_phone:'',poc_relationship:'child',poc_email:'representative@example.test',start_date:'2026-12-10'}}}
    export async function getLeadCollaboratorOptionsAction(){return {data:[],currentUserId:null}}
    export async function getActiveAgencyOptionsAction(){return {data:[]}}
    export async function getAgencyLeadStagesAction(){return {data:[{key:'new',label:'New'},{key:'closed_signed',label:'Closed ? Signed',is_won:true}]}}
    export async function getPeopleForAgency(){return {keyStaff:[]}}
    export async function branchOptionsAction(){window.intakeReview.options++;return {success:true,data:[{id:id(1),name:'Main',status:'active',is_default:true},...(window.intakeReview.singleBranch?[]:[{id:id(2),name:'West',status:'active',is_default:false}])]}}
    export async function createAgencyLeadStageAction(){return {success:false,error:'Synthetic unused action'}}
    export async function updateAgencyLeadStageAction(){return {success:true}}
    export async function deleteAgencyLeadStageAction(){return {success:true}}
    export async function reorderAgencyLeadStagesAction(agencyId,ids){window.intakeReview.orders.push(ids);return {success:true}}
  `)
  fs.writeFileSync(entry, `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import Client from '@/components/AddNewClientModal';import Baseline from './baseline-client';import Lead from '@/components/AddLeadModal';
    import LeadTable from '@/components/LeadsContent';import LeadDetail from '@/components/LeadDetailContent';import BaselineLeadTable from './baseline-leads';import StatusModal from '@/components/ClientStatusModal';import StageSettings from '@/components/AgencyLeadStageSettings';import BaselineStages from './baseline-stages';
    import {AGENCY_LEAD_CONTEXT} from '@/lib/constants/lead-configs';import {id} from './adapters';
    const root=createRoot(document.getElementById('root'));
    const lead={id:id(10),contact_first_name:'Synthetic',contact_last_name:'Lead',contact_email:'',contact_phone:'',company_name:'',service_type:'',service_states:[],stage:'new',source:'Other',price:30,retainer_amount:null,retainer_paid_date:null,installments:null,installment_amount:null,signed_date:null,notes:'',branch_id:id(1),branch_name:'Main'};
    const done=()=>window.intakeReview.closed++;
    const stageBase={color:'bg-gray-100 text-gray-600',is_entry:false,is_won:false,is_lost:false};
    const stages=[{...stageBase,id:'entry',key:'new',label:'New',sort_order:0,is_entry:true},{...stageBase,id:'contacted',key:'contacted',label:'Contacted',sort_order:10},{...stageBase,id:'quoted',key:'quoted',label:'Quoted',sort_order:20},{...stageBase,id:'won',key:'closed_signed',label:'Closed - Won',sort_order:90,is_won:true},{...stageBase,id:'lost',key:'closed_not_signed',label:'Closed - Lost',sort_order:91,is_lost:true}];
    function StatusHarness(){const [open,setOpen]=React.useState(false);return React.createElement('div',null,React.createElement('button',{onClick:()=>setOpen(true)},'Change status'),open?React.createElement(StatusModal,{patientId:id(10),currentStatus:'in_progress',onClose:()=>setOpen(false),onSaved:status=>{window.intakeReview.savedStatus=status;setOpen(false)}}):null)}
    window.mountLeadTable=(baseline,seeded=false)=>root.render(React.createElement(baseline?BaselineLeadTable:LeadTable,{key:String(baseline),leads:[{...lead,lead_type:'patient',status:'active',created_at:'2026-01-01T00:00:00Z',lead_owner_id:null,proposal_sent_date:null}],context:{...AGENCY_LEAD_CONTEXT,agencyId:id(21)},branchesEnabled:true,initialBranchOptions:seeded?{success:true,data:[{id:id(1),name:'Main',status:'active',is_default:true},{id:id(2),name:'West',status:'active',is_default:false}]}:undefined,initialSearch:'Synthetic',initialServiceType:'other',initialSource:'Phone'}));
    window.mountStatus=()=>root.render(React.createElement(StatusHarness));
    window.mountLeadDetail=()=>root.render(React.createElement(LeadDetail,{lead:{...lead,lead_type:'patient',agency_id:id(21),status:'active',created_at:'2026-01-01T00:00:00Z',stage:'closed_signed'},context:{...AGENCY_LEAD_CONTEXT,agencyId:id(21)},notes:[],tasks:[],documents:[],currentUserId:id(20)}));
    window.mountIntake=mode=>root.render(mode.startsWith('stages')?React.createElement(mode==='stages-baseline'?BaselineStages:StageSettings,{key:mode,agencyId:id(21),initialStages:stages}):mode.startsWith('lead')?React.createElement(Lead,{key:mode,isOpen:true,onClose:done,onSuccess:done,context:{...AGENCY_LEAD_CONTEXT,agencyId:id(21)},branchesEnabled:true,canEditBranch:true,editLead:mode==='lead-edit'?lead:null}):React.createElement(mode==='client-baseline'?Baseline:Client,{key:mode,isOpen:true,onClose:done,onSuccess:done}));
  `)
  const alias: Record<string, string> = { 'next/navigation$': adapters, 'next-auth/react$': adapters, '@/lib/form-validation-toast$': adapters }
  for (const actionModule of ['client-status', 'patients', 'users', 'leads', 'agencies', 'agency-lead-stages', 'agency-people', 'agency-branches', 'query-bridge']) alias[`@/app/actions/${actionModule}$`] = adapters
  alias['@'] = path.resolve('src')
  await new Promise<void>((resolve, reject) => {
    const compiler = webpack({ mode: 'development', target: 'web', devtool: false, entry,
      plugins: [new webpack.DefinePlugin({ process: JSON.stringify({ env: { NODE_ENV: 'development' }, browser: true }) })],
      output: { path: directory, filename: 'review.js' }, resolve: { extensions: ['.ts', '.tsx', '.js'], alias },
      module: { rules: [{ test: /\.tsx?$/, exclude: resource => resource.includes('node_modules') && !resource.startsWith(directory), use: loader }] },
    })
    compiler.run((error, stats) => compiler.close(() => {
      if (error) reject(error)
      else if (stats?.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })))
      else resolve()
    }))
  })
  bundle = fs.readFileSync(path.join(directory, 'review.js'), 'utf8')
  css = (await postcss([tailwindcss(path.resolve('tailwind.config.ts'))]).process(fs.readFileSync('src/app/globals.css', 'utf8'), { from: path.resolve('src/app/globals.css') })).css
})

test.afterAll(() => {
  if (directory && path.dirname(path.resolve(directory)) === path.resolve('node_modules/.cache') && path.basename(directory).startsWith('go-live-intake-')) fs.rmSync(directory, { recursive: true, force: true })
})

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><div id="root"></div></body></html>' }))
  await page.goto('https://app.example.test/')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: bundle })
})

test('server-seeded lead table and Add Lead share choices without a browser branch read', async ({ page }) => {
  await page.evaluate(() => (window as any).mountLeadTable(false, true))
  await expect(page.getByRole('combobox', { name: 'Filter leads by branch' })).toBeEnabled()
  await expect(page.getByRole('combobox', { name: 'Filter leads by branch' }).locator('option')).toHaveText(['All branches', 'Main (default)', 'West'])
  await expect(page.getByText('Loading branch choices…')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add Lead', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Branch', { exact: true })).toHaveValue('96000000-0000-4000-8000-000000000001')
  await page.getByLabel('First Name').fill('Synthetic')
  await page.getByLabel('Last Name').fill('Lead')
  await page.getByLabel('Branch', { exact: true }).focus()
  await page.keyboard.press('End'); await page.keyboard.press('Enter')
  await expect(page.getByLabel('Branch', { exact: true })).toHaveValue('96000000-0000-4000-8000-000000000002')
  await page.getByRole('button', { name: 'Add Lead', exact: true }).last().click()
  await expect.poll(() => page.evaluate(() => (window as any).intakeReview.writes.length)).toBe(1)
  expect(await page.evaluate(() => (window as any).intakeReview.options)).toBe(0)
  expect(await page.evaluate(() => (window as any).intakeReview.writes[0])).toMatchObject({ kind: 'lead', data: { branchId: '96000000-0000-4000-8000-000000000002' } })
})

test('client intake accepts names alone and keyboard submission', async ({ page }) => {
  await page.evaluate(() => (window as any).mountIntake('client'))
  await page.getByLabel('First Name').fill('Synthetic')
  await page.getByLabel('Last Name').fill('Client')
  await page.getByRole('button', { name: 'Add Client', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => (window as any).intakeReview.closed)).toBe(2)
  expect(await page.evaluate(() => (window as any).intakeReview.writes)).toEqual([{ kind: 'client', data: expect.objectContaining({ first_name: 'Synthetic', last_name: 'Client', email_address: '', street_address: '' }) }])
})

test('lead conversion navigates straight to the new client without another form',async({page})=>{
  await page.evaluate(()=>(window as any).mountLeadDetail())
  await page.getByRole('button',{name:'Convert to Client',exact:true}).focus()
  await page.keyboard.press('Enter')
  await expect.poll(()=>page.evaluate(()=>(window as any).intakeReview.routes)).toEqual(['/pages/agency/clients/96000000-0000-4000-8000-000000000030'])
  expect(await page.evaluate(()=>(window as any).intakeReview.writes)).toEqual([{kind:'direct-conversion',data:{leadId:'96000000-0000-4000-8000-000000000010',confirmPossibleDuplicate:false}}])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('supplied invalid email is associated inline; a server error keeps entered values', async ({ page }) => {
  await page.evaluate(() => (window as any).mountIntake('client'))
  await page.getByLabel('First Name').fill('Synthetic')
  await page.getByLabel('Last Name').fill('Client')
  await page.getByLabel('Email Address').fill('invalid')
  await page.getByRole('button', { name: 'Add Client', exact: true }).click()
  await expect(page.getByLabel('Email Address')).toHaveAttribute('aria-invalid', 'true')
  expect(await page.evaluate(() => (window as any).intakeReview.writes)).toHaveLength(0)
  await page.getByLabel('Email Address').fill('')
  await page.getByLabel('Email Address').blur()
  await expect(page.getByLabel('Email Address')).toHaveAttribute('aria-invalid', 'false')
  await page.evaluate(() => { (window as any).intakeReview.error = true })
  await page.getByRole('button', { name: 'Add Client', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).intakeReview.writes.length)).toBe(1)
  await expect(page.getByRole('alert')).toHaveText('Synthetic server validation')
  await expect(page.getByLabel('First Name')).toHaveValue('Synthetic')
})

test('lead creation selects an agency branch using the keyboard without a Price field', async ({ page }) => {
  await page.evaluate(() => (window as any).mountIntake('lead'))
  await expect(page.getByLabel(/^Branch/)).toBeEnabled()
  await expect(page.getByLabel('Branch', { exact: true })).toHaveValue('96000000-0000-4000-8000-000000000001')
  await expect(page.getByLabel('Branch', { exact: true }).locator('option')).toHaveText(['Main (default)','West'])
  await page.getByLabel('First Name').fill('Synthetic')
  await page.getByLabel('Last Name').fill('Lead')
  await page.getByLabel('Branch', { exact: true }).focus()
  await page.keyboard.press('End'); await page.keyboard.press('Enter')
  await expect(page.getByLabel('Price ($)', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Add Lead', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).intakeReview.writes.length)).toBe(1)
  expect(await page.evaluate(() => (window as any).intakeReview.writes[0])).toMatchObject({ kind: 'lead', data: { branchId: '96000000-0000-4000-8000-000000000002' } })
  expect(await page.evaluate(() => (window as any).intakeReview.writes[0].data)).not.toHaveProperty('price')
  expect(await page.evaluate(() => (window as any).intakeReview.options)).toBe(1)
})

test('single-branch intake shows and submits the actual default once',async({page})=>{
  await page.evaluate(()=>{(window as any).intakeReview.singleBranch=true;(window as any).mountIntake('lead')})
  const branch=page.getByLabel('Branch',{exact:true})
  await expect(branch).toHaveValue('96000000-0000-4000-8000-000000000001')
  await expect(branch.locator('option')).toHaveText(['Main (default)'])
  await page.screenshot({path:path.resolve('node_modules/.cache/synthetic-single-branch-lead.png')})
  await page.getByLabel('First Name').fill('Synthetic')
  await page.getByLabel('Last Name').fill('Lead')
  await page.getByRole('button',{name:'Add Lead',exact:true}).focus()
  await page.keyboard.press('Enter')
  await expect.poll(()=>page.evaluate(()=>(window as any).intakeReview.writes.length)).toBe(1)
  expect(await page.evaluate(()=>(window as any).intakeReview.writes[0])).toMatchObject({kind:'lead',data:{branchId:'96000000-0000-4000-8000-000000000001'}})
})

test('existing agency lead preserves its stored Price by omitting it from edits', async ({ page }) => {
  await page.evaluate(() => (window as any).mountIntake('lead-edit'))
  await expect(page.getByLabel('Price ($)', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel(/^Branch/)).toBeEnabled()
  await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).intakeReview.writes.length)).toBe(1)
  expect(await page.evaluate(() => (window as any).intakeReview.writes[0])).toMatchObject({ kind: 'edit', data: { branchId: '96000000-0000-4000-8000-000000000001' } })
  expect(await page.evaluate(() => (window as any).intakeReview.writes[0].data)).not.toHaveProperty('price')
})

test('synthetic before/after client form retains field order and removes optional required markers', async ({ page }, testInfo) => {
  await page.evaluate(() => (window as any).mountIntake('client-baseline'))
  await expect(page.getByLabel('First Name')).toBeVisible()
  const beforeOrder = await page.locator('input,select,textarea').evaluateAll(elements => elements.map(element => element.id))
  await page.screenshot({ path: testInfo.outputPath('synthetic-client-before.png'), fullPage: true })
  await page.evaluate(() => (window as any).mountIntake('client'))
  await expect(page.getByLabel('First Name')).toBeVisible()
  expect(await page.locator('input,select,textarea').evaluateAll(elements => elements.map(element => element.id))).toEqual(beforeOrder)
  expect(await page.locator('[required]').evaluateAll(elements => elements.map(element => element.id))).toEqual(['first_name', 'last_name'])
  await page.screenshot({ path: testInfo.outputPath('synthetic-client-after.png'), fullPage: true })
})

test('stage reorder arrows use visible blue, darker hover and keyboard activation with unchanged locked stages', async ({ page }, testInfo) => {
  await page.evaluate(() => (window as any).mountIntake('stages-baseline'))
  await expect(page.getByRole('button', { name: 'Closed \u2013 Signed', exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('synthetic-stages-before.png'), fullPage: true })
  await page.evaluate(() => (window as any).mountIntake('stages'))
  await expect(page.getByRole('button', { name: 'Closed – Signed', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Closed – Not Signed', exact: true })).toBeDisabled()
  const up = page.getByRole('button', { name: 'Move Quoted up', exact: true })
  expect(await up.evaluate(element => getComputedStyle(element).color)).toBe('rgb(79, 102, 232)')
  await up.hover()
  await expect.poll(() => up.evaluate(element => getComputedStyle(element).color)).toBe('rgb(64, 84, 204)')
  await page.screenshot({ path: testInfo.outputPath('synthetic-stages-after.png'), fullPage: true })
  await up.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => (window as any).intakeReview.orders)).toEqual([['entry', 'quoted', 'contacted', 'won', 'lost']])
  await expect(page.getByRole('button', { name: 'Move Quoted up', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Move Closed – Signed down', exact: true })).toBeDisabled()
})


test('status changes require a reason, support keyboard save and return focus',async({page})=>{
  await page.evaluate(()=>(window as any).mountStatus())
  await page.getByRole('button',{name:'Change status',exact:true}).click()
  await expect(page.getByRole('dialog',{name:'Change Client Status'})).toBeVisible()
  await expect(page.getByRole('combobox',{name:/^Status/})).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByRole('button',{name:'Cancel',exact:true})).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('combobox',{name:/^Status/})).toBeFocused()
  await page.getByRole('combobox',{name:/^Status/}).selectOption('on_hold')
  await page.getByRole('button',{name:'Save Status'}).click()
  await expect(page.getByText('A reason is required for On Hold or Inactive.')).toBeVisible()
  expect(await page.evaluate(()=>(window as any).intakeReview.writes)).toHaveLength(0)
  await page.getByLabel('Reason',{exact:false}).fill('Synthetic temporary hold')
  await page.getByLabel('Reason',{exact:false}).blur()
  await expect(page.getByLabel('Reason',{exact:false})).toHaveAttribute('aria-invalid','false')
  await page.screenshot({path:test.info().outputPath('synthetic-client-status-dialog.png')})
  await page.getByRole('button',{name:'Save Status'}).focus()
  await page.keyboard.press('Enter')
  await expect.poll(()=>page.evaluate(()=>(window as any).intakeReview.savedStatus)).toBe('on_hold')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Change status',exact:true})).toBeFocused()
})

test('cancel leaves status untouched; failed save keeps the dialog and entered reason',async({page})=>{
  await page.evaluate(()=>(window as any).mountStatus())
  await page.getByRole('button',{name:'Change status',exact:true}).click()
  await page.getByRole('combobox',{name:/^Status/}).selectOption('inactive')
  await page.getByLabel('Reason',{exact:false}).fill('Synthetic reason')
  await page.getByRole('button',{name:'Cancel',exact:true}).click()
  expect(await page.evaluate(()=>(window as any).intakeReview.writes)).toHaveLength(0)
  await page.getByRole('button',{name:'Change status',exact:true}).click()
  await page.getByRole('combobox',{name:/^Status/}).selectOption('inactive')
  await page.getByLabel('Reason',{exact:false}).fill('Synthetic retained input')
  await page.evaluate(()=>(window as any).intakeReview.error=true)
  await page.getByRole('button',{name:'Save Status'}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).intakeReview.writes.length)).toBe(1)
  await expect(page.getByRole('dialog',{name:'Change Client Status'})).toBeVisible()
  await expect(page.getByLabel('Reason',{exact:false})).toHaveValue('Synthetic retained input')
  expect(await page.evaluate(()=>(window as any).intakeReview.savedStatus)).toBeUndefined()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})


test('lead toolbar contains the branch filter and keeps search/filters while hiding Price',async({page})=>{
  await page.evaluate(()=>(window as any).mountLeadTable(true))
  await expect(page.getByRole('columnheader',{name:'Price',exact:true})).toBeVisible()
  await page.screenshot({path:test.info().outputPath('synthetic-lead-table-before.png')})
  await page.evaluate(()=>(window as any).mountLeadTable(false))
  await expect(page.getByRole('columnheader',{name:'Price',exact:true})).toHaveCount(0)
  const branch=page.getByRole('combobox',{name:'Filter leads by branch'})
  await expect(branch).toBeVisible()
  await expect(branch.getByRole('option',{name:'West',exact:true})).toHaveCount(1)
  await expect.poll(()=>page.evaluate(()=>(window as any).intakeReview.options)).toBe(1)
  await branch.focus()
  await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter')
  await expect(branch).toHaveValue('96000000-0000-4000-8000-000000000002')
  await expect.poll(()=>page.evaluate(()=>(window as any).intakeReview.routes.length)).toBeGreaterThan(0)
  const url=new URL(await page.evaluate(()=>(window as any).intakeReview.routes.at(-1)),'https://app.example.test')
  expect(url.searchParams.get('branch')).toBe('96000000-0000-4000-8000-000000000002')
  expect(url.searchParams.get('q')).toBe('Synthetic')
  expect(url.searchParams.get('serviceType')).toBe('other')
  expect(url.searchParams.get('source')).toBe('Phone')
  expect(url.searchParams.has('page')).toBe(false)
  await page.screenshot({path:test.info().outputPath('synthetic-lead-table-after.png')})
})


test('one shared editor preserves contact values and saves the selected stage with a clear Signed decision',async({page},testInfo)=>{
  await page.evaluate(()=>(window as any).mountLeadDetail())
  await expect(page.getByRole('button',{name:'Edit',exact:true})).toHaveCount(1)
  await expect(page.getByText(/Archiving preserves the Signed outcome/)).toBeVisible()
  await expect(page.getByRole('button',{name:'Archive Lead',exact:true})).toHaveCount(1)
  await page.getByRole('button',{name:'Edit',exact:true}).click()
  await expect(page.getByLabel('Name',{exact:true})).toHaveValue('Synthetic Representative')
  await expect(page.getByLabel('Stage',{exact:true})).toHaveValue('closed_signed')
  await page.getByLabel('Name',{exact:true}).fill('Updated Synthetic Representative')
  await page.getByLabel('Stage',{exact:true}).selectOption('new')
  await page.getByLabel('Stage',{exact:true}).focus()
  await page.keyboard.press('End'); await page.keyboard.press('Enter')
  await expect(page.getByLabel('Stage',{exact:true})).toHaveValue('closed_signed')
  await page.screenshot({path:testInfo.outputPath('synthetic-unified-lead-editor-desktop.png'),fullPage:true})
  await page.getByRole('button',{name:'Save Changes',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).intakeReview.writes.length)).toBe(1)
  expect(await page.evaluate(()=>(window as any).intakeReview.writes[0])).toMatchObject({kind:'edit',data:{stage:'closed_signed',patientDetails:{pocName:'Updated Synthetic Representative',pocEmail:'representative@example.test',startDate:'2026-12-10'}}})
})

test('the consolidated lead editor remains scrollable and saveable on a narrow screen',async({page},testInfo)=>{
  await page.setViewportSize({width:390,height:844})
  await page.evaluate(()=>(window as any).mountIntake('lead-edit'))
  await expect(page.getByRole('button',{name:'Save Changes',exact:true})).toBeEnabled()
  await page.getByLabel('Name',{exact:true}).fill('Mobile Synthetic Representative')
  await page.getByRole('button',{name:'Save Changes',exact:true}).scrollIntoViewIfNeeded()
  await page.screenshot({path:testInfo.outputPath('synthetic-unified-lead-editor-mobile.png'),fullPage:true})
  await page.getByRole('button',{name:'Save Changes',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).intakeReview.writes.length)).toBe(1)
  expect(await page.evaluate(()=>(window as any).intakeReview.writes[0].data.patientDetails.pocName)).toBe('Mobile Synthetic Representative')
})
