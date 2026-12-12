import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import webpack from 'webpack'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import { execFileSync } from 'node:child_process'

let directory: string, bundle: string, css: string
const baseline = process.env.HIGH_REVIEW_BASELINE === '1'
test.beforeAll(async () => {
  test.setTimeout(120000)
  const cache = path.resolve('node_modules/.cache')
  fs.mkdirSync(cache, { recursive: true })
  directory = fs.mkdtempSync(path.join(cache, 'high-priority-'))
  const loader = path.join(directory, 'loader.cjs'),
    adapter = path.join(directory, 'adapter.js'),
    stub = path.join(directory, 'stub.tsx'),
    entry = path.join(directory, 'entry.tsx')
  const prior: Record<string, string> = {}
  if (baseline)
    for (const file of [
      'AgencyDetailContent',
      'AgencyCaregiversTab',
      'AdminRevenueReport',
    ])
      prior[path.resolve('src/components/' + file + '.tsx')] = execFileSync(
        'git',
        ['show', 'HEAD:src/components/' + file + '.tsx'],
        { encoding: 'utf8' }
      )
  fs.writeFileSync(
    loader,
    `const ts=require(${JSON.stringify(require.resolve('typescript'))});const prior=${JSON.stringify(prior)};module.exports=function(source){return ts.transpileModule(prior[this.resourcePath]??source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`
  )
  fs.writeFileSync(
    adapter,
    `import React from 'react';window.high={calls:[],fail:false,stale:false,pushes:[]};
    export default function Link({prefetch,...props}){return React.createElement('a',props)}
    export const useRouter=()=>({refresh(){},push(value){window.high.pushes.push(value)}});
    export const useSearchParams=()=>new URLSearchParams(location.search);
    export const STORAGE_BUCKET={LEAD:'lead-documents'};
    export async function createSignedStorageUrl(){return 'https://example.invalid/file'}
    export function downloadStoredFile(){}
    export async function updateAgency(){return {error:null}}
    export async function assignPlanToAgency(){return {error:null}}
    export async function fetchLeadDocumentsAction(){return {data:[]}}
    export async function fetchLeadNotesAction(){return {data:[]}}
    export async function updateCaregiverStatus(){return {error:null}}
    export async function addCaregiverForAgency(){return {error:null}}
    export async function updateCaregiverProfile(){return {error:null}}
    export async function getLeadSummaryReport(input){window.high.calls.push({surface:'summary',...input});
      if(window.high.fail)return {data:null,error:'Unable to load lead report. Please try again.'};
      return {data:{total:12,won:4,lost:4,winRate:50,activeLeads:10,archivedLeads:2,
        serviceTypeBreakdown:[{key:'other',label:'Other',count:12,value:1200,pct:100}],
        bars:input.buckets.map(bucket=>({label:bucket.label,count:2}))},error:null}}
    export async function getAgencyCaregiverDirectory(agencyId,input){window.high.calls.push({surface:'caregivers',...input});
      const rows=[{id:'cg',user_id:null,first_name:'Synthetic',last_name:input?.page?'Second':'First',email:'synthetic@example.invalid',phone:null,role:'Caregiver',job_title:null,status:input?.status??'active'}];
      return input?{data:{rows,totalCount:75,inactiveCount:3,page:input.page??0,pageSize:50},error:null}:{data:{active:rows,inactive:[]},error:null}}
    export async function getAdminAgencyDetail(input){window.high.calls.push(input);if(window.high.fail)return{data:null,error:'Synthetic section unavailable'};
      if(input.surface==='licenses')return{data:{licenses:[{id:'license',license_name:input.search||'Synthetic certification',status:'active',created_at:'2026-12-01'}],licenseTotal:75,licenseStats:{active:75,expiring:0,expired:0},categoryFilters:[{value:'all',label:'All'}]},error:null};
      if(input.surface==='programs')return{data:{programs:[{id:'program',application_name:'Synthetic program',state:'FL',status:'in_progress',agency_id:input.agencyId,assigned_expert_id:null,created_at:'2026-12-01',application_playbook_items:[],progress_summary:{total:12,approved:5,notApplicable:2}}],programTotal:1,programStatuses:['in_progress']},error:null};
      if(input.surface==='leads')return{data:{agencyLeads:[],leadTotal:1200,leadFinancials:{totalDeals:1200,totalValue:120000,signedValue:60000,retainerCollected:1000}},error:null};
      if(input.surface==='license-detail')return{data:{licenseDetail:{id:'license',license_name:'Synthetic certification',status:'active',created_at:'2026-12-01'},certificationCategoryOptions:[]},error:null};
      if(input.surface==='create-license')return{data:{programs:[],certificationCategoryOptions:[]},error:null};
      return{data:{},error:null}}
  `
  )
  fs.writeFileSync(
    stub,
    `import React from 'react';export default function Stub(props){if(props.agency && props.agencyAdmins)return <h1>{props.agency.name}</h1>;if(props.license)return <div role="dialog" aria-label="Certification details"><p>{props.license.license_name}</p><input aria-label="Synthetic certification draft" defaultValue=""/><button onClick={props.onClose}>Close certification</button></div>;if(props.isOpen)return <div role="dialog" aria-label="Create certification"><button onClick={props.onClose}>Close create</button></div>;return null}`
  )
  fs.writeFileSync(
    entry,
    `import React from 'react';import{createRoot}from'react-dom/client';import Agency from '@/components/AgencyDetailContent';import Caregivers from '@/components/AgencyCaregiversTab';import Revenue from '@/components/AdminRevenueReport';import Summary from '@/components/AdminLeadsSummaryReport';
    const agency={id:'82000000-0000-4000-8000-000000000002',name:'Synthetic Agency'};const view=new URLSearchParams(location.search).get('view');
    function App(){const [revision,setRevision]=React.useState('initial');window.refreshAgency=()=>setRevision(value=>value+'x');return <main className="p-6">{view==='caregivers'?<Caregivers agencyId={agency.id}/>:view==='summary'?<Summary/>:view==='revenue'?<Revenue page={0} totalDeals={1200} pageSize={50} data={{totalContractValue:60000,retainerCollected:12000,installmentRevenue:12000,projectedRemaining:36000,monthlyData:[],signedDeals:[]}}/>:<Agency agency={agency} agencyAdmins={[]} licenses={[{id:'license',license_name:'Synthetic certification',status:'active',created_at:'2026-12-01'}]} programs={[]} availableAdmins={[]} certificationCategoryOptions={[]} backPath="/pages/admin/agencies" canEdit deferredAdmin serverReadRevision={revision}/>}</main>};createRoot(document.getElementById('root')).render(<App/>);`
  )
  await new Promise<void>((resolve, reject) => {
    const compiler = webpack({
      mode: 'development',
      target: 'web',
      devtool: false,
      entry,
      output: { path: directory, filename: 'review.js' },
      resolve: {
        extensions: ['.tsx', '.ts', '.js'],
        alias: {
          'next/navigation$': adapter,
          'next/link$': adapter,
          '@/lib/storage$': adapter,
          '@/lib/storage/browser$': adapter,
          '@': path.resolve('src'),
        },
      },
      module: {
        rules: [
          {
            test: /\.tsx?$/,
            exclude: (resource: string) =>
              resource.includes('node_modules') &&
              !resource.startsWith(directory),
            use: loader,
          },
        ],
      },
      plugins: [
        new webpack.NormalModuleReplacementPlugin(
          /^@\/app\/actions\//,
          (resource) => {
            resource.request = adapter
          }
        ),
        new webpack.NormalModuleReplacementPlugin(
          /^(?:\.\/|@\/components\/)(?:CreateLicenseModal|CertificationDetailModal|AgencyAdminsSection|AgencyOnboardingLinkPanel|AgencyPeopleTab|AgencyNotesTab|AgencyDocumentsTab|AgencyLeadIntegrationPanel|ApplyForNewLicenseButton|AgencySummaryCard|AgencyBranchSettings|ResetPasswordModal|PersonnelDetailsModal)$/,
          (resource) => {
            resource.request = stub
          }
        ),
        new webpack.DefinePlugin({
          'process.env.NODE_ENV': JSON.stringify('development'),
        }),
      ],
    })
    compiler.run((error, stats) =>
      compiler.close((closeError) => {
        if (error || closeError || stats?.hasErrors())
          reject(
            error ??
              closeError ??
              new Error(stats?.toString({ all: false, errors: true }))
          )
        else resolve()
      })
    )
  })
  bundle = fs.readFileSync(path.join(directory, 'review.js'), 'utf8')
  css = (
    await postcss([tailwindcss(path.resolve('tailwind.config.ts'))]).process(
      fs.readFileSync('src/app/globals.css', 'utf8'),
      { from: path.resolve('src/app/globals.css') }
    )
  ).css
})
test.afterAll(() => {
  const cache = path.resolve('node_modules/.cache') + path.sep
  if (directory && path.resolve(directory).startsWith(cache))
    fs.rmSync(directory, { recursive: true, force: true })
})
async function open(page: import('@playwright/test').Page, view = 'agency') {
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    })
  )
  await page.goto('https://example.test/?view=' + view)
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: bundle })
}
test('agency loads selected bounded surfaces, keeps filters/paging and lazily opens editor data', async ({
  page,
}) => {
  await open(page)
  await expect(
    page.getByText('Synthetic certification', { exact: true })
  ).toBeVisible()
  await page.screenshot({
    path: path.resolve(
      'node_modules/.cache/high-agency-' +
        (baseline ? 'before' : 'after') +
        '.png'
    ),
    fullPage: true,
  })
  if (baseline) return
  await expect(page.getByText('50%', { exact: true })).toBeVisible()
  expect(
    await page.evaluate(() =>
      (window as any).high.calls.map((input: any) => input.surface)
    )
  ).toEqual(['licenses', 'programs'])
  const calls = await page.evaluate(() => (window as any).high.calls.length)
  await page.waitForTimeout(1200)
  expect(await page.evaluate(() => (window as any).high.calls.length)).toBe(
    calls
  )
  await page.getByRole('button', { name: 'Next', exact: true }).first().click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).high.calls.some(
          (input: any) => input.surface === 'licenses' && input.page === 1
        )
      )
    )
    .toBe(true)
  await page.getByPlaceholder('Search…').first().fill('Updated search')
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).high.calls.some(
          (input: any) =>
            input.surface === 'licenses' &&
            input.page === 0 &&
            input.search === 'Updated search'
        )
      )
    )
    .toBe(true)
  await page.getByText('Updated search', { exact: true }).click()
  await expect(
    page.getByRole('dialog', { name: 'Certification details' })
  ).toBeVisible()
  expect(
    await page.evaluate(
      () =>
        (window as any).high.calls.filter(
          (input: any) => input.surface === 'license-detail'
        ).length
    )
  ).toBe(1)
  await page.getByLabel('Synthetic certification draft').fill('Unsaved synthetic draft')
  await page.evaluate(()=>(window as any).refreshAgency())
  await expect.poll(()=>page.evaluate(()=>(window as any).high.calls.filter((input:any)=>input.surface==='license-detail').length)).toBe(2)
  await expect(page.getByLabel('Synthetic certification draft')).toHaveValue('Unsaved synthetic draft')
  await page.getByRole('button', { name: 'Close certification' }).click()
  await page
    .getByRole('button', { name: 'Add Certification', exact: true })
    .click()
  await expect(
    page.getByRole('dialog', { name: 'Create certification' })
  ).toBeVisible()
  await page.getByRole('button', { name: 'Close create' }).click()
  await page.getByRole('tab', { name: 'Leads', exact: true }).click()
  await expect(page.getByText('1200', { exact: true })).toBeVisible()
  expect(
    await page.evaluate(() =>
      (window as any).high.calls.some((input: any) =>
        [
          'plan_access',
          'additional',
          'lead-options',
          'lead-documents',
        ].includes(input.surface)
      )
    )
  ).toBe(false)
})
test('caregiver search, sort and page request a server page without idle polling', async ({
  page,
}) => {
  await open(page, 'caregivers')
  await expect(page.getByText('Synthetic First', { exact: true })).toBeVisible()
  if (baseline) return
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(
    page.getByText('Synthetic Second', { exact: true })
  ).toBeVisible()
  await page.getByPlaceholder('Search caregivers…').fill('literal')
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).high.calls.some(
          (input: any) =>
            input.surface === 'caregivers' &&
            input.page === 0 &&
            input.search === 'literal'
        )
      )
    )
    .toBe(true)
  await page.getByRole('columnheader', { name: /Role/ }).click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).high.calls.some(
          (input: any) => input.sortKey === 'role'
        )
      )
    )
    .toBe(true)
  const count = await page.evaluate(() => (window as any).high.calls.length)
  await page.waitForTimeout(1200)
  expect(await page.evaluate(() => (window as any).high.calls.length)).toBe(
    count
  )
})
test('revenue has server pagination without altering complete totals', async ({
  page,
}) => {
  await open(page, 'revenue')
  await expect(page.getByText('$60,000', { exact: true })).toBeVisible()
  if (baseline) return
  await expect(
    page.getByText('Signed Deals (1200)', { exact: true })
  ).toBeVisible()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  expect(await page.evaluate(() => (window as any).high.pushes)).toEqual([
    '/pages/admin/reports/revenue?page=1',
  ])
})

test('lead summary keeps period controls and supports keyboard retry after a local read failure', async ({ page }) => {
  await open(page, 'summary')
  await expect(page.getByRole('heading', { name: 'Leads Summary' })).toBeVisible()
  await expect(page.getByText('Total Leads', { exact: true }).locator('..')).toContainText('12')
  await page.getByRole('button', { name: 'By Week', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as any).high.calls.at(-1)?.buckets.length)).toBe(7)
  await page.getByRole('button', { name: 'Custom', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New Leads by Date Range' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const request=(window as any).high.calls.at(-1)
    return request?.surface==='summary' && request.buckets.length<=7
      && Date.parse(request.end)-Date.parse(request.start)>7*86400000
      && request.buckets[0].start===request.start && request.buckets.at(-1).end===request.end
  })).toBe(true)
  const count=await page.evaluate(()=>(window as any).high.calls.length)
  const priorStart=await page.getByLabel('Report start date').inputValue()
  await page.getByLabel('Report start date').fill('')
  await expect(page.getByRole('alert')).toContainText('Select a valid start and end date.')
  await expect(page.getByRole('button',{name:'Retry',exact:true})).toHaveCount(0)
  await page.waitForTimeout(350)
  expect(await page.evaluate(()=>(window as any).high.calls.length)).toBe(count)
  await page.getByLabel('Report start date').fill(priorStart)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.setViewportSize({width:390,height:844})
  const chart=page.getByRole('group',{name:'New leads chart'})
  await expect.poll(()=>chart.evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true)
  await chart.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(()=>chart.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0)
  await page.screenshot({path:path.resolve('node_modules/.cache/lead-summary-custom-narrow.png'),fullPage:true})
  await page.setViewportSize({width:1280,height:720})
  await page.evaluate(() => { (window as any).high.fail = true })
  await page.getByRole('button', { name: 'By Month', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Unable to load lead report. Please try again.')
  await expect(page.getByText('Total Leads', { exact: true })).not.toBeVisible()
  await page.evaluate(() => { (window as any).high.fail = false })
  await page.getByRole('button', { name: 'Retry', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText('Total Leads', { exact: true }).locator('..')).toContainText('12')
  await page.screenshot({ path: path.resolve('node_modules/.cache/lead-summary-report.png'), fullPage: true })
})
