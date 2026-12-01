import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import webpack from 'webpack'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'

let directory: string, bundle: string, css: string
test.beforeAll(async () => {
  const cache = path.resolve('node_modules/.cache')
  fs.mkdirSync(cache, { recursive: true })
  directory = fs.mkdtempSync(path.join(cache, 'critical-license-'))
  const loader = path.join(directory, 'loader.cjs'),
    adapter = path.join(directory, 'adapter.js'),
    entry = path.join(directory, 'entry.js')
  fs.writeFileSync(
    loader,
    `const ts=require(${JSON.stringify(require.resolve('typescript'))});module.exports=function(source){return ts.transpileModule(source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`
  )
  fs.writeFileSync(
    adapter,
    "window.licenseReview={created:[],cleanups:[],success:0,closed:0,failMode:'none',lastError:null};\nexport const useRouter=()=>({refresh:()=>{}});export const useSession=()=>({data:{user:{id:'98000000-0000-4000-8000-000000000001'}}});\nexport async function createLicenseForAgency(input){window.licenseReview.created.push(input);return window.licenseReview.failMode==='create'?{error:'Synthetic create failed',data:null}:{error:null,data:{id:'98000000-0000-4000-8000-000000000003'}}}\nexport async function createCertificationAndLink(agency,program,input){window.licenseReview.created.push(input);return {error:'Synthetic link failed'}}\nexport async function uploadLicenseDocumentsForCreationAction(){return {error:null,data:[{url:'synthetic/opaque.pdf',name:'Synthetic document',type:'license',cleanupToken:'synthetic-proof'}]}}\nexport async function removeUploadedLicenseFilesAction(input){window.licenseReview.cleanups.push(input);return {error:window.licenseReview.failMode==='link'?'This file is already attached to a saved document':null}}\nexport async function uploadLicenseDocumentAction(){return {error:null}};export async function insertLicenseReturning(){return {error:null,data:{id:'98000000-0000-4000-8000-000000000003'}}};\nexport async function updateLicenseById(){return {error:null}};export async function linkProgramToCertification(){return {error:null}};export async function revalidateLicensesPage(){};\nexport const showSuccessToast=()=>{};export const showValidationToast=input=>{window.licenseReview.lastError=input.error};"
  )
  fs.writeFileSync(
    entry,
    "import React from 'react';import {createRoot} from 'react-dom/client';import CreateLicenseModal from '@/components/CreateLicenseModal';const root=createRoot(document.getElementById('root'));window.mountLicense=linked=>root.render(React.createElement(CreateLicenseModal,{isOpen:true,agencyId:'98000000-0000-4000-8000-000000000002',agencyName:'Synthetic Agency',lockedProgramId:linked?'98000000-0000-4000-8000-000000000005':undefined,onClose:()=>{window.licenseReview.closed++},onSuccess:()=>{window.licenseReview.success++}}));"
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
          'next-auth/react$': adapter,
          '@/app/actions/licenses$': adapter,
          '@/app/actions/license-documents$': adapter,
          '@/app/actions/query-bridge$': adapter,
          '@/lib/form-validation-toast$': adapter,
          '@': path.resolve('src'),
        },
      },
      module: {
        rules: [
          {
            test: /\.tsx?$/,
            exclude: (resource) =>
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
  if (
    directory &&
    path.dirname(directory) === path.resolve('node_modules/.cache') &&
    path.basename(directory).startsWith('critical-license-')
  )
    fs.rmSync(directory, { recursive: true, force: true })
})
test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><main style="padding:20px"><div id="root"></div></main></body></html>',
    })
  )
  await page.goto('https://app.example.test/')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: bundle })
})

for (const mode of ['none', 'create', 'link'])
  test('license creation proof flow: ' + mode, async ({ page }) => {
    await page.evaluate((mode) => {
      ;(window as any).licenseReview.failMode = mode
      ;(window as any).mountLicense(mode === 'link')
    }, mode)
    await page
      .getByLabel('License Name', { exact: false })
      .fill('Synthetic License')
    await page.getByLabel('Activated Date', { exact: false }).fill('2026-01-01')
    await page.getByLabel('Expiry Date', { exact: false }).fill('2027-01-01')
    await page.getByRole('button', { name: 'Add document' }).click()
    await page
      .locator('input[type=file]')
      .setInputFiles({
        name: 'synthetic.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('synthetic document'),
      })
    await page.locator('select').last().selectOption('license')
    await page.getByRole('button', { name: 'Add License', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect
      .poll(() =>
        page.evaluate(() => (window as any).licenseReview.created.length)
      )
      .toBe(1)
    if (mode === 'none') {
      await expect
        .poll(() => page.evaluate(() => (window as any).licenseReview.success))
        .toBe(1)
      expect(
        await page.evaluate(() => (window as any).licenseReview.cleanups)
      ).toEqual([])
    } else {
      await expect
        .poll(() =>
          page.evaluate(() => (window as any).licenseReview.cleanups.length)
        )
        .toBe(1)
      expect(
        await page.evaluate(() => (window as any).licenseReview.cleanups[0])
      ).toEqual([
        { path: 'synthetic/opaque.pdf', cleanupToken: 'synthetic-proof' },
      ])
      await expect(
        page.getByText('synthetic.pdf', { exact: true })
      ).toBeVisible()
      expect(
        await page.evaluate(() => (window as any).licenseReview.success)
      ).toBe(0)
    }
  })
