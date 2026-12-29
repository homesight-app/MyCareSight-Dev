import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import webpack from 'webpack'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'

const baseline = process.env.TABLE_REVIEW_BASELINE === '1'
let directory: string, bundle: string, css: string
test.beforeAll(async () => {
  test.setTimeout(90000)
  const cache = path.resolve('node_modules/.cache')
  fs.mkdirSync(cache, { recursive: true })
  directory = fs.mkdtempSync(path.join(cache, 'user-table-review-'))
  const loader = path.join(directory, 'loader.cjs'),
    entry = path.join(directory, 'entry.tsx'),
    adapter = path.resolve('e2e-isolated/fixtures/user-management-adapter.js')
  const prior: Record<string, string> = {}
  if (baseline)
    for (const name of [
      'AgencyPeopleTab',
      'AgencyCaregiversTab',
      'StaffManagementClient',
    ]) {
      const file = 'src/components/' + name + '.tsx'
      prior[path.resolve(file)] = execFileSync(
        'git',
        ['show', 'HEAD:' + file],
        { encoding: 'utf8' }
      )
    }
  fs.writeFileSync(
    loader,
    `const ts=require(${JSON.stringify(require.resolve('typescript'))});const prior=${JSON.stringify(prior)};module.exports=function(source){return ts.transpileModule(prior[this.resourcePath]??source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`
  )
  fs.writeFileSync(
    entry,
    `import React,{useEffect,useState} from 'react';import {createRoot} from 'react-dom/client';import {Toaster} from 'sonner';import AgencyKeyStaffSection from '@/components/AgencyKeyStaffSection';import AgencyPeopleTab from '@/components/AgencyPeopleTab';import AgencyCaregiversTab from '@/components/AgencyCaregiversTab';import StaffManagementClient from '@/components/StaffManagementClient';import PayrollBillingReportContent from '@/components/PayrollBillingReportContent';import {agencyId,staffPage,organizationPerson,payrollReportPage} from ${JSON.stringify(adapter.replaceAll('\\', '/'))};
    function App(){const[,update]=useState(0);useEffect(()=>{const run=()=>update(value=>value+1);window.addEventListener('table-route',run);window.addEventListener('popstate',run);return()=>{window.removeEventListener('table-route',run);window.removeEventListener('popstate',run)}},[]);const view=new URLSearchParams(location.search).get('view');return <main className="p-4 sm:p-6 min-w-0"><Toaster/>{view==='payroll'?<PayrollBillingReportContent initialData={payrollReportPage} initialDateFrom="2026-12-20" initialDateTo="2026-12-26"/>:<><h1 className="text-xl font-semibold mb-4">Synthetic User Management</h1>{view==='organization'?<AgencyKeyStaffSection agencyId={agencyId} keyStaff={[organizationPerson]}/>:view==='staff'?<StaffManagementClient {...staffPage()}/>:view==='admin'?<AgencyCaregiversTab agencyId={agencyId}/>:<AgencyPeopleTab agencyId={agencyId}/>}</>}</main>};createRoot(document.getElementById('root')).render(<App/>);`
  )
  const labels: Record<string, string> = {
    AddStaffMemberModal: 'Add caregiver',
    EditCaregiverSkillsModal: 'Edit skills',
    ManageLicensesModal: 'Manage certifications',
    ManageCaregiverDocumentsModal: 'Manage documents',
  }
  const stubs: Record<string, string> = {}
  for (const [name, label] of Object.entries(labels)) {
    const file = path.join(directory, name + '.tsx')
    stubs[name] = file
    fs.writeFileSync(
      file,
      `import React from 'react';import Modal from '@/components/Modal';export default function Dialog(props){return <Modal isOpen={props.isOpen} onClose={props.onClose} title=${JSON.stringify(label)}><p>Synthetic dialog fixture</p></Modal>}`
    )
  }
  const profilePanels = path.join(directory, 'profile-panels.tsx')
  fs.writeFileSync(profilePanels, 'export function CaregiverDocumentsPanel(){return null} export default function InternalNotesPanel(){return null}')
  await new Promise<void>((resolve, reject) => {
    const compiler = webpack({
      mode: 'development',
      target: 'web',
      devtool: false,
      entry,
      output: { path: directory, filename: 'tables.js' },
      resolve: {
        extensions: ['.tsx', '.ts', '.js'],
        alias: {
          '@/app/actions/agency-people$': adapter,
          '@/app/actions/agency-users$': adapter,
          '@/app/actions/agency-onboarding$': adapter,
          '@/app/actions/agency-person-editor$': adapter,
          '@/app/actions/personnel-details$': adapter,
          '@/app/actions/user-email-change$': adapter,
          '@/app/actions/users$': adapter,
          '@/app/actions/auth$': adapter,
          '@/app/actions/query-bridge$': adapter,
          '@/app/actions/caregiver-profile$': adapter,
          '@/app/actions/caregiver-pay-rates$': adapter,
          '@/app/actions/patients$': adapter,
          '@/app/actions/payroll-billing-report$': adapter,
          'next/navigation$': adapter,
          'next/link$': adapter,
          'next-auth/react$': adapter,
          '@': path.resolve('src'),
        },
      },
      module: {
        rules: [
          {
            test: /\.tsx?$/,
            exclude: (file: string) =>
              file.includes('node_modules') && !file.startsWith(directory),
            use: loader,
          },
        ],
      },
      plugins: [
        new webpack.DefinePlugin({
          process: JSON.stringify({
            env: { NODE_ENV: 'development' },
            browser: true,
          }),
        }),
        new webpack.NormalModuleReplacementPlugin(
          /(?:\.\/|@\/components\/)(AddStaffMemberModal|EditCaregiverSkillsModal|ManageLicensesModal|ManageCaregiverDocumentsModal|CaregiverDocumentsPanel|InternalNotesPanel)$/,
          (request) => {
            const name = request.request.split('/').at(-1)!
            request.request = stubs[name] ?? profilePanels
          }
        ),
      ],
    })
    compiler.run((error, stats) =>
      compiler.close(() => {
        if (error) reject(error)
        else if (stats?.hasErrors())
          reject(Error(stats.toString({ all: false, errors: true })))
        else resolve()
      })
    )
  })
  bundle = fs.readFileSync(path.join(directory, 'tables.js'), 'utf8')
  css = (
    await postcss([tailwindcss(path.resolve('tailwind.config.ts'))]).process(
      fs.readFileSync('src/app/globals.css', 'utf8'),
      { from: path.resolve('src/app/globals.css') }
    )
  ).css
})
test.afterAll(() => {
  if (!directory) return
  const target = path.resolve(directory),
    parent = path.resolve('node_modules/.cache')
  if (
    path.dirname(target) !== parent ||
    !path.basename(target).startsWith('user-table-review-')
  )
    throw Error('Unexpected cleanup path')
  fs.rmSync(target, { recursive: true, force: true })
})
async function open(page: Page, view = 'people') {
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    })
  )
  await page.goto('https://app.example.test/?view=' + view)
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: bundle })
  await expect(
    page.getByText(
      view === 'payroll' ? 'Payroll & Billing Report' : view === 'organization' ? 'Synthetic Licensed Person' : ['people','contact'].includes(view) ? 'Synthetic Person 000' : 'Synthetic Caregiver 000',
      { exact: true }
    )
  ).toBeVisible()
}

test('Organization role save confirms shared person preservation and retains the edit target',async({page})=>{
  await open(page,'organization')
  const role=page.locator('div.px-6.py-4').filter({has:page.getByRole('button',{name:'Administrator',exact:true})})
  await role.getByRole('button',{name:'Add',exact:true}).click()
  await expect(role.getByText('Adding a role to someone already listed keeps their existing personal and licensing details.',{exact:false})).toBeVisible()
  await page.screenshot({path:path.resolve('node_modules/.cache/organization-add-role-preservation.png')})
  await role.getByRole('button',{name:'Save',exact:true}).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Role added to the existing person. Their personal and licensing details were retained.')).toBeVisible()
  await expect.poll(()=>page.evaluate(()=>(window as any).tableReview.saves.length)).toBe(1)
  expect(await page.evaluate(()=>(window as any).tableReview.saves[0].existingPersonId)).toBeUndefined()
  const rn=page.locator('div.px-6.py-4').filter({has:page.getByRole('button',{name:'RN Supervisor',exact:true})})
  await rn.getByRole('button',{name:'Edit',exact:true}).click()
  await expect(rn.getByText('Registered Nurse (RN)',{exact:true})).toBeAttached()
  await rn.getByRole('button',{name:'Save',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).tableReview.saves.length)).toBe(2)
  expect(await page.evaluate(()=>(window as any).tableReview.saves[1].existingPersonId))
    .toBe('65000000-0000-4000-8000-000000009000')
})

test('payroll report preview and financial details work on desktop and narrow viewport',async({page})=>{
  await open(page,'payroll')
  await page.getByRole('button',{name:/Open Synthetic Client/}).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading',{name:'Visit financial details'})).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('tab',{name:'Payroll Summary'}).click()
  await expect(page.getByRole('button',{name:'Prepare payroll export'})).toBeVisible()
  await page.screenshot({path:path.resolve('node_modules/.cache/payroll-report-desktop.png')})
  await page.setViewportSize({width:390,height:844})
  await page.getByRole('button',{name:'Prepare payroll export'}).click()
  await page.getByRole('button',{name:'Review export'}).click()
  await expect(page.getByText('Review export totals')).toBeVisible()
  await expect(page.getByText('1 adjustment affects dates outside this period.')).toBeVisible()
  await page.screenshot({path:path.resolve('node_modules/.cache/payroll-report-preview-narrow.png')})
  await page.getByRole('button',{name:'Create export'}).click()
  await expect(page.getByRole('button',{name:'Download CSV'})).toBeVisible()
})
test('visual review of all three table toolbars and narrow layouts', async ({
  page,
}) => {
  for (const view of ['people', 'staff', 'admin']) {
    await open(page, view)
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 1000 })
      await page.screenshot({
        path: path.resolve(
          `node_modules/.cache/user-table-${baseline ? 'before' : 'after'}-${view}-${width}.png`
        ),
      })
      if (!baseline) {
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth)
        ).toBeLessThanOrEqual(width + 1)
        await expect(
          page.getByRole('button', {
            name: view === 'people' ? 'Add Person' : 'Add Caregiver',
            exact: true,
          })
        ).toHaveCount(1)
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
})
test('People keyboard row opening keeps private details deferred until the private tab is selected', async ({
  page,
}) => {
  await open(page)
  expect(
    await page.evaluate(() => (window as any).tableReview.privateReads.length)
  ).toBe(0)
  await page.getByRole('button', { name: 'Edit Synthetic Person 000' }).focus()
  await page.keyboard.press('Enter')
  await expect(
    page.getByRole('heading', { name: 'Edit Person', exact: true })
  ).toBeVisible()
  expect(
    await page.evaluate(() => (window as any).tableReview.privateReads.length)
  ).toBe(0)
  await page.getByRole('tab', { name: 'Employment & Private Details' }).click()
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).tableReview.privateReads.length)
    )
    .toBe(1)
})

test('agency administrator edits a contact private tab with one Save and no account controls',async({page})=>{
  await open(page,'contact')
  await page.getByRole('button',{name:'Edit Synthetic Person 000'}).click()
  await expect(page.getByRole('tab',{name:'Employment & Private Details'})).toBeVisible()
  await expect(page.getByRole('tab',{name:'Access & Security'})).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).tableReview.privateReads.length)).toBe(0)
  await page.getByRole('tab',{name:'Employment & Private Details'}).click()
  await page.getByLabel('Job title',{exact:true}).fill('Synthetic contact title')
  const target=await page.evaluate(()=>(window as any).tableReview.privateReads[0])
  expect(target.keyStaffId).toBe('65000000-0000-4000-8000-000000000100')
  expect(target.userProfileId).toBeUndefined()
  await page.setViewportSize({width:320,height:900})
  await expect(page.getByRole('button',{name:'Save Changes',exact:true})).toHaveCount(1)
  await page.screenshot({path:path.resolve('node_modules/.cache/contact-private-details-320.png')})
  await page.getByRole('button',{name:'Save Changes',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).tableReview.saves.length)).toBe(1)
  expect(await page.evaluate(()=>(window as any).tableReview.saves[0])).toMatchObject({userProfileId:null,
    keyStaffId:target.keyStaffId,personnel:{job_title:'Synthetic contact title'}})
})
test('People search, sorting and pagination use server page requests without idle polling', async ({
  page,
}) => {
  await open(page)
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Edit Synthetic Person 050' })
  ).toBeVisible()
  await page.getByRole('textbox', { name: 'Search people' }).fill('Person 118')
  await expect(
    page.getByRole('button', { name: 'Edit Synthetic Person 118' })
  ).toBeVisible()
  const requests = await page.evaluate(
    () => (window as any).tableReview.requests
  )
  expect(requests.at(-1).input).toMatchObject({ page: 0, search: 'Person 118' })
  await page.getByRole('button', { name: 'Sort by Email' }).click()
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as any).tableReview.requests.at(-1).input.sortKey
      )
    )
    .toBe('email')
  const count = await page.evaluate(
    () => (window as any).tableReview.requests.length
  )
  await page.waitForTimeout(650)
  expect(
    await page.evaluate(() => (window as any).tableReview.requests.length)
  ).toBe(count)
})

test('a refused private-data conversion keeps the contact and explains who can complete it',async({page})=>{
  await open(page,'contact')
  await page.evaluate(()=>{(window as any).tableReview.denyPrivateConversion=true})
  await page.getByRole('button',{name:'Actions for Synthetic Person 000'}).click()
  await page.getByRole('menuitem',{name:'Give System Access',exact:true}).click()
  await page.getByRole('button',{name:'Create Login',exact:true}).click()
  await expect(page.getByText('Ask an agency administrator to grant system access to this contact.',{exact:true})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Give System Access',exact:true})).toBeVisible()
  expect(await page.evaluate(()=>(window as any).tableReview.people[0].userProfileId)).toBeNull()
  expect(await page.evaluate(()=>(window as any).tableReview.privateReads.length)).toBe(0)
})

test('an SSN key-service failure keeps the credentialed person editor and drafts available',async({page})=>{
  await open(page)
  await page.evaluate(()=>{(window as any).tableReview.failPersonnelSave=true})
  await page.getByRole('button',{name:'Edit Synthetic Person 000'}).click()
  await page.getByLabel('First Name',{exact:false}).fill('Synthetic Draft')
  await page.getByRole('tab',{name:'Employment & Private Details'}).click()
  await page.getByLabel('SSN',{exact:false}).fill('000000000')
  await page.getByRole('button',{name:'Save Changes',exact:true}).click()
  await expect(page.getByText('Unable to securely save the SSN. Please try again or contact support.',{exact:true})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Edit Person',exact:true})).toBeVisible()
  await expect(page.getByLabel('SSN',{exact:false})).toHaveValue('000000000')
  await page.getByRole('tab',{name:'General',exact:true}).click()
  await expect(page.getByLabel('First Name',{exact:false})).toHaveValue('Synthetic Draft')
})
test('People status menu is independent of row opening and refreshes the authoritative filtered page', async ({
  page,
}) => {
  await open(page)
  await page
    .getByRole('button', { name: 'Actions for Synthetic Person 000' })
    .click()
  await page.getByRole('menuitem', { name: 'Deactivate', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Edit Synthetic Person 000' })
  ).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: 'Edit Person', exact: true })
  ).toHaveCount(0)
  expect(
    await page.evaluate(() => (window as any).tableReview.privateReads.length)
  ).toBe(0)
  await page.getByRole('button', { name: 'Inactive (1)', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Edit Synthetic Person 000' })
  ).toBeVisible()
})
test('agency caregiver rows retain profile and document actions with one Add button', async ({
  page,
}) => {
  await open(page, 'staff')
  await page
    .getByRole('button', { name: 'View Synthetic Caregiver 000' })
    .focus()
  await page.keyboard.press('Enter')
  await expect(
    page.getByRole('heading', { name: /Caregiver Profile.*Synthetic Caregiver 000/ })
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await page
    .getByRole('button', { name: 'Actions for Synthetic Caregiver 000' })
    .click()
  await page
    .getByRole('menuitem', { name: 'Manage Documents', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Manage documents', exact: true })
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: /Caregiver Profile.*Synthetic Caregiver 000/ })
  ).toHaveCount(0)
})

test('caregiver profile edit returns to the same record and works at narrow widths', async ({ page }) => {
  await open(page, 'staff')
  await page.getByRole('button', { name: 'View Synthetic Caregiver 000' }).click()
  const editAction = page.getByRole('button', { name: 'Edit Information', exact: true })
  await expect(editAction).toBeVisible()
  await page.screenshot({ path: path.resolve('node_modules/.cache/caregiver-profile-edit.png') })
  await editAction.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Edit Caregiver', exact: true })).toBeVisible()
  await expect(page.getByLabel('First Name')).toHaveValue('Synthetic')
  await page.keyboard.press('Escape')
  await expect(editAction).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(editAction).toBeVisible()
  await editAction.click()
  await page.getByLabel('First Name').fill('Updated')
  await page.getByLabel('Hourly pay').fill('25.50')
  await page.getByRole('button', { name: 'Update Caregiver' }).click()
  await expect(page.getByRole('heading', { name: /Caregiver Profile.*Updated Caregiver 000/ })).toBeVisible()
  await expect(page.getByText('$25.50/hr', { exact: true })).toBeVisible()
  await page.screenshot({ path: path.resolve('node_modules/.cache/caregiver-profile-edit-narrow.png') })
})

test('archived contact without a login remains visible in Inactive with the correct badge and no provisioning action',async({page})=>{
  await open(page)
  await page.evaluate(()=>{
    const row=(window as any).tableReview.people[0]
    Object.assign(row,{status:'inactive',credential:null,userProfileId:null,adminRecordId:null,coordinatorRecordId:null})
  })
  await page.getByRole('button',{name:'Refresh',exact:true}).click()
  await expect(page.getByRole('button',{name:'Edit Synthetic Person 000'})).toHaveCount(0)
  await page.getByRole('button',{name:'Inactive (1)',exact:true}).click()
  const row=page.getByRole('row').filter({has:page.getByRole('button',{name:'Edit Synthetic Person 000'})})
  await expect(row.getByText('Inactive',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Actions for Synthetic Person 000'}).click()
  await expect(page.getByRole('menuitem',{name:'Give System Access'})).toHaveCount(0)
  await expect(page.getByRole('menuitem',{name:'Activate',exact:true})).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).tableReview.privateReads.length)).toBe(0)
  expect(await page.evaluate(()=>(window as any).tableReview.mutations.length)).toBe(0)
  await page.keyboard.press('Escape')
  await page.screenshot({path:path.resolve('node_modules/.cache/people-inactive-contact.png')})
})
test('agency caregiver sorting and filters navigate once, preserve parent URL state and recover through history', async ({
  page,
}) => {
  await open(page, 'staff')
  await page.getByRole('button', { name: 'Sort by Caregiver' }).click()
  await expect(page).toHaveURL(/sort=name&dir=asc/)
  await page.getByRole('button', { name: 'Sort by Caregiver' }).click()
  await expect(page).toHaveURL(/sort=name&dir=desc/)
  await page.getByLabel('Filter caregivers by role').selectOption('Nurse')
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).tableReview.navigations.length)
    )
    .toBe(3)
  await expect(page).toHaveURL(/role=Nurse/)
  await expect(page.getByLabel('Filter caregivers by role')).toBeEnabled()
  await page.goBack()
  await expect(page.getByLabel('Filter caregivers by role')).toHaveValue('all')
})
test('admin caregiver primary action opens settings and private reads remain action-specific', async ({
  page,
}) => {
  await open(page, 'admin')
  await page
    .getByRole('button', { name: 'Edit Synthetic Caregiver 000' })
    .focus()
  await page.keyboard.press('Enter')
  await expect(
    page.getByRole('heading', { name: 'Caregiver Settings' })
  ).toBeVisible()
  expect(
    await page.evaluate(() => (window as any).tableReview.privateReads.length)
  ).toBe(0)
  await page.keyboard.press('Escape')
  await page
    .getByRole('button', { name: 'Actions for Synthetic Caregiver 000' })
    .click()
  await page
    .getByRole('menuitem', {
      name: 'Personal & Employment Details',
      exact: true,
    })
    .click()
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).tableReview.privateReads.length)
    )
    .toBe(1)
})
test('table load failure is local and retry restores records and controls', async ({
  page,
}) => {
  await open(page)
  await page.evaluate(() => {
    ;(window as any).tableReview.failRead = true
  })
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Synthetic directory unavailable'
  )
  await page.evaluate(() => {
    ;(window as any).tableReview.failRead = false
  })
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Edit Synthetic Person 000' })
  ).toBeVisible()
})
