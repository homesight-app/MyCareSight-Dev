import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import webpack from 'webpack'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'

const contractBaseline = process.env.CONTRACT_REVIEW_BASELINE === '1'
let directory: string, bundle: string, css: string
test.beforeAll(async () => {
  const cache = path.resolve('node_modules/.cache')
  fs.mkdirSync(cache, { recursive: true })
  directory = fs.mkdtempSync(path.join(cache, 'capability-enforcement-'))
  const loader = path.join(directory, 'loader.cjs')
  const prior = contractBaseline ? { [path.resolve('src/components/ClientServiceContracts.tsx')]: execFileSync('git',['show','HEAD:src/components/ClientServiceContracts.tsx'],{encoding:'utf8'}) } : {}
  fs.writeFileSync(loader, `const ts=require(${JSON.stringify(require.resolve('typescript'))});const prior=${JSON.stringify(prior)};module.exports=function(source){return ts.transpileModule(prior[this.resourcePath]??source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`)
  const adapters = path.join(directory, 'adapters.js')
  fs.writeFileSync(adapters, `window.capabilityReview={writes:[],navigations:[],locked:0};export const toast={error(){},success(){}};export function useRouter(){return {refresh(){},push(url){window.capabilityReview.navigations.push(url)}}};export function usePathname(){return '/pages/agency/leads'};export const signOut='https://app.example.test/synthetic-logout';export async function createPlan(input){window.capabilityReview.writes.push(input);return {success:true}};export const updatePlan=createPlan;export async function deletePlan(){return {success:true}}`)
  const entry = path.join(directory, 'entry.js')
  const contractsAdapter = path.join(directory, 'contracts.js')
  fs.writeFileSync(contractsAdapter, `
    const id=n=>'95000000-0000-4000-8000-'+String(n).padStart(12,'0');
    window.contractReview={queries:[],details:0,codes:0,saves:[],changes:[],fail:false,navigationQueries:[]};
    let rows=Array.from({length:60},(_,n)=>({id:id(n+1),patient_id:id(100),contract_name:'Synthetic Contract '+String(n+1).padStart(2,'0'),contract_type:'Private Pay',service_type:n%2?'skilled':'non_skilled',billing_code_id:id(101),bill_rate:42,bill_unit_type:'hour',weekly_hours_limit:20,effective_date:'2026-01-01',end_date:null,status:'active',created_at:'2026-01-01',phase:n<2?'current':'ended'}));
    let nextId=200;window.resetContractReviewRows=()=>{rows=[]};
    export async function listClientContractsAction(input){window.contractReview.queries.push(input);if(window.contractReview.fail)return {success:false,error:'Synthetic unavailable'};let found=rows.filter(r=>r.contract_name.toLowerCase().includes(input.search.toLowerCase())&&(input.serviceType==='all'||r.service_type===input.serviceType)&&(input.phase==='all'||r.phase===input.phase));if(input.sort==='name')found=found.sort((a,b)=>a.contract_name.localeCompare(b.contract_name)*(input.dir==='asc'?1:-1));return {success:true,data:{rows:found.slice(input.page*25,input.page*25+25),totalCount:found.length,summary:[]}}}
    export async function readContractEditorAction(patientId,contractId){window.contractReview.details++;return {success:true,data:{...rows.find(r=>r.id===contractId),note:'Synthetic draft note'}}}
    export async function contractBillingOptionsAction(){window.contractReview.codes++;return {success:true,data:[{id:id(101),code:'S5125',name:'Synthetic code',unit_type:'hour'}]}}
    export async function saveClientContractAction(input){window.contractReview.saves.push(input);const saved={...input,id:input.id||id(nextId++),status:input.status||'active',created_at:'2026-01-01',phase:input.status==='inactive'?'ended':'current'};rows=input.id?rows.map(r=>r.id===input.id?saved:r):[...rows,saved];return {success:true,data:saved}}
    export async function changeClientContractAction(contractId,operation){window.contractReview.changes.push({contractId,operation});rows=operation==='delete'?rows.filter(r=>r.id!==contractId):rows.map(r=>r.id===contractId?{...r,status:operation,phase:operation==='active'?'current':'ended'}:r);return {success:true}}
    export async function readClientNavigationAction(input){window.contractReview.navigationQueries.push(input);const found=rows.filter(r=>r.contract_name.toLowerCase().includes(input.search.toLowerCase())).map(r=>({id:r.id,first_name:'Synthetic',last_name:r.contract_name}));return {success:true,data:{previousId:id(2),nextId:id(3),rows:input.includeList?found.slice(input.page*50,input.page*50+50):[],totalCount:input.includeList?found.length:0}}}
    // Documents have their own browser suite. Keep imported server actions out
    // of this browser bundle and fail if an unopened document surface calls one.
    const unexpectedDocumentAction=async()=>{throw new Error('Unexpected document action in capability test')};
    export {unexpectedDocumentAction as listClientDocumentsAction,unexpectedDocumentAction as commitClientDocumentAction,unexpectedDocumentAction as removeClientDocumentAction};
  `)
  fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';
    import Plans from '@/components/PlanManagementContent';import Tabs from '@/components/ClientDetailTabs';import Contracts from '@/components/ClientServiceContracts';import Navigation from '@/components/ClientRecordNavigation';import UserDropdown from '@/components/UserDropdown';
    const root=createRoot(document.getElementById('root'));
    const tabs=[{id:'overview',label:'Overview'},{id:'contracts',label:'Service Contracts'},{id:'schedule',label:'Schedule'},{id:'adls',label:'Non-Skilled Tasks'},{id:'skilled-tasks',label:'Skilled Tasks'}];
    window.mountCapabilityReview=mode=>root.render(mode==='user'?React.createElement(UserDropdown,{user:{email:'synthetic@example.test'},profile:{full_name:'Synthetic Admin',role:'company_owner'},profileUrl:'/pages/agency/profile',changePasswordUrl:'/pages/auth/change-password'}):mode==='navigation'?React.createElement(Navigation,{client:{id:'95000000-0000-4000-8000-000000000100',first_name:'Synthetic',last_name:'Client',previous_client_id:'95000000-0000-4000-8000-000000000002',next_client_id:'95000000-0000-4000-8000-000000000003'},tab:'contracts'}):mode==='contracts'?React.createElement(Contracts,{patientId:'95000000-0000-4000-8000-000000000100'}):mode.startsWith('tabs')?React.createElement(Tabs,{tabs,activeTab:'overview',canUseCareOperations:mode==='tabs-allowed',onNavigate:id=>window.capabilityReview.navigations.push(id),onLocked:()=>window.capabilityReview.locked++}):React.createElement(Plans,{plans:mode==='legacy'?[{id:'94000000-0000-4000-8000-000000000001',name:'Synthetic legacy plan',description:null,sort_order:0,plan_capabilities:[{capability_key:'care_operations'}]}]:[]}));`)
  await new Promise<void>((resolve, reject) => {
    const compiler = webpack({ mode: 'development', target: 'web', devtool: false, entry,
      plugins: [new webpack.DefinePlugin({ process: JSON.stringify({ env: { NODE_ENV: 'development' }, browser: true }) })],
      output: { path: directory, filename: 'review.js' },
      resolve: { extensions: ['.ts','.tsx','.js'], alias: { '@/app/actions/client-documents$': contractsAdapter, '@/app/actions/client-navigation$': contractsAdapter, '@/app/actions/auth$': adapters, '@/app/actions/client-contracts$': contractsAdapter, '@/app/actions/feature-plans$': adapters, 'next/navigation$': adapters, 'sonner$': adapters, '@': path.resolve('src') } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: loader }] },
    })
    compiler.run((error, stats) => compiler.close(() => {
      if (error) reject(error)
      else if (stats?.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })))
      else resolve()
    }))
  })
  bundle = fs.readFileSync(path.join(directory,'review.js'),'utf8')
  css = (await postcss([tailwindcss(path.resolve('tailwind.config.ts'))]).process(fs.readFileSync('src/app/globals.css','utf8'), { from: path.resolve('src/app/globals.css') })).css
})
test.afterAll(() => {
  if (directory && path.dirname(path.resolve(directory)) === path.resolve('node_modules/.cache') && path.basename(directory).startsWith('capability-enforcement-')) fs.rmSync(directory,{recursive:true,force:true})
})
test.beforeEach(async ({ page }) => {
  await page.route('**/*',route => route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><main style="padding:24px"><div id="root"></div></main></body></html>'}))
  await page.goto('https://app.example.test/')
  await page.addStyleTag({content:css})
  await page.addScriptTag({content:bundle})
})

test('keyboard selection adds the prerequisite and prevents removing it while Care Operations remains selected', async ({ page }) => {
  await page.evaluate(() => (window as any).mountCapabilityReview('plans'))
  await page.getByRole('button',{name:'New Plan'}).click()
  await page.getByLabel('Plan Name').fill('Synthetic comprehensive plan')
  const care=page.getByRole('checkbox',{name:/^Care Operations/}), clients=page.getByRole('checkbox',{name:/^Client Management/})
  await care.focus(); await page.keyboard.press('Space')
  await expect(clients).toBeChecked(); await expect(clients).toBeDisabled()
  await page.screenshot({path:'node_modules/.cache/capability-enforcement-desktop.png'})
  await page.keyboard.press('Space')
  await expect(clients).toBeEnabled(); await expect(clients).toBeChecked()
  await clients.uncheck(); await expect(clients).not.toBeChecked()
  await care.check()
  await page.getByRole('button',{name:'Create Plan'}).click()
  await expect.poll(() => page.evaluate(() => (window as any).capabilityReview.writes.length)).toBe(1)
  expect(await page.evaluate(() => (window as any).capabilityReview.writes[0].capabilityKeys)).toEqual(expect.arrayContaining(['client_management','care_operations']))
})

test('legacy plans require explicit repair; opening or submitting does not grant the missing capability', async ({ page }) => {
  await page.evaluate(() => (window as any).mountCapabilityReview('legacy'))
  await expect(page.getByText('Missing Client Management required by Care Operations.')).toBeVisible()
  await page.getByRole('button',{name:'Actions for Synthetic legacy plan'}).click()
  await page.getByRole('menuitem',{name:'Edit Plan'}).click()
  const clients=page.getByRole('checkbox',{name:/^Client Management/})
  await expect(clients).not.toBeChecked()
  await page.getByRole('button',{name:'Save Changes'}).click()
  await expect(page.getByText('Care Operations requires Client Management.')).toBeVisible()
  expect(await page.evaluate(() => (window as any).capabilityReview.writes.length)).toBe(0)
  await clients.check()
  await page.getByRole('button',{name:'Save Changes'}).click()
  await expect.poll(() => page.evaluate(() => (window as any).capabilityReview.writes.length)).toBe(1)
})

test('three care tabs show keyboard-accessible locks while Contracts remains available with Client Management', async ({ page }) => {
  await page.evaluate(() => (window as any).mountCapabilityReview('tabs'))
  for(const name of ['Schedule','Non-Skilled Tasks','Skilled Tasks']) {
    await page.getByRole('button',{name:name+' (locked)',exact:true}).focus()
    await page.keyboard.press('Enter')
  }
  expect(await page.evaluate(() => (window as any).capabilityReview.locked)).toBe(3)
  expect(await page.evaluate(() => (window as any).capabilityReview.navigations)).toEqual([])
  await page.getByRole('button',{name:'Overview',exact:true}).click()
  await page.getByRole('button',{name:'Service Contracts',exact:true}).click()
  expect(await page.evaluate(() => (window as any).capabilityReview.navigations)).toEqual(['overview','contracts'])
})

test('eligible agencies retain all four navigation actions', async ({ page }) => {
  await page.evaluate(() => (window as any).mountCapabilityReview('tabs-allowed'))
  for(const name of ['Service Contracts','Schedule','Non-Skilled Tasks','Skilled Tasks']) await page.getByRole('button',{name,exact:true}).click()
  expect(await page.evaluate(() => (window as any).capabilityReview.navigations)).toEqual(['contracts','schedule','adls','skilled-tasks'])
  expect(await page.evaluate(() => (window as any).capabilityReview.locked)).toBe(0)
})

test('client picker defers its bounded list and supports search, pagination and tab-preserving navigation',async({page})=>{
  await page.evaluate(()=>(window as any).mountCapabilityReview('navigation'))
  await expect(page.getByRole('button',{name:'Next client',exact:true})).toBeEnabled()
  expect(await page.evaluate(()=>(window as any).contractReview.navigationQueries)).toEqual([])
  await page.getByRole('button',{name:'Choose client: Synthetic Client'}).click()
  await expect(page.getByRole('button',{name:'Open Synthetic Synthetic Contract 01',exact:true})).toBeVisible()
  await page.getByRole('button',{name:/Next/}).last().click()
  await expect(page.getByRole('button',{name:'Open Synthetic Synthetic Contract 51',exact:true})).toBeVisible()
  await page.getByRole('textbox',{name:'Search clients',exact:true}).fill('Contract 59')
  await expect(page.getByRole('button',{name:'Open Synthetic Synthetic Contract 59',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Open Synthetic Synthetic Contract 59',exact:true}).focus()
  await page.keyboard.press('Enter')
  await expect.poll(()=>page.evaluate(()=>(window as any).capabilityReview.navigations)).toEqual(['/pages/agency/clients/95000000-0000-4000-8000-000000000059?tab=contracts'])
})

test('the user dropdown places Logout below Change Password and supports keyboard form submission',async({page})=>{
  await page.evaluate(()=>(window as any).mountCapabilityReview('user'))
  await page.getByRole('button',{name:/Synthetic Admin/}).click()
  const password=page.getByRole('button',{name:'Change Password',exact:true}),logout=page.getByRole('button',{name:'Logout',exact:true})
  expect((await logout.boundingBox())!.y).toBeGreaterThan((await password.boundingBox())!.y)
  await logout.focus();await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/^https:\/\/app\.example\.test\/synthetic-logout\??$/)
})

test('contracts use the standard toolbar and server pagination without loading editor data',async({page})=>{
  await page.evaluate(()=>(window as any).mountCapabilityReview('contracts'))
  await expect(page.getByRole('button',{name:'Open Synthetic Contract 01',exact:true})).toBeVisible()
  expect(await page.evaluate(()=>(window as any).contractReview.details)).toBe(0)
  expect(await page.evaluate(()=>(window as any).contractReview.codes)).toBe(0)
  await page.screenshot({path:'node_modules/.cache/service-contracts-desktop'+(contractBaseline?'-before':'-after')+'.png'})
  await page.getByRole('button',{name:/Next/}).click()
  await expect(page.getByRole('button',{name:'Open Synthetic Contract 26',exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Open Synthetic Contract 01',exact:true})).toHaveCount(0)
  await page.getByRole('textbox',{name:'Search contracts'}).fill('Contract 59')
  await expect(page.getByRole('button',{name:'Open Synthetic Contract 59',exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:/Next/})).toBeDisabled()
  await page.getByRole('textbox',{name:'Search contracts'}).fill('')
  await page.getByRole('combobox',{name:'Service type'}).selectOption('skilled')
  await expect.poll(()=>page.evaluate(()=>(window as any).contractReview.queries.at(-1).serviceType)).toBe('skilled')
  await page.setViewportSize({width:390,height:844})
  await expect(page.getByRole('button',{name:'Add Contract'})).toBeInViewport()
  await page.screenshot({path:'node_modules/.cache/service-contracts-narrow.png'})
})

test('create validates hours and saves without a billing code while its disabled field remains visible',async({page})=>{
  await page.evaluate(()=>(window as any).mountCapabilityReview('contracts'))
  await page.getByRole('button',{name:'Add Contract'}).click()
  await expect(page.getByLabel('Billing code',{exact:true})).toBeDisabled()
  expect(await page.evaluate(()=>(window as any).contractReview.codes)).toBe(0)
  await page.getByLabel('Weekly hours limit',{exact:true}).fill('169')
  await page.getByRole('button',{name:'Save Contract'}).click()
  await expect(page.getByLabel('Weekly hours limit',{exact:true})).toHaveAttribute('aria-invalid','true')
  expect(await page.evaluate(()=>(window as any).contractReview.saves.length)).toBe(0)
  await page.getByLabel('Contract name',{exact:true}).fill('Synthetic new contract')
  await page.getByLabel('Weekly hours limit',{exact:true}).fill('40')
  await page.getByLabel('Weekly hours limit',{exact:true}).blur()
  await expect(page.getByLabel('Weekly hours limit',{exact:true})).toHaveAttribute('aria-invalid','false')
  await page.getByRole('button',{name:'Save Contract'}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).contractReview.saves.length)).toBe(1)
  expect(await page.evaluate(()=>(window as any).contractReview.saves[0])).toMatchObject({weekly_hours_limit:40,billing_code_id:null})
  await expect(page.getByRole('button',{name:'Save Contract'})).toHaveCount(0)
})

test('row editing allows all business fields while keeping Billing code disabled',async({page})=>{
  await page.evaluate(()=>(window as any).mountCapabilityReview('contracts'))
  await page.getByRole('button',{name:'Open Synthetic Contract 01',exact:true}).click()
  await expect(page.getByLabel('Notes',{exact:true})).toHaveValue('Synthetic draft note')
  await expect(page.getByLabel('Billing code',{exact:true})).toBeDisabled()
  expect(await page.evaluate(()=>(window as any).contractReview.details)).toBe(1)
  expect(await page.evaluate(()=>(window as any).contractReview.codes)).toBe(0)
  await page.getByLabel('Contract name',{exact:true}).fill('Synthetic edited contract')
  await page.getByLabel('Billing rate ($)',{exact:true}).fill('55')
  await page.getByLabel(/^Contract type/).selectOption('Insurance')
  await page.getByLabel(/^Service type\s*\*$/).selectOption('skilled')
  await page.getByLabel(/^Bill unit/).selectOption('visit')
  await page.getByLabel('Weekly hours limit',{exact:true}).fill('33')
  await page.getByLabel(/^Effective date/).fill('2026-02-01')
  await page.getByLabel('Status',{exact:true}).selectOption('inactive')
  await page.screenshot({path:'node_modules/.cache/service-contracts-editable-fields.png'})
  await page.getByRole('button',{name:'Save Contract'}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).contractReview.saves.length)).toBe(1)
  const saved=await page.evaluate(()=>(window as any).contractReview.saves[0])
  expect(saved).toMatchObject({id:'95000000-0000-4000-8000-000000000001',bill_rate:55,note:'Synthetic draft note',contract_type:'Insurance',service_type:'skilled',bill_unit_type:'visit',weekly_hours_limit:33,effective_date:'2026-02-01',status:'inactive'})
  expect(saved).not.toHaveProperty('created_at')
})

test('status and delete retain explicit actions and confirmed deletion',async({page})=>{
  await page.evaluate(()=>(window as any).mountCapabilityReview('contracts'))
  await page.getByRole('button',{name:'Actions for Synthetic Contract 01',exact:true}).click()
  await page.getByRole('menuitem',{name:'Set Inactive',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).contractReview.changes.length)).toBe(1)
  await page.getByRole('button',{name:'Actions for Synthetic Contract 01',exact:true}).click()
  page.once('dialog',dialog=>dialog.accept())
  await page.getByRole('menuitem',{name:'Delete Contract',exact:true}).click()
  await expect(page.getByRole('button',{name:'Open Synthetic Contract 01',exact:true})).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).contractReview.changes.at(-1).operation)).toBe('delete')
})

for(const service of ['non_skilled','skilled'])test(`concurrent ${service} contracts keep independent visible caps and editable service types`,async({page})=>{
  await page.evaluate(()=>{(window as any).resetContractReviewRows();(window as any).mountCapabilityReview('contracts')})
  await expect(page.getByText('No contracts match these filters.')).toBeVisible()
  for(const [index,hours] of [22,29].entries()){
    await page.getByRole('button',{name:'Add Contract',exact:true}).focus()
    await page.keyboard.press('Enter')
    await page.getByLabel('Contract name',{exact:true}).fill(`Synthetic concurrent ${index+1}`)
    await page.getByLabel(/^Service type\s*\*$/).selectOption(service)
    await page.getByLabel('Billing rate ($)',{exact:true}).fill(String(40+index*20))
    await page.getByLabel('Weekly hours limit',{exact:true}).fill(String(hours))
    await page.getByLabel(/^Effective date/).fill(index?'2026-02-01':'2026-01-01')
    await page.getByRole('button',{name:'Save Contract',exact:true}).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('button',{name:`Open Synthetic concurrent ${index+1}`,exact:true})).toBeVisible()
  }
  for(const [index,hours] of [22,29].entries()){
    const row=page.getByRole('row').filter({hasText:`Synthetic concurrent ${index+1}`})
    await expect(row.getByText('active',{exact:true})).toBeVisible()
    await expect(row.getByText('current',{exact:true})).toBeVisible()
    await expect(row.getByText(service==='skilled'?'Skilled':'Non-Skilled',{exact:true})).toBeVisible()
    await expect(row.getByText(String(hours),{exact:true})).toBeVisible()
  }
  await expect(page.getByRole('heading',{name:'Latest contracted weekly hours'})).toHaveCount(0)
  await page.getByRole('button',{name:'Open Synthetic concurrent 1',exact:true}).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel(/^Service type\s*\*$/)).toHaveValue(service)
  await expect(page.getByLabel('End date',{exact:true})).toHaveValue('')
  await expect(page.getByLabel('Weekly hours limit',{exact:true})).toHaveValue('22')
  await page.getByRole('button',{name:'Cancel',exact:true}).click()
  await page.screenshot({path:`node_modules/.cache/concurrent-contracts-${service}.png`,fullPage:true})
})

test('failed contract reads show a local retry without stale rows',async({page})=>{
  await page.evaluate(()=>{(window as any).contractReview.fail=true;(window as any).mountCapabilityReview('contracts')})
  await expect(page.getByText('Synthetic unavailable')).toBeVisible()
  await page.evaluate(()=>(window as any).contractReview.fail=false)
  await page.getByRole('button',{name:'Retry',exact:true}).click()
  await expect(page.getByRole('button',{name:'Open Synthetic Contract 01',exact:true})).toBeVisible()
})

test('dependency explanation remains visible in a narrow plan editor', async ({ page }) => {
  await page.setViewportSize({width:390,height:844})
  await page.evaluate(() => (window as any).mountCapabilityReview('plans'))
  await page.getByRole('button',{name:'New Plan'}).click()
  await page.getByRole('checkbox',{name:/^Care Operations/}).check()
  await expect(page.getByText('Required by Care Operations.')).toBeVisible()
  await expect(page.getByRole('button',{name:'Create Plan'})).toBeInViewport()
  await page.screenshot({path:'node_modules/.cache/capability-enforcement-narrow.png'})
})
