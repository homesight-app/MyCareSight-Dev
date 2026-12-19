import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import webpack from 'webpack'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'

const baseline = process.env.PROFILE_REVIEW_BASELINE === '1'
let directory: string, bundle: string, css: string
test.beforeAll(async () => {
  const cache = path.resolve('node_modules/.cache')
  fs.mkdirSync(cache, { recursive: true })
  directory = fs.mkdtempSync(path.join(cache, 'client-profile-'))
  const loader = path.join(directory, 'loader.cjs'), adapter = path.join(directory, 'adapter.js'), entry = path.join(directory, 'entry.tsx')
  const priorSources: Record<string, string> = {}
  if (baseline) for (const file of ['ClientPersonalInfo.tsx', 'ClientDetailTabs.tsx']) {
    priorSources[path.resolve('src/components', file)] = execFileSync('git', ['show', 'HEAD:src/components/' + file], { encoding: 'utf8' })
  }
  fs.writeFileSync(loader, `const ts=require(${JSON.stringify(require.resolve('typescript'))});const prior=${JSON.stringify(priorSources)};module.exports=function(source){return ts.transpileModule(prior[this.resourcePath]??source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`)
  fs.writeFileSync(adapter, `window.profileReview={saves:[],statusSaves:[],addressSaves:[],fail:false,lastEnd:null};
    export async function saveClientPersonalInfoAction(id,input){window.profileReview.saves.push(input);return window.profileReview.fail?{success:false,error:'Synthetic unavailable'}:{success:true}}
    export async function changeClientStatusAction(input){window.profileReview.statusSaves.push(input);if(window.profileReview.fail)return {success:false,error:'Synthetic unavailable'};
      if(input.status==='active'&&['on_hold','inactive'].includes(input.expectedStatus))window.profileReview.lastEnd=null;
      if(input.endDate)window.profileReview.lastEnd=input.endDate;return {success:true,status:input.status,serviceEndDate:window.profileReview.lastEnd}}
    export async function branchOptionsAction(){throw Error('Branches must remain unloaded')}
    const addressId='98000000-0000-4000-8000-000000000099';
    export async function addPatientAddressAction(patientId,input){window.profileReview.addressSaves.push(input);return {success:true,error:null,address:{...input,id:addressId,patient_id:patientId,agency_id:'98000000-0000-4000-8000-000000000002',created_at:'2026-12-09T12:00:00Z',updated_at:'2026-12-09T12:00:00Z'}}}
    export async function updatePatientAddressAction(id,patientId,input){if(window.profileReview.addressFailure)return {success:false,error:'Check the highlighted fields.',fieldErrors:{street_address:['Synthetic address validation']}};return addPatientAddressAction(patientId,input)}
    export async function previewRecurringCarePlanAction(input){window.profileReview.previewCalls=(window.profileReview.previewCalls??0)+1;return {data:input.dates.map((date,index)=>({date,codes:[...(index===1||index===6?['morning::Bathing']:[]),...(index===0||index===1||index===4?['any::Mobility']:[])]}))}}
    export const toast={error:()=>{},success:()=>{}};`)
  fs.writeFileSync(entry, `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import Profile from '@/components/ClientPersonalInfo';import Tabs from '@/components/ClientDetailTabs';import StatusManagement from '@/components/ClientStatusManagement';import AddressModal from '@/components/ClientAddressModal';import Preview from '@/components/RecurringCarePlanPreview';import {formatDate as displayDate} from '@/lib/format-date';
    function PreviewHarness(){const [open,setOpen]=useState(false),[selected,setSelected]=useState(false);return <section data-testid="recurring-preview-harness"><button onClick={()=>setOpen(true)}>Open recurring preview</button>{open&&<div className="max-w-3xl"><label><input type="checkbox" checked={selected} onChange={event=>setSelected(event.target.checked)}/>Selected tasks only</label><Preview patientId="synthetic-client" contractId="synthetic-contract" addressId="synthetic-address" dates={['2026-12-18','2026-12-19','2026-12-20','2026-12-21','2026-12-22','2026-12-23','2026-12-24']} startTime="08:00" endTime="09:00" endOffset={0} names={new Map()} selectedTasks={selected?['Bathing']:undefined}/></div>}</section>}
    function AddressHarness(){const [open,setOpen]=useState(false),[saved,setSaved]=useState(null);return <section><button onClick={()=>setOpen(true)}>{saved?'Edit client address':'Add client address'}</button><p data-testid="saved-address">{saved?.street_address??'No address'}</p>{open&&<AddressModal patientId="98000000-0000-4000-8000-000000000001" address={saved} firstAddress={!saved} onClose={()=>setOpen(false)} onSaved={value=>{setSaved(value);setOpen(false)}}/>}</section>}
    const tabs=[['overview','Overview'],['medical','Medical Info'],['representatives','Representatives'],['contracts','Service Contracts'],['schedule','Schedule'],['adls','Non-Skilled Tasks'],['skilled-tasks','Skilled Tasks'],['documents','Documents'],['caregiver-requirements','Caregiver Competencies'],['incidents','Incidents'],['notes','Notes']].map(([id,label])=>({id,label}));
    function App(){const [client,setClient]=useState({id:'98000000-0000-4000-8000-000000000001',first_name:'Synthetic',last_name:'Client',gender:'Other',date_of_birth:'1980-01-02',phone_number:'',email_address:'',created_at:'2026-11-01T12:00:00Z',first_visit_date:'2026-11-21',service_start_date:null,service_end_date:null,status:'active'});
      return <main className="p-6 space-y-6"><h1 className="text-xl">Synthetic client profile review</h1><Tabs tabs={tabs} activeTab="overview" canUseCareOperations={false} onLocked={()=>{}} onNavigate={()=>{}}/>
        <div className="max-w-3xl"><Profile client={client} formatDate={value=>displayDate(value,{month:'long',day:'numeric',year:'numeric'})} dobFromAge={()=>'1980-01-02'} onSaved={data=>{window.profileReview.savedClientData=data;setClient(previous=>({...previous,...data}))}}/></div><StatusManagement patientId={client.id} status={client.status} endDate={client.service_end_date} onSaved={(status,end)=>setClient(previous=>({...previous,status,service_end_date:end}))}/><AddressHarness/><PreviewHarness/></main>}
    createRoot(document.getElementById('root')).render(<App/>);`)
  await new Promise<void>((resolve, reject) => {
    const compiler = webpack({
      mode: 'development', target: 'web', devtool: false, entry,
      output: { path: directory, filename: 'review.js' },
      resolve: { extensions: ['.tsx', '.ts', '.js'], alias: {
        '@/app/actions/client-personal-info$': adapter,
        '@/app/actions/client-status$': adapter,
        '@/app/actions/agency-branches$': adapter,
        '@/app/actions/patient-addresses$': adapter,
        '@/app/actions/recurring-care-plan$': adapter,
        'sonner$': adapter, '@': path.resolve('src'),
      } },
      module: { rules: [{ test: /\.tsx?$/, exclude: (resource: string) => resource.includes('node_modules') && !resource.startsWith(directory), use: loader }] },
      plugins: [new webpack.DefinePlugin({ process: JSON.stringify({ env: { NODE_ENV: 'development' }, browser: true }) })],
    })
    compiler.run((error, stats) => compiler.close(() => {
      if (error) reject(error)
      else if (stats?.hasErrors()) reject(Error(stats.toString({ all: false, errors: true })))
      else resolve()
    }))
  })
  bundle = fs.readFileSync(path.join(directory, 'review.js'), 'utf8')
  css = (await postcss([tailwindcss(path.resolve('tailwind.config.ts'))]).process(fs.readFileSync('src/app/globals.css', 'utf8'), { from: path.resolve('src/app/globals.css') })).css
})
test.afterAll(() => { if (directory) fs.rmSync(directory, { recursive: true, force: true }) })
test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><div id="root"></div></body></html>' }))
  await page.goto('https://app.example.test/')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: bundle })
})

test('recurring preview displays a seven-visit matrix, updates selection without fetching and scrolls locally on mobile',async({page},testInfo)=>{
  test.skip(baseline)
  expect(await page.evaluate(()=> (window as any).profileReview.previewCalls??0)).toBe(0)
  await page.getByRole('button',{name:'Open recurring preview'}).click()
  const table=page.getByRole('table')
  await expect(table.getByRole('columnheader')).toHaveCount(8)
  await expect(table.getByRole('rowheader',{name:'Mobility'})).toBeVisible()
  await page.getByRole('checkbox',{name:'Selected tasks only'}).check()
  await expect(table.getByRole('rowheader',{name:'Mobility'})).toHaveCount(0)
  await expect(table.getByRole('rowheader',{name:'Bathing'})).toBeVisible()
  await expect(page.getByText('5 upcoming visits have no assigned tasks.')).toBeVisible()
  expect(await page.evaluate(()=> (window as any).profileReview.previewCalls)).toBe(1)
  await page.getByRole('checkbox',{name:'Selected tasks only'}).uncheck()
  await page.getByRole('region',{name:'Visit task preview table'}).screenshot({path:testInfo.outputPath('synthetic-recurring-preview.png')})
  await page.setViewportSize({width:390,height:844})
  // The profile harness also contains desktop profile and navigation controls.
  // Measure the recurring preview independently, as it appears in the visit dialog.
  await page.addStyleTag({content:'main > :not([data-testid="recurring-preview-harness"]) {display:none}'})
  const region=page.getByRole('region',{name:'Visit task preview table'})
  await region.focus()
  await expect(region).toBeFocused()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy()
  expect(await region.evaluate(element=>element.scrollWidth>element.clientWidth)).toBeTruthy()
})

test('address editor validates inline, preserves failed drafts and saves only confirmed server values', async ({ page }, testInfo) => {
  test.skip(baseline)
  expect(await page.evaluate(() => (window as any).profileReview.addressSaves)).toHaveLength(0)
  await page.getByRole('button', { name: 'Add client address', exact: true }).click()
  await expect(page.getByLabel('Street Address')).toBeFocused()
  await page.getByRole('button', { name: 'Add Address', exact: true }).click()
  await expect(page.getByLabel('Street Address')).toHaveAttribute('aria-invalid', 'true')
  expect(await page.evaluate(() => (window as any).profileReview.addressSaves)).toHaveLength(0)
  await page.getByLabel('Street Address').fill('123 Synthetic Street')
  await page.getByLabel(/^City/).fill('Synthetic City')
  await page.getByLabel('ZIP Code').fill('90000')
  await page.getByLabel(/^State/).selectOption('California')
  await expect(page.getByLabel('Set as primary address')).toBeDisabled()
  await page.getByRole('button', { name: 'Add Address', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Add Address', exact: true })).toHaveCount(0)
  await expect(page.getByTestId('saved-address')).toHaveText('123 Synthetic Street')
  expect(await page.evaluate(() => (window as any).profileReview.addressSaves)).toEqual([
    { label: 'Home', street_address: '123 Synthetic Street', city: 'Synthetic City', state: 'California', zip_code: '90000', is_primary: true },
  ])
  await page.getByRole('button', { name: 'Edit client address', exact: true }).click()
  await page.getByLabel('Street Address').fill('456 Synthetic Updated Street')
  await page.evaluate(() => { (window as any).profileReview.addressFailure = true })
  await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
  await expect(page.getByText('Synthetic address validation')).toBeVisible()
  await expect(page.getByLabel('Street Address')).toHaveValue('456 Synthetic Updated Street')
  await page.screenshot({ path: testInfo.outputPath('synthetic-address-editor-desktop.png') })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByRole('button', { name: 'Save Changes', exact: true }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('synthetic-address-editor-mobile.png') })
  await page.evaluate(() => { (window as any).profileReview.addressFailure = false })
  await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
  await expect(page.getByTestId('saved-address')).toHaveText('456 Synthetic Updated Street')
})

test('blank optional contact fields use the same empty representation after save', async ({ page }) => {
  test.skip(baseline)
  await page.getByRole('button', { name: 'Edit personal information' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Edit personal information' })).toBeVisible()
  expect(await page.evaluate(() => (window as any).profileReview.savedClientData)).toMatchObject({ phone_number: '', email_address: '' })
})

test('profile presentation and uniform locked-tab icons', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Personal Information' })).toBeVisible()
  await page.screenshot({ path: path.resolve(`node_modules/.cache/client-profile-${baseline ? 'before' : 'after'}.png`), fullPage: true })
  for (const width of [1000, 768]) {
    await page.setViewportSize({ width, height: 900 })
    if (!baseline) {
      const locks = page.getByRole('navigation', { name: 'Client sections' }).locator('svg')
      expect(await locks.count()).toBe(3)
      const size = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.75)
      for (const lock of await locks.all()) {
        const bounds = await lock.boundingBox()
        expect(bounds?.width).toBeCloseTo(size)
        expect(bounds?.height).toBeCloseTo(size)
      }
    }
  }
})

test('keyboard contact edit saves optional fields in the existing profile form', async ({ page }) => {
  test.skip(baseline)
  await page.getByRole('button', { name: 'Edit personal information' }).click()
  await page.getByLabel('Phone Number').fill('2025550100')
  await page.getByLabel('Email Address').fill('synthetic@example.test')
  await page.getByRole('button', { name: 'Save', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('synthetic@example.test', { exact: true })).toBeVisible()
  await expect(page.getByText('(202) 555-0100', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Edit personal information' }).click()
  await expect(page.getByLabel('Email Address')).toHaveValue('synthetic@example.test')
  await page.getByLabel('Email Address').fill('invalid-email')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByLabel('Email Address')).toHaveAttribute('aria-invalid', 'true')
  expect(await page.evaluate(() => (window as any).profileReview.saves.length)).toBe(1)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByText('synthetic@example.test', { exact: true })).toBeVisible()
})

test('milestone dates use the existing profile and status editors, with a required reason and retained End Date', async ({ page }) => {
  test.skip(baseline)
  await page.getByRole('button', { name: 'Edit personal information' }).click()
  await expect(page.getByLabel('Service Start Date')).toHaveValue('2026-11-21')
  await page.getByLabel('Initial Assessment Date').fill('2026-09-28')
  await page.getByLabel('Service Start Date').fill('2026-10-01')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('September 28, 2026', { exact: true })).toBeVisible()
  await expect(page.getByText('October 1, 2026', { exact: true })).toBeVisible()
  await page.getByLabel('Client Status', { exact: true }).selectOption('on_hold')
  await page.getByLabel('Service End Date', { exact: false }).fill('2026-11-25')
  await page.getByRole('button', { name: 'Save Status', exact: true }).click()
  await expect(page.getByText('A reason is required for On Hold or Inactive.')).toBeVisible()
  expect(await page.evaluate(() => (window as any).profileReview.statusSaves.length)).toBe(0)
  await page.getByLabel('Reason', { exact: false }).fill('Synthetic service stop')
  await page.getByRole('button', { name: 'Save Status', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('November 25, 2026', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Client Status', { exact: true })).toHaveValue('on_hold')
  await page.getByRole('button', { name: 'Edit Service End Date', exact: true }).click()
  await expect(page.getByLabel('Service End Date', { exact: false })).toHaveValue('2026-11-25')
  await page.getByLabel('Service End Date', { exact: false }).fill('2999-01-01')
  await page.getByLabel('Reason', { exact: false }).fill('Synthetic correction')
  await page.getByRole('button', { name: 'Save Status', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByLabel('Client Status', { exact: true })).toHaveValue('on_hold')
  await expect(page.getByText('January 1, 2999', { exact: true })).toBeVisible()
  await expect(page.getByText('Scheduled:', { exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).profileReview.statusSaves.length)).toBe(2)
  await page.getByLabel('Client Status', { exact: true }).selectOption('active')
  await page.getByRole('button', { name: 'Save Status', exact: true }).click()
  await expect(page.getByLabel('Client Status', { exact: true })).toHaveValue('active')
  await expect(page.getByText('Service End Date:', { exact: true }).locator('..').getByText('N/A', { exact: true })).toBeVisible()
  await expect(page.getByText('October 1, 2026', { exact: true })).toBeVisible()
})
