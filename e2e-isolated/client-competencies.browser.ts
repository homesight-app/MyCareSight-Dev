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
  directory = fs.mkdtempSync(path.join(cache, 'client-competencies-'))
  const loader = path.join(directory, 'loader.cjs'),
    adapter = path.join(directory, 'adapter.js'),
    entry = path.join(directory, 'entry.js')
  fs.writeFileSync(
    loader,
    `const ts=require(${JSON.stringify(require.resolve('typescript'))});module.exports=function(source){return ts.transpileModule(source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`
  )
  fs.writeFileSync(
    adapter,
    `
    window.skillReview={reads:[],saves:[],failSave:false};const id=n=>'98000000-0000-4000-8000-'+String(n).padStart(12,'0');
    const catalog=Array.from({length:60},(_,n)=>({id:id(n+1),name:'Synthetic Skill '+String(n+1).padStart(2,'0'),code:'synthetic_'+n,categoryId:null,categoryName:'Synthetic category',serviceType:null,scope:'system',agencyId:null,isActive:true}));
    export async function searchSkillCatalogAction(input){window.skillReview.reads.push(input);const found=catalog.filter(s=>(s.name+' '+s.categoryName).toLowerCase().includes(input.query.toLowerCase()));return {success:true,data:{items:found.slice(input.offset,input.offset+input.limit),nextOffset:input.offset+input.limit<found.length?input.offset+input.limit:null}}}
    export async function upsertPatientCaregiverRequirementsAction(input){window.skillReview.saves.push(input);return window.skillReview.failSave?{success:false,error:'Synthetic save unavailable'}:{success:true}}
  `
  )
  fs.writeFileSync(
    entry,
    `import React from 'react';import {createRoot} from 'react-dom/client';import Overview from '@/components/ClientCaregiverCompetencies';import Editor from '@/components/EditClientCaregiverSkillsModal';
    const root=createRoot(document.getElementById('root'));
    function Harness(){const [required,setRequired]=React.useState([]),[preferred,setPreferred]=React.useState([]),[open,setOpen]=React.useState(false);return React.createElement(React.Fragment,null,React.createElement(Overview,{required,preferred,onEdit:()=>setOpen(true)}),open?React.createElement(Editor,{isOpen:true,patientId:'98000000-0000-4000-8000-000000000100',patientName:'Synthetic Client',initialRequiredSkills:required,initialPreferredSkills:preferred,onClose:()=>setOpen(false),onSaved:(r,p)=>{setRequired(r);setPreferred(p);setOpen(false)}}):null)}
    window.mountCompetencies=()=>root.render(React.createElement(Harness));`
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
          '@/app/actions/skills$': adapter,
          '@/app/actions/patients$': adapter,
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
    path.basename(directory).startsWith('client-competencies-')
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
test('both empty outlines stay visible, with one edit button and no idle catalog requests', async ({
  page,
}) => {
  await page.evaluate(() => (window as any).mountCompetencies())
  await expect(
    page.getByRole('region', { name: 'Required skills', exact: true })
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Preferred skills', exact: true })
  ).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(1)
  expect(await page.evaluate(() => (window as any).skillReview.reads)).toEqual(
    []
  )
  await page.screenshot({
    path: 'node_modules/.cache/client-competencies-after.png',
  })
})
test('modal options scroll, load additional pages, exclude duplicate selections and save IDs', async ({
  page,
}) => {
  await page.evaluate(() => (window as any).mountCompetencies())
  await page.getByRole('button', { name: 'Edit Competencies' }).click()
  const required = page.getByRole('group', { name: 'Required skills options' }),
    preferred = page.getByRole('group', { name: 'Preferred skills options' })
  await expect(
    required.getByRole('button', {
      name: 'Add Synthetic Skill 01 to required skills',
    })
  ).toBeVisible()
  expect(
    await page.evaluate(() => (window as any).skillReview.reads.length)
  ).toBe(1)
  expect(
    await required.evaluate((el) => el.scrollHeight > el.clientHeight)
  ).toBe(true)
  await required.hover()
  await page.mouse.wheel(0, 500)
  await expect
    .poll(() => required.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0)
  await required.getByRole('button', { name: 'Load more' }).click()
  await required
    .getByRole('button', { name: 'Add Synthetic Skill 26 to required skills' })
    .click()
  await expect(
    preferred.getByRole('button', {
      name: 'Add Synthetic Skill 26 to preferred skills',
    })
  ).toHaveCount(0)
  await preferred
    .getByRole('button', { name: 'Add Synthetic Skill 02 to preferred skills' })
    .focus()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Save Skills' }).click()
  await expect
    .poll(() => page.evaluate(() => (window as any).skillReview.saves.length))
    .toBe(1)
  expect(
    await page.evaluate(() => (window as any).skillReview.saves[0])
  ).toEqual({
    patientId: '98000000-0000-4000-8000-000000000100',
    requiredSkillIds: ['98000000-0000-4000-8000-000000000026'],
    preferredSkillIds: ['98000000-0000-4000-8000-000000000002'],
  })
  await expect(
    page.getByRole('region', { name: 'Required skills', exact: true })
  ).toContainText('Synthetic Skill 26')
})
test('narrow modal keeps save reachable and a failed save retains choices', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => (window as any).mountCompetencies())
  await page.getByRole('button', { name: 'Edit Competencies' }).click()
  await page
    .getByRole('button', { name: 'Add Synthetic Skill 01 to required skills' })
    .click()
  await expect(
    page.getByRole('button', { name: 'Save Skills' })
  ).toBeInViewport()
  await page.screenshot({
    path: 'node_modules/.cache/client-competencies-mobile.png',
  })
  await page.evaluate(() => {
    ;(window as any).skillReview.failSave = true
  })
  await page.getByRole('button', { name: 'Save Skills' }).click()
  await expect(page.getByRole('alert')).toHaveText('Synthetic save unavailable')
  await expect(
    page.getByRole('button', { name: 'Remove Synthetic Skill 01' })
  ).toBeVisible()
})
