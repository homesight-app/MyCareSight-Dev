import {test,expect} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import webpack from 'webpack'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import {execFileSync} from 'node:child_process'
let directory:string,bundle:string,css:string

test.beforeAll(async()=>{
  test.setTimeout(120000)
  const cache=path.resolve('node_modules/.cache');fs.mkdirSync(cache,{recursive:true});directory=fs.mkdtempSync(path.join(cache,'client-documents-'))
  fs.writeFileSync(path.join(directory,'baseline-profile.tsx'),execFileSync('git',['show','HEAD:src/components/ClientDetailContent.tsx'],{encoding:'utf8',windowsHide:true}).replaceAll("from './","from '@/components/").replaceAll("import('./","import('@/components/"))
  for(const component of ['ClientDocumentLibrary','ClientServiceContracts']){
    const source=execFileSync('git',['show',`HEAD:src/components/${component}.tsx`],{encoding:'utf8',windowsHide:true})
    fs.writeFileSync(path.join(directory,`baseline-${component}.tsx`),source.replace("from '@/components/ClientDocumentLibrary'","from './baseline-ClientDocumentLibrary'"))
  }
  const loader=path.join(directory,'loader.cjs'),adapter=path.join(directory,'adapters.js'),entry=path.join(directory,'entry.js'),dynamic=path.join(directory,'dynamic.js')
  fs.writeFileSync(loader,'const ts=require('+JSON.stringify(require.resolve('typescript'))+');module.exports=function(source){return ts.transpileModule(source,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText}')
  fs.writeFileSync(adapter,"\nexport const id=n=>'57000000-0000-4000-8000-'+String(n).padStart(12,'0');\nwindow.documentReview={reads:[],commits:[],contractSaves:[],uploads:[],refreshes:0,failCommit:false,docs:['client','lead','incident','contract'].map((source,i)=>({id:id(100+i),patient_id:id(1),source_type:source,source_record_id:id(source==='contract'?2:20+i),file_name:'Synthetic '+source+'.pdf',document_type:source==='contract'?'Service contract':'Other',size_bytes:100,uploaded_at:'2026-12-0'+(i+1)+'T12:00:00Z',source_title:source==='contract'?'Synthetic agreement':source==='incident'?'Incident report':source==='lead'?'Lead documents':'Client profile',source_available:true}))};\nexport function useRouter(){return {refresh(){window.documentReview.refreshes++},push(){}}}\nexport function useSearchParams(){return new URLSearchParams('tab='+window.documentTab)}\nexport function useSession(){return {data:{user:{id:id(10)}}}}\nexport async function listClientDocumentsAction(input){window.documentReview.reads.push(input);let rows=window.documentReview.docs.filter(r=>(!input.contractId||r.source_record_id===input.contractId)&&(input.source==='all'||r.source_type===input.source)&&(input.type==='all'||(r.document_type||'Other')===input.type)&&(!input.search||r.file_name.toLowerCase().includes(input.search.toLowerCase())));const prop={name:'file_name',source:'source_type',type:'document_type',uploaded:'uploaded_at'}[input.sort];rows.sort((a,b)=>(String(a[prop]).localeCompare(String(b[prop]))*(input.dir==='asc'?1:-1))||a.id.localeCompare(b.id));return {success:true,data:{rows:rows.slice(input.page*25,input.page*25+25),totalCount:rows.length,types:['Other','Service contract']}}}\nexport async function commitClientDocumentAction(input){if(window.documentReview.failCommit)return {success:false,error:'Synthetic upload failure'};window.documentReview.commits.push({patientId:input.patientId,contractId:input.contractId,incidentId:input.incidentId});const key=id(200+window.documentReview.commits.length),source=input.contractId?'contract':input.incidentId?'incident':'client';window.documentReview.docs.push({id:key,patient_id:input.patientId,source_type:source,source_record_id:input.contractId||input.incidentId||input.patientId,file_name:input.name,document_type:source==='contract'?'Service contract':'Other',size_bytes:input.size,uploaded_at:'2026-12-07T12:00:00Z',source_title:source==='contract'?'Synthetic agreement':'Client record',source_available:true});return {success:true,id:key}}\nexport async function removeClientDocumentAction(documentId){window.documentReview.docs=window.documentReview.docs.filter(r=>r.id!==documentId);return {success:true}}\nexport const contract={id:id(2),patient_id:id(1),agency_id:id(3),contract_name:'Synthetic agreement',contract_type:'Private Pay',service_type:'non_skilled',billing_code_id:null,bill_rate:30,bill_unit_type:'hour',weekly_hours_limit:20,effective_date:'2026-12-01',end_date:null,status:'active',note:null,bill_mileage:false,mileage_bill_rate_per_mile:null,created_at:'2026-12-01',updated_at:'2026-12-01'};\nexport async function saveClientContractAction(input){window.documentReview.contractSaves.push({id:input.id??null});return {success:true,data:{...contract,...input,id:input.id||id(2)}}}\nexport async function readContractEditorAction(){return {success:true,data:contract}}\nexport async function listClientContractsAction(){return {success:true,data:{rows:[{...contract,phase:'current'}],totalCount:1,summary:[]}}}\nexport async function changeClientContractAction(){return {success:true}}\nexport async function insertIncident(input){return {data:{...input,id:id(40),file_path:null,file_name:null,created_at:'2026-12-07T12:00:00Z',updated_at:'2026-12-07T12:00:00Z'},error:null}}\nexport async function deleteIncident(){return {data:null,error:null}}\n")
  fs.writeFileSync(entry,"\nimport React from 'react';import {createRoot} from 'react-dom/client';\nimport Library from '@/components/ClientDocumentLibrary';import Editor from '@/components/ClientContractEditor';import Contracts from '@/components/ClientServiceContracts';\nimport Profile from '@/components/ClientDetailContent';import BaselineProfile from './baseline-profile';import {id,contract} from './adapters';\nconst root=createRoot(document.getElementById('root'));\nconst client={id:id(1),agency_id:id(3),first_name:'Synthetic',last_name:'Client',date_of_birth:null,status:'in_progress',class:null,gender:null,street_address:'',city:'',state:'',zip_code:'',phone_number:'',email_address:'',created_at:'2026-12-01T00:00:00Z',documents:[{id:'legacy',path:'synthetic.pdf',name:'Synthetic client.pdf',uploaded_at:'2026-12-01T12:00:00Z'}]};\nwindow.mountLibrary=()=>root.render(React.createElement(Library,{key:'library',patientId:id(1)}));\nwindow.mountContract=()=>root.render(React.createElement(Editor,{patientId:id(1),contract:null,onClose(){},onSaved(){window.documentReview.contractFinished=true}}));\nwindow.mountContracts=()=>root.render(React.createElement(Contracts,{patientId:id(1),initialContractId:id(2)}));\nwindow.mountProfile=(tab,baseline=false)=>{window.documentTab=tab;root.render(React.createElement(baseline?BaselineProfile:Profile,{key:tab+String(baseline),client,agencyId:id(3),canSchedule:false,canManageNotes:true,convertedLeadDocuments:[]}))};\n")
  fs.appendFileSync(adapter,"\nexport async function discardIncidentUploadAction(){window.documentReview.discards=(window.documentReview.discards||0)+1;return {success:true,discarded:!window.documentReview.attachedDuringRecovery}}\n")
  fs.appendFileSync(entry,"\nimport BaselineLibrary from './baseline-ClientDocumentLibrary';import BaselineContracts from './baseline-ClientServiceContracts';\nwindow.mountDownloadTable=(kind,baseline=false)=>root.render(React.createElement(kind==='contracts'?(baseline?BaselineContracts:Contracts):(baseline?BaselineLibrary:Library),{patientId:id(1)}));\n")
  fs.writeFileSync(dynamic,'export default function dynamic(){return ()=>null}')
  await new Promise<void>((resolve,reject)=>{
    const compiler=webpack({mode:'development',target:'web',devtool:false,entry,
      plugins:[new webpack.DefinePlugin({process:JSON.stringify({env:{NODE_ENV:'development'},browser:true})}),new webpack.NormalModuleReplacementPlugin(/^@\/app\/actions\//,resource=>{resource.request=adapter})],
      output:{path:directory,filename:'review.js',publicPath:'/'},resolve:{extensions:['.ts','.tsx','.js'],alias:{'next/navigation$':adapter,'next-auth/react$':adapter,'next/dynamic$':dynamic,'@':path.resolve('src')}},
      module:{rules:[{test:/\.tsx?$/,exclude:resource=>resource.includes('node_modules')&&!resource.startsWith(directory),use:loader}]},
    })
    compiler.run((error,stats)=>compiler.close(()=>{if(error)reject(error);else if(stats?.hasErrors())reject(new Error(stats.toString({all:false,errors:true})));else resolve()}))
  })
  bundle=fs.readFileSync(path.join(directory,'review.js'),'utf8')
  css=(await postcss([tailwindcss(path.resolve('tailwind.config.ts'))]).process(fs.readFileSync('src/app/globals.css','utf8'),{from:path.resolve('src/app/globals.css')})).css
})
test.afterAll(()=>{if(directory&&path.dirname(path.resolve(directory))===path.resolve('node_modules/.cache')&&path.basename(directory).startsWith('client-documents-'))fs.rmSync(directory,{recursive:true,force:true})})
test.beforeEach(async({page})=>{
  const startupErrors:string[]=[]
  page.on('pageerror',error=>startupErrors.push(error.message))
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.pathname==='/api/storage/upload'){
      if(route.request().method()==='DELETE'){await route.fulfill({contentType:'application/json',body:JSON.stringify({success:true})});return}
      const body=route.request().postData()??''
      const purpose=body.match(/name="purpose"\r\n\r\n([^\r]+)/)?.[1]
      await page.evaluate(value=>(window as any).documentReview.uploads.push(value),purpose)
      await route.fulfill({contentType:'application/json',body:JSON.stringify({path:'synthetic-upload.pdf',cleanupToken:'synthetic-proof'})});return
    }
    if(url.pathname==='/api/storage/download'){await route.fulfill({contentType:'application/pdf',body:Buffer.from('%PDF-1.4 synthetic fixture')});return}
    await route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><div id="root"></div></body></html>'})
  })
  await page.goto('https://app.example.test/');await page.addStyleTag({content:css});await page.addScriptTag({content:bundle});expect(startupErrors).toEqual([])
})

test('the shared table consolidates origins, uses server filters and downloads by authorized ID',async({page},info)=>{
  await page.evaluate(()=>(window as any).mountLibrary())
  await expect(page.getByRole('table',{name:'Client documents'}).getByRole('row')).toHaveCount(5)
  await expect(page.getByRole('button',{name:'Sort by Source',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Sort by Source',exact:true}).focus()
  await page.keyboard.press('Enter')
  await expect.poll(()=>page.evaluate(()=>(window as any).documentReview.reads.at(-1)?.sort)).toBe('source')
  await page.getByRole('combobox',{name:'Document source'}).selectOption('incident')
  await expect(page.getByRole('button',{name:'Open Synthetic incident.pdf'})).toBeVisible()
  await expect(page.getByRole('table',{name:'Client documents'}).getByRole('row')).toHaveCount(2)
  await page.getByRole('button',{name:'Open Synthetic incident.pdf'}).focus()
  await page.keyboard.press('Enter')
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download',exact:true}).click()
  expect((await download).suggestedFilename()).toBe('Synthetic incident.pdf')
  await page.getByRole('button',{name:'Close',exact:true}).click()
  await page.getByRole('combobox',{name:'Document source'}).selectOption('all')
  await page.screenshot({path:info.outputPath('synthetic-consolidated-document-table.png'),fullPage:true})
  await page.setViewportSize({width:390,height:844})
  await page.screenshot({path:info.outputPath('synthetic-consolidated-documents-mobile.png'),fullPage:true})
})

test('visible document and contract download buttons support keyboard use and defer attachment reads',async({page},info)=>{
  await page.evaluate(()=>(window as any).mountDownloadTable('documents',true))
  await expect(page.getByRole('button',{name:'Open Synthetic contract.pdf'})).toBeVisible()
  await page.screenshot({path:info.outputPath('synthetic-download-documents-before.png'),fullPage:true})
  await page.evaluate(()=>(window as any).mountDownloadTable('documents'))
  const button=page.getByRole('button',{name:'Download Synthetic incident.pdf',exact:true})
  await expect(button).toBeVisible()
  await expect(button).toHaveText('')
  await expect(button).toHaveAttribute('title','Download')
  await button.focus()
  const documentDownload=page.waitForEvent('download')
  await page.keyboard.press('Enter')
  expect((await documentDownload).suggestedFilename()).toBe('Synthetic incident.pdf')
  await expect(page.getByRole('heading',{name:'Document details'})).toHaveCount(0)
  await page.screenshot({path:info.outputPath('synthetic-download-documents-after.png'),fullPage:true})
  await page.evaluate(()=>(window as any).mountDownloadTable('contracts',true))
  await expect(page.getByRole('button',{name:'Open Synthetic agreement',exact:true})).toBeVisible()
  await page.screenshot({path:info.outputPath('synthetic-download-contracts-before.png'),fullPage:true})
  await page.evaluate(()=>{(window as any).documentReview.reads=[];(window as any).mountDownloadTable('contracts')})
  const contractButton=page.getByRole('button',{name:'Download documents for Synthetic agreement',exact:true})
  await expect(contractButton).toBeVisible()
  await expect(contractButton).toHaveText('')
  await expect(contractButton).toHaveAttribute('title','Download contract documents')
  expect(await page.evaluate(()=>(window as any).documentReview.reads.length)).toBe(0)
  await page.screenshot({path:info.outputPath('synthetic-download-contracts-after.png'),fullPage:true})
  await contractButton.focus()
  const directContractDownload=page.waitForEvent('download')
  await page.keyboard.press('Enter')
  expect((await directContractDownload).suggestedFilename()).toBe('Synthetic contract.pdf')
  await expect(page.getByRole('heading',{name:'Download contract documents'})).toHaveCount(0)
  expect(await page.evaluate(()=>(window as any).documentReview.reads.length)).toBe(1)
  await page.evaluate(()=>{const w=window as any;const file=w.documentReview.docs.find((r:any)=>r.source_type==='contract');w.documentReview.docs.push({...file,id:'57000000-0000-4000-8000-000000000999',file_name:'Synthetic second contract.pdf'})})
  await expect(contractButton).toBeEnabled()
  await contractButton.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading',{name:'Download contract documents'})).toBeVisible()
  await expect(page.getByRole('button',{name:'Download Synthetic second contract.pdf',exact:true})).toBeVisible()
  expect(await page.evaluate(()=>(window as any).documentReview.reads.length)).toBe(2)
  const contractDownload=page.waitForEvent('download')
  await page.getByRole('button',{name:'Download Synthetic contract.pdf',exact:true}).click()
  expect((await contractDownload).suggestedFilename()).toBe('Synthetic contract.pdf')
  await expect(page.getByRole('heading',{name:'Edit Contract',exact:true})).toHaveCount(0)
  await page.getByRole('button',{name:'Open Synthetic contract.pdf'}).click()
  await expect(page.getByRole('heading',{name:'Document details'})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading',{name:'Document details'})).toHaveCount(0)
  await expect(page.getByRole('heading',{name:'Download contract documents'})).toBeVisible()
  await page.setViewportSize({width:390,height:844})
  await page.screenshot({path:info.outputPath('synthetic-download-contract-documents-mobile.png'),fullPage:true})
  const mobileDownload=page.getByRole('button',{name:'Download Synthetic contract.pdf',exact:true})
  await mobileDownload.scrollIntoViewIfNeeded()
  await expect(mobileDownload).toBeInViewport()
  await page.screenshot({path:info.outputPath('synthetic-download-contract-action-mobile.png'),fullPage:true})
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading',{name:'Download contract documents'})).toHaveCount(0)
})

test('creating a contract uploads its queued document once and opens the attachment next to contract metadata',async({page},info)=>{
  await page.evaluate(()=>(window as any).mountContract())
  expect(await page.evaluate(()=>(window as any).documentReview.reads.length)).toBe(0)
  await page.getByLabel('Choose client documents').setInputFiles({name:'Synthetic signed contract.pdf',mimeType:'application/pdf',buffer:Buffer.from('synthetic contract')})
  expect(await page.evaluate(()=>(window as any).documentReview.uploads.length)).toBe(0)
  await page.screenshot({path:info.outputPath('synthetic-contract-with-queued-document.png'),fullPage:true})
  await page.getByRole('button',{name:'Save Contract',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).documentReview.contractFinished)).toBe(true)
  expect(await page.evaluate(()=>(window as any).documentReview.uploads)).toEqual(['client-contract-document'])
  expect(await page.evaluate(()=>(window as any).documentReview.commits[0].contractId)).toBe('57000000-0000-4000-8000-000000000002')
  await page.evaluate(()=>(window as any).mountContracts())
  await expect(page.getByRole('heading',{name:'Edit Contract',exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Open Synthetic signed contract.pdf'})).toBeVisible()
  await page.screenshot({path:info.outputPath('synthetic-contract-metadata-and-attachments.png'),fullPage:true})
})

test('the actual incident form validates required fields, commits a verified attachment and downloads it',async({page},info)=>{
  await page.evaluate(()=>(window as any).mountProfile('incidents'))
  await page.getByRole('button',{name:'Report Incident',exact:true}).click()
  await page.getByLabel('Incident Date',{exact:false}).fill('2026-12-07')
  await page.getByLabel('Reporting Date',{exact:false}).fill('2026-12-07')
  await page.getByLabel('Primary Contact Person',{exact:false}).fill('Synthetic reporter')
  await page.getByLabel('Description',{exact:false}).fill('Synthetic incident fixture')
  await page.locator('input[type=file]').filter({visible:false}).first().setInputFiles({name:'Synthetic incident attachment.pdf',mimeType:'application/pdf',buffer:Buffer.from('synthetic incident')})
  await page.screenshot({path:info.outputPath('synthetic-incident-report-upload.png'),fullPage:true})
  await page.getByRole('button',{name:/Save Report|Save Incident|Submit Report/}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).documentReview.commits.length)).toBe(1)
  expect(await page.evaluate(()=>(window as any).documentReview.commits[0].incidentId)).toBe('57000000-0000-4000-8000-000000000040')
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download Synthetic incident attachment.pdf',exact:true}).click()
  expect((await download).suggestedFilename()).toBe('Synthetic incident attachment.pdf')
  await page.evaluate(()=>(window as any).mountProfile('documents'))
  await expect(page.getByRole('button',{name:'Open Synthetic incident attachment.pdf'})).toBeVisible()
})

test('an incident with a lost attachment confirmation is retained and duplicate submission is blocked',async({page},info)=>{
  await page.evaluate(()=>{const w=window as any;w.documentReview.failCommit=true;w.documentReview.attachedDuringRecovery=true;w.mountProfile('incidents')})
  await page.getByRole('button',{name:'Report Incident',exact:true}).click()
  await page.getByLabel('Incident Date',{exact:false}).fill('2026-12-07')
  await page.getByLabel('Reporting Date',{exact:false}).fill('2026-12-07')
  await page.getByLabel('Primary Contact Person',{exact:false}).fill('Synthetic reporter')
  await page.getByLabel('Description',{exact:false}).fill('Synthetic lost confirmation')
  await page.locator('input[type=file]').filter({visible:false}).first().setInputFiles({name:'Synthetic retained incident.pdf',mimeType:'application/pdf',buffer:Buffer.from('synthetic incident')})
  await page.getByRole('button',{name:'Submit Report'}).click()
  await expect(page.getByText('The report may already be saved. Close this window to refresh incidents before adding another report.')).toBeVisible()
  await expect(page.getByRole('button',{name:'Submit Report'})).toBeDisabled()
  await page.screenshot({path:info.outputPath('synthetic-incident-unconfirmed-save.png'),fullPage:true})
  expect(await page.evaluate(()=>(window as any).documentReview.discards)).toBe(1)
  const refreshes=await page.evaluate(()=>(window as any).documentReview.refreshes)
  await page.getByRole('button',{name:'Cancel',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as any).documentReview.refreshes)).toBeGreaterThan(refreshes)
})

test('client profile documents use a lazy table instead of separate lists and paging stays bounded',async({page},info)=>{
  await page.evaluate(()=>(window as any).mountProfile('overview'))
  await expect(page.getByRole('heading',{name:'Personal Information'})).toBeVisible()
  expect(await page.evaluate(()=>(window as any).documentReview.reads.length)).toBe(0)
  await page.evaluate(()=>(window as any).mountProfile('documents'))
  await expect(page.getByRole('table',{name:'Client documents'})).toBeVisible()
  await page.screenshot({path:info.outputPath('synthetic-client-documents-after.png'),fullPage:true})
  await page.evaluate(()=>{const w=window as any;const seed=w.documentReview.docs[0];w.documentReview.docs=Array.from({length:31},(_,i)=>({...seed,id:'57000000-0000-4000-8000-'+String(300+i).padStart(12,'0'),file_name:'Synthetic file '+String(i).padStart(2,'0')+'.pdf'}))})
  await page.getByRole('button',{name:'Refresh',exact:true}).click()
  await expect(page.getByRole('table',{name:'Client documents'}).getByRole('row')).toHaveCount(26)
  await page.getByRole('button',{name:'Next',exact:true}).click()
  await expect(page.getByRole('table',{name:'Client documents'}).getByRole('row')).toHaveCount(7)
})
