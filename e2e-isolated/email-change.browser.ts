import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import webpack from 'webpack'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'

const baseline = process.env.EMAIL_REVIEW_BASELINE === '1'
let directory: string, bundle: string, css: string
test.beforeAll(async () => {
  test.setTimeout(90000)
  const cache = path.resolve('node_modules/.cache')
  fs.mkdirSync(cache, { recursive: true })
  directory = fs.mkdtempSync(path.join(cache, 'email-change-'))
  const loader = path.join(directory, 'loader.cjs'),
    adapter = path.join(directory, 'adapter.js'),
    entry = path.join(directory, 'entry.tsx')
  const prior: Record<string, string> = {}
  if (baseline)
    prior[path.resolve('src/components/ProfileTabs.tsx')] = execFileSync(
      'git',
      ['show', 'HEAD:src/components/ProfileTabs.tsx'],
      { encoding: 'utf8' }
    )
  if (baseline)
    prior[path.resolve('src/components/AgencyPersonEditor.tsx')] = execFileSync(
      'git',
      ['show', 'HEAD:src/components/AgencyPersonEditor.tsx'],
      { encoding: 'utf8' }
    )
  fs.writeFileSync(
    loader,
    `const ts=require(${JSON.stringify(require.resolve('typescript'))});const prior=${JSON.stringify(prior)};module.exports=function(source){return ts.transpileModule(prior[this.resourcePath]??source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`
  )
  fs.writeFileSync(
    adapter,
    `import React from 'react';window.identityReview={requests:[],confirmations:[],saves:[],passwords:[],signouts:[],fail:false};
 export const useRouter=()=>({refresh:()=>{}});
 export default function Link({prefetch,...props}){return React.createElement('a',props)}
 export async function updatePersonalProfile(value){window.identityReview.saves.push(value);return {error:null,data:{success:true}}}
 export async function updateUserEmailAction(){throw Error('Unverified email writes are retired')}
 export async function requestUserEmailChangeAction(value){window.identityReview.requests.push(value);return window.identityReview.fail?{success:false,error:'Your current password is incorrect.',fieldErrors:{currentPassword:['Your current password is incorrect.']}}:{success:true}}
 export async function confirmUserEmailChangeAction(value){window.identityReview.confirmations.push(value);return {success:true}}
 export async function changePasswordAction(...values){window.identityReview.passwords.push(values);return {error:null}}
 export async function signOut(value){window.identityReview.signouts.push(value)};
 export async function setUserPassword(){return {error:null}}
 export async function getPersonnelDetailsAction(){window.identityReview.privateReads=(window.identityReview.privateReads||0)+1;return {success:true,data:{birth_date:'',hire_date:'',job_title:'Existing title',department:'',work_location:'',ssn_last4:null,home_address_street:'',home_address_city:'',home_address_state:'',home_address_zip:'',can_edit_sensitive:true}}}
 export async function saveAgencyPersonAction(value){window.identityReview.saves.push(value);return {success:true}};`
  )
  fs.writeFileSync(
    entry,
    `import React from 'react';import {createRoot} from 'react-dom/client';import ProfileTabs from '@/components/ProfileTabs';import AdminUserEditor from '@/components/AdminUserEditor';import ConfirmEmailChange from '@/components/ConfirmEmailChange';import ChangePasswordModal from '@/components/ChangePasswordModal';import AgencyPersonEditor from '@/components/AgencyPersonEditor';
 const user={id:'a6000000-0000-4000-8000-000000000002',email:'old@example.invalid'};const view=new URLSearchParams(location.search).get('view');
 function App(){if(location.pathname.includes('confirm-email'))return <ConfirmEmailChange/>;if(view==='person')return <AgencyPersonEditor isOpen onClose={()=>{}} onSuccess={()=>{}} agencyId="a6000000-0000-4000-8000-000000000003" viewer={{id:'a6000000-0000-4000-8000-000000000001',role:'company_owner',canReadPersonnel:true,canManageAccess:true}} person={{keyStaffId:null,userProfileId:user.id,firstName:'Synthetic',lastName:'Person',fullName:'Synthetic Person',phone:'',email:user.email,officerRoles:[],credential:'company_owner'}}/>;if(view==='admin')return <AdminUserEditor user={{...user,fullName:'Synthetic User',role:'company_owner',agencyId:'a6000000-0000-4000-8000-000000000003'}} isSelf={false} agencies={[{id:'a6000000-0000-4000-8000-000000000003',name:'Synthetic Agency'}]} onConfirm={value=>{window.identityReview.saves.push(value)}} onClose={()=>{}} isPending={false} error={null}/>;if(view==='password')return <ChangePasswordModal isOpen onClose={()=>{}}/>;return <main className="p-4 sm:p-6"><ProfileTabs user={user} profile={{full_name:'Synthetic User',email:user.email,role:'company_owner'}}/></main>};createRoot(document.getElementById('root')).render(<App/>);`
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
          '@/app/actions/users$': adapter,
          '@/app/actions/auth$': adapter,
          '@/app/actions/user-email-change$': adapter,
          '@/app/actions/agency-person-editor$': adapter,
          '@/app/actions/personnel-details$': adapter,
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
            exclude: (resource: string) =>
              resource.includes('node_modules') &&
              !resource.startsWith(directory),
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
  bundle = fs.readFileSync(path.join(directory, 'review.js'), 'utf8')
  css = (
    await postcss([tailwindcss(path.resolve('tailwind.config.ts'))]).process(
      fs.readFileSync('src/app/globals.css', 'utf8'),
      { from: path.resolve('src/app/globals.css') }
    )
  ).css
})
test.afterAll(() => {
  if (directory) fs.rmSync(directory, { recursive: true, force: true })
})
async function open(
  page: import('@playwright/test').Page,
  url = 'https://app.example.test/'
) {
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    })
  )
  await page.goto(url)
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: bundle })
}

test('person editor layout stays compact and keeps its footer available', async ({
  page,
}) => {
  await open(page, 'https://app.example.test/?view=person')
  await expect(page.getByLabel('First Name', { exact: false })).toBeVisible()
  const prefix = baseline ? 'before' : 'after'
  await page.screenshot({
    path: path.resolve(
      `node_modules/.cache/person-layout-${prefix}-general.png`
    ),
    fullPage: true,
    animations: 'disabled',
  })
  if (!baseline) {
    await expect(
      page.getByRole('button', { name: 'Save Changes', exact: true })
    ).toBeInViewport()
    await expect(page.getByRole('radio')).toHaveCount(0)
    await page.getByRole('tab', { name: 'Access & Security' }).click()
    await expect(
      page.getByRole('radio', { name: /Agency Admin/ })
    ).toBeChecked()
    await page.screenshot({
      path: path.resolve('node_modules/.cache/person-layout-after-access.png'),
      fullPage: true,
      animations: 'disabled',
    })
    expect(
      await page.evaluate(
        () => (window as any).identityReview.privateReads ?? 0
      )
    ).toBe(0)
  }
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 667 })
    if (!baseline) {
      await page
        .getByRole('tab', { name: 'Employment & Private Details' })
        .click()
      await expect(page.getByLabel('Job title', { exact: true })).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'Save Changes', exact: true })
      ).toBeInViewport()
      await page.getByLabel('ZIP', { exact: true }).scrollIntoViewIfNeeded()
      await expect(
        page.getByRole('button', { name: 'Save Changes', exact: true })
      ).toBeInViewport()
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true)
    await page.screenshot({
      path: path.resolve(
        `node_modules/.cache/person-layout-${prefix}-${width}.png`
      ),
      fullPage: true,
      animations: 'disabled',
    })
  }
})

test('person access radio keyboard controls and verified email stay separate from its combined save', async ({
  page,
}) => {
  test.skip(baseline)
  await open(page, 'https://app.example.test/?view=person')
  await page.getByLabel('First Name', { exact: false }).fill('Draft')
  await page.getByRole('tab', { name: 'Access & Security' }).click()
  await page.getByRole('radio', { name: 'Agency Admin', exact: true }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(
    page.getByRole('radio', { name: 'Care Coordinator', exact: true })
  ).toBeChecked()
  expect(
    await page.evaluate(() => (window as any).identityReview.saves.length)
  ).toBe(0)
  await page.getByRole('button', { name: /Change login email/i }).click()
  await page
    .getByLabel('New email address', { exact: false })
    .fill('new@example.invalid')
  await page
    .getByLabel('Your current password', { exact: false })
    .fill('synthetic-password')
  await expect(
    page.getByRole('heading', { name: 'Change Login Email', exact: true })
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Save Changes', exact: true })
  ).toBeDisabled()
  await page.screenshot({
    path: path.resolve('node_modules/.cache/person-email-after-modal.png'),
    fullPage: true,
    animations: 'disabled',
  })
  await page.keyboard.press('Escape')
  await expect(
    page.getByRole('heading', { name: 'Edit Person', exact: true })
  ).toBeVisible()
  await page.getByRole('tab', { name: 'General', exact: true }).click()
  await expect(page.getByLabel('First Name', { exact: false })).toHaveValue(
    'Draft'
  )
  await page.getByRole('tab', { name: 'Access & Security' }).click()
  await page.getByRole('button', { name: /Change login email/i }).click()
  await expect(
    page.getByLabel('New email address', { exact: false })
  ).toHaveValue('new@example.invalid')
  await expect(
    page.getByLabel('Your current password', { exact: false })
  ).toHaveValue('')
  await page
    .getByLabel('Your current password', { exact: false })
    .fill('synthetic-password')
  await page
    .getByRole('button', { name: 'Send confirmation', exact: true })
    .click()
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).identityReview.requests.length)
    )
    .toBe(1)
  expect(
    await page.evaluate(() => (window as any).identityReview.saves.length)
  ).toBe(0)
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('tab', { name: 'General', exact: true }).click()
  await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).identityReview.saves.length)
    )
    .toBe(1)
  expect(
    await page.evaluate(() => (window as any).identityReview.saves[0])
  ).toMatchObject({
    values: { firstName: 'Draft', credential: 'care_coordinator' },
  })
  expect(
    await page.evaluate(() => (window as any).identityReview.privateReads ?? 0)
  ).toBe(0)
})

test('person email modal closes independently by Escape or backdrop and fits narrow screens', async ({
  page,
}) => {
  test.skip(baseline)
  await open(page, 'https://app.example.test/?view=person')
  await page.getByLabel('First Name', { exact: false }).fill('Draft')
  await page.getByRole('tab', { name: 'Access & Security' }).click()
  await page.getByRole('button', { name: /Change login email/i }).click()
  await expect(
    page.getByLabel('New email address', { exact: false })
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(
    page.getByRole('heading', { name: 'Change Login Email', exact: true })
  ).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: 'Edit Person', exact: true })
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: /Change login email/i })
  ).toBeFocused()
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
  await page.getByRole('button', { name: /Change login email/i }).click()
  await page.mouse.click(5, 5)
  await expect(
    page.getByRole('heading', { name: 'Change Login Email', exact: true })
  ).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 667 })
  await page.getByRole('button', { name: /Change login email/i }).click()
  await expect(
    page.getByRole('button', { name: 'Send confirmation', exact: true })
  ).toBeInViewport()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
  await page.screenshot({
    path: path.resolve('node_modules/.cache/person-email-modal-320.png'),
    fullPage: true,
    animations: 'disabled',
  })
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('tab', { name: 'General', exact: true }).click()
  await expect(page.getByLabel('First Name', { exact: false })).toHaveValue(
    'Draft'
  )
  expect(
    await page.evaluate(() => (window as any).identityReview.saves.length)
  ).toBe(0)
  expect(
    await page.evaluate(() => (window as any).identityReview.requests.length)
  ).toBe(0)
})

test('one person editor defers private fields and saves both tabs with keyboard controls', async ({
  page,
}) => {
  test.skip(baseline)
  await open(page, 'https://app.example.test/?view=person')
  expect(
    await page.evaluate(() => (window as any).identityReview.privateReads ?? 0)
  ).toBe(0)
  await page.getByLabel('First Name', { exact: false }).fill('Updated')
  await page.getByRole('tab', { name: 'Employment & Private Details' }).focus()
  await page.keyboard.press('Enter')
  await page.getByLabel('Job title', { exact: true }).fill('Reviewed title')
  await page.getByRole('tab', { name: 'General', exact: true }).click()
  await expect(page.getByLabel('First Name', { exact: false })).toHaveValue(
    'Updated'
  )
  await page.screenshot({
    path: path.resolve('node_modules/.cache/agency-person-general.png'),
    fullPage: true,
  })
  await page.getByRole('tab', { name: 'Employment & Private Details' }).click()
  await expect(page.getByLabel('Job title', { exact: true })).toHaveValue(
    'Reviewed title'
  )
  expect(
    await page.evaluate(() => (window as any).identityReview.privateReads)
  ).toBe(1)
  await page.screenshot({
    path: path.resolve('node_modules/.cache/agency-person-employment.png'),
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Save Changes', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).identityReview.saves.length)
    )
    .toBe(1)
  expect(
    await page.evaluate(() => (window as any).identityReview.saves[0])
  ).toMatchObject({
    values: { firstName: 'Updated' },
    personnel: { job_title: 'Reviewed title' },
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(
    page.getByRole('button', { name: 'Save Changes', exact: true })
  ).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true)
})
test('profile visual review and keyboard email request preserve current login', async ({
  page,
}) => {
  await open(page)
  await expect(
    page.getByRole('heading', {
      name: baseline ? 'User Profile' : 'My Profile',
    })
  ).toBeVisible()
  await page.screenshot({
    path: path.resolve(
      `node_modules/.cache/email-profile-${baseline ? 'before' : 'after'}.png`
    ),
    fullPage: true,
  })
  if (baseline) return
  await expect(
    page.getByText('old@example.invalid', { exact: true })
  ).toHaveCount(1)
  expect(
    await page.evaluate(() => (window as any).identityReview.requests)
  ).toEqual([])
  await page.getByRole('button', { name: /Change login email/i }).click()
  await page
    .getByLabel('New email address', { exact: false })
    .fill('New@example.invalid')
  await page
    .getByLabel('Your current password', { exact: false })
    .fill('synthetic-current-password')
  await page.getByRole('button', { name: 'Send confirmation' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('status')).toContainText('Confirmation sent')
  await expect(
    page.getByText('old@example.invalid', { exact: true })
  ).toBeVisible()
  await expect(
    page.getByLabel('Your current password', { exact: false })
  ).toHaveValue('')
  expect(
    await page.evaluate(() => (window as any).identityReview.requests[0].email)
  ).toBe('new@example.invalid')
})
test('admin reuses confirmation without changing roles or general profile fields', async ({
  page,
}) => {
  test.skip(baseline)
  await open(page, 'https://app.example.test/?view=admin')
  await page.getByRole('button', { name: /Change login email/i }).click()
  await page
    .getByLabel('New email address', { exact: false })
    .fill('company@example.invalid')
  await page
    .getByLabel('Your current password', { exact: false })
    .fill('synthetic-admin-password')
  await page.getByRole('button', { name: 'Send confirmation' }).click()
  await expect(page.getByRole('status')).toContainText('Confirmation sent')
  expect(
    await page.evaluate(() => (window as any).identityReview.saves)
  ).toEqual([])
  await page.screenshot({
    path: path.resolve('node_modules/.cache/email-admin-after.png'),
    fullPage: true,
  })
})
test('incorrect password remains an inline error and never reports delivery', async ({
  page,
}) => {
  test.skip(baseline)
  await open(page)
  await page.evaluate(() => {
    ;(window as any).identityReview.fail = true
  })
  await page.getByRole('button', { name: /Change login email/i }).click()
  await page
    .getByLabel('New email address', { exact: false })
    .fill('company@example.invalid')
  await page
    .getByLabel('Your current password', { exact: false })
    .fill('synthetic-wrong-password')
  await page.getByRole('button', { name: 'Send confirmation' }).click()
  await expect(
    page.getByLabel('Your current password', { exact: false })
  ).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByRole('status')).toHaveCount(0)
})
test('confirmation removes token from address bar and requires an explicit action', async ({
  page,
}) => {
  test.skip(baseline)
  await open(
    page,
    'https://app.example.test/pages/auth/confirm-email#token=' + 'a'.repeat(43)
  )
  await expect(
    page.getByRole('button', { name: 'Confirm email change' })
  ).toBeEnabled()
  expect(new URL(page.url()).hash).toBe('')
  expect(
    await page.evaluate(() => (window as any).identityReview.confirmations)
  ).toEqual([])
  await page.getByRole('button', { name: 'Confirm email change' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('status')).toContainText('Your email has changed')
  expect(
    await page.evaluate(() => (window as any).identityReview.confirmations)
  ).toHaveLength(1)
})
test('password modal requires current credentials and signs out after success', async ({
  page,
}) => {
  test.skip(baseline)
  await open(page, 'https://app.example.test/?view=password')
  await page.getByLabel(/^New Password/).fill('synthetic-new-password')
  await page.getByLabel(/^Confirm New Password/).fill('synthetic-new-password')
  await page.getByRole('button', { name: 'Update Password' }).click()
  await expect(page.getByLabel(/^Current Password/)).toHaveAttribute(
    'aria-invalid',
    'true'
  )
  expect(
    await page.evaluate(() => (window as any).identityReview.passwords)
  ).toEqual([])
  await page.getByLabel(/^Current Password/).fill('synthetic-current-password')
  await page.getByRole('button', { name: 'Update Password' }).click()
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).identityReview.signouts.length)
    )
    .toBe(1)
})

test('compact profile fits desktop and remains usable on tablets and phones', async ({
  page,
}) => {
  test.skip(baseline)
  await open(page)
  await expect(page.getByRole('heading', { name: 'My Profile' })).toBeVisible()
  const bounds = await page
    .getByRole('form', { name: 'Personal information' })
    .boundingBox()
  expect(bounds?.height).toBeLessThan(400)
  await page.screenshot({
    path: path.resolve('node_modules/.cache/profile-compact-after.png'),
    fullPage: true,
  })
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(width)
    await expect(page.getByLabel(/^First Name/)).toBeVisible()
    await page
      .getByRole('button', { name: 'Save Changes' })
      .scrollIntoViewIfNeeded()
    await expect(
      page.getByRole('button', { name: 'Save Changes' })
    ).toBeVisible()
    await expect(
      page.getByRole('link', {
        name: 'Manage Agency Info and branches in Configuration',
      })
    ).toHaveAttribute('href', '/pages/agency/configuration?section=agency')
  }
  await page.getByRole('button', { name: /Change login email/i }).click()
  await page
    .getByRole('button', { name: 'Send confirmation' })
    .scrollIntoViewIfNeeded()
  await expect(
    page.getByRole('button', { name: 'Send confirmation' })
  ).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth)
  ).toBeLessThanOrEqual(320)
  await page.screenshot({
    path: path.resolve('node_modules/.cache/profile-compact-mobile.png'),
    fullPage: true,
  })
})
