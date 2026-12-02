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
  fs.writeFileSync(adapter, `window.profileReview={saves:[],statusSaves:[],fail:false,lastEnd:null};
    export async function saveClientPersonalInfoAction(id,input){window.profileReview.saves.push(input);return window.profileReview.fail?{success:false,error:'Synthetic unavailable'}:{success:true}}
    export async function changeClientStatusAction(input){window.profileReview.statusSaves.push(input);if(window.profileReview.fail)return {success:false,error:'Synthetic unavailable'};
      if(input.endDate>'2998-01-01')return {success:true,scheduled:true,status:input.expectedStatus,serviceEndDate:window.profileReview.lastEnd,pendingChange:{id:'98000000-0000-4000-8000-000000000002',targetStatus:input.status,endDate:input.endDate,timeZone:input.timeZone,effectiveAt:'2999-01-01T00:00:00Z',state:'pending',resultCode:null}};
      if(input.endDate)window.profileReview.lastEnd=input.endDate;return {success:true,status:input.status,serviceEndDate:window.profileReview.lastEnd}}
    export async function cancelClientStatusScheduleAction(){return {success:true,status:'on_hold',serviceEndDate:window.profileReview.lastEnd,pendingChange:null}}
    export async function branchOptionsAction(){throw Error('Branches must remain unloaded')}
    export const toast={error:()=>{},success:()=>{}};`)
  fs.writeFileSync(entry, `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
    import Profile from '@/components/ClientPersonalInfo';import Tabs from '@/components/ClientDetailTabs';import StatusManagement from '@/components/ClientStatusManagement';import {formatDate as displayDate} from '@/lib/format-date';
    const tabs=[['overview','Overview'],['medical','Medical Info'],['representatives','Representatives'],['contracts','Service Contracts'],['schedule','Schedule'],['adls','Non-Skilled Tasks'],['skilled-tasks','Skilled Tasks'],['documents','Documents'],['caregiver-requirements','Caregiver Competencies'],['incidents','Incidents'],['notes','Notes']].map(([id,label])=>({id,label}));
    function App(){const [client,setClient]=useState({id:'98000000-0000-4000-8000-000000000001',first_name:'Synthetic',last_name:'Client',gender:'Other',date_of_birth:'1980-01-02',phone_number:'',email_address:'',created_at:'2026-11-01T12:00:00Z',first_visit_date:'2026-11-21',service_start_date:null,service_end_date:null,status:'active'});const [pending,setPending]=useState(null);
      return <main className="p-6 space-y-6"><h1 className="text-xl">Synthetic client profile review</h1><Tabs tabs={tabs} activeTab="overview" canUseCareOperations={false} onLocked={()=>{}} onNavigate={()=>{}}/>
        <div className="max-w-3xl"><Profile client={client} formatDate={value=>displayDate(value,{month:'long',day:'numeric',year:'numeric'})} dobFromAge={()=>'1980-01-02'} onSaved={data=>setClient(previous=>({...previous,...data}))}/></div><StatusManagement patientId={client.id} status={client.status} endDate={client.service_end_date} pendingChange={pending} onSaved={(status,end,plan)=>{setClient(previous=>({...previous,status,service_end_date:end}));setPending(plan??null)}}/></main>}
    createRoot(document.getElementById('root')).render(<App/>);`)
  await new Promise<void>((resolve, reject) => {
    const compiler = webpack({
      mode: 'development', target: 'web', devtool: false, entry,
      output: { path: directory, filename: 'review.js' },
      resolve: { extensions: ['.tsx', '.ts', '.js'], alias: {
        '@/app/actions/client-personal-info$': adapter,
        '@/app/actions/client-status$': adapter,
        '@/app/actions/agency-branches$': adapter,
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
  await expect(page.getByText('Scheduled:', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Client Status', { exact: true })).toHaveValue('on_hold')
  await expect(page.getByText('November 25, 2026', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).profileReview.statusSaves.length)).toBe(2)
  await page.getByRole('button', { name: 'Edit scheduled change' }).click()
  await expect(page.getByLabel('Service End Date', { exact: false })).toHaveValue('2999-01-01')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Cancel scheduled change' }).click()
  await expect(page.getByText('Scheduled:', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Client Status', { exact: true })).toHaveValue('on_hold')
})
