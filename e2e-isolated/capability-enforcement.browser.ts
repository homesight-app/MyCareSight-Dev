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
  directory = fs.mkdtempSync(path.join(cache, 'capability-enforcement-'))
  const loader = path.join(directory, 'loader.cjs')
  fs.writeFileSync(loader, `const ts=require(${JSON.stringify(require.resolve('typescript'))});module.exports=function(source){return ts.transpileModule(source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}`)
  const adapters = path.join(directory, 'adapters.js')
  fs.writeFileSync(adapters, `window.capabilityReview={writes:[],navigations:[],locked:0};export const toast={error(){},success(){}};export function useRouter(){return {refresh(){}}};export async function createPlan(input){window.capabilityReview.writes.push(input);return {success:true}};export const updatePlan=createPlan;export async function deletePlan(){return {success:true}}`)
  const entry = path.join(directory, 'entry.js')
  fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';
    import Plans from '@/components/PlanManagementContent';import Tabs from '@/components/ClientDetailTabs';
    const root=createRoot(document.getElementById('root'));
    const tabs=[{id:'overview',label:'Overview'},{id:'schedule',label:'Schedule'},{id:'adls',label:'Non-Skilled Tasks'},{id:'skilled-tasks',label:'Skilled Tasks'}];
    window.mountCapabilityReview=mode=>root.render(mode.startsWith('tabs')?React.createElement(Tabs,{tabs,activeTab:'overview',canUseCareOperations:mode==='tabs-allowed',onNavigate:id=>window.capabilityReview.navigations.push(id),onLocked:()=>window.capabilityReview.locked++}):React.createElement(Plans,{plans:mode==='legacy'?[{id:'94000000-0000-4000-8000-000000000001',name:'Synthetic legacy plan',description:null,sort_order:0,plan_capabilities:[{capability_key:'care_operations'}]}]:[]}));`)
  await new Promise<void>((resolve, reject) => {
    const compiler = webpack({ mode: 'development', target: 'web', devtool: false, entry,
      plugins: [new webpack.DefinePlugin({ process: JSON.stringify({ env: { NODE_ENV: 'development' }, browser: true }) })],
      output: { path: directory, filename: 'review.js' },
      resolve: { extensions: ['.ts','.tsx','.js'], alias: { '@/app/actions/feature-plans$': adapters, 'next/navigation$': adapters, 'sonner$': adapters, '@': path.resolve('src') } },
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

test('all three care tabs show locks and respond to keyboard with upgrade, while Overview remains available', async ({ page }) => {
  await page.evaluate(() => (window as any).mountCapabilityReview('tabs'))
  for(const name of ['Schedule','Non-Skilled Tasks','Skilled Tasks']) {
    await page.getByRole('button',{name:name+' (locked)',exact:true}).focus()
    await page.keyboard.press('Enter')
  }
  expect(await page.evaluate(() => (window as any).capabilityReview.locked)).toBe(3)
  expect(await page.evaluate(() => (window as any).capabilityReview.navigations)).toEqual([])
  await page.getByRole('button',{name:'Overview',exact:true}).click()
  expect(await page.evaluate(() => (window as any).capabilityReview.navigations)).toEqual(['overview'])
})

test('eligible agencies retain all three navigation actions', async ({ page }) => {
  await page.evaluate(() => (window as any).mountCapabilityReview('tabs-allowed'))
  for(const name of ['Schedule','Non-Skilled Tasks','Skilled Tasks']) await page.getByRole('button',{name,exact:true}).click()
  expect(await page.evaluate(() => (window as any).capabilityReview.navigations)).toEqual(['schedule','adls','skilled-tasks'])
  expect(await page.evaluate(() => (window as any).capabilityReview.locked)).toBe(0)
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
