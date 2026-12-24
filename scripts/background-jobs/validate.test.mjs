import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const shell = process.env.BASH_EXECUTABLE || 'bash'
const scripts = ['resolve-target', 'verify-release', 'verify-function-app', 'verify-functions']

test('all deployment scripts parse as Bash', () => {
  for (const script of scripts) {
    const result = spawnSync(shell, ['-n', `scripts/background-jobs/${script}.sh`], {encoding:'utf8'})
    assert.equal(result.status,0,result.stderr || result.error?.message)
  }
})

test('the two higher environments resolve their own resources and never use the other migration branch as a fallback', () => {
  const directory=mkdtempSync(join(tmpdir(),'jobs-deployment-test-'))
  try {
    const guid='00000000-0000-4000-8000-000000000001'
    const output=join(directory,'output.txt').replace(/\\/g,'/')
    const shared={...process.env,AZURE_SUBSCRIPTION_ID:guid,AZURE_TENANT_ID:guid,JOBS_AZURE_CLIENT_ID:guid,
      STAGING_BRANCH_ID:'br-staging-synthetic',STAGING_DATABASE:'neondb',PRODUCTION_BRANCH_ID:'br-production-synthetic',PRODUCTION_DATABASE:'neondb',GITHUB_OUTPUT:output}
    const run=extras=>spawnSync(shell,['scripts/background-jobs/resolve-target.sh'],{encoding:'utf8',env:{...shared,...extras}})
    const staging=run({JOBS_TARGET:'production-staging',APP_URL:'https://staging.example.test'})
    assert.equal(staging.status,0,staging.stderr)
    const staged=readFileSync(output,'utf8')
    assert.match(staged,/app_name=mycaresight-staging-jobs/)
    assert.match(staged,/resource_group=rg-mycaresight-prod\n/)
    assert.match(staged,/vault_name=kv-mycaresight-stg\n/)
    assert.match(staged,/expected_branch=br-staging-synthetic/)
    assert.equal(run({JOBS_TARGET:'production',APP_URL:'https://prod.example.test',PRODUCTION_BRANCH_ID:''}).status,1)
    assert.equal(run({JOBS_TARGET:'production',APP_URL:'https://staging.example.test'}).status,1)
    assert.equal(run({JOBS_TARGET:'uat',APP_URL:'https://uat.example.test'}).status,1)
    assert.equal(run({JOBS_TARGET:'production',APP_URL:'https://prod.example.test'}).status,0)
    const all=readFileSync(output,'utf8')
    assert.match(all.slice(staged.length),/app_name=mycaresight-prod-jobs/)
    assert.match(all.slice(staged.length),/resource_group=rg-mycaresight-prod\n/)
    assert.match(all.slice(staged.length),/vault_name=kv-mcs-prod-amc6lvbswu\n/)
    assert.match(all.slice(staged.length),/expected_branch=br-production-synthetic/)
  } finally { rmSync(directory,{recursive:true,force:true}) }
})

test('manual workflows preserve deployment boundaries and all five triggers begin disabled', () => {
  const workflow=name=>readFileSync(`.github/workflows/${name}.yml`,'utf8')
  const staging=workflow('staging-background-jobs'),production=workflow('production-background-jobs'),shared=workflow('deploy-background-jobs')
  for(const wrapper of [staging,production]) {
    assert.match(wrapper,/workflow_dispatch:/)
    assert.match(wrapper,/github.ref == 'refs\/heads\/main'/)
    assert.doesNotMatch(wrapper,/\n  push:/)
  }
  assert.match(staging,/group: mycaresight-production-staging-deployment/)
  assert.match(production,/group: mycaresight-production-deployment/)
  assert.match(production,/DEPLOY PRODUCTION JOBS/)
  assert.match(shared,/environment: \$\{\{ inputs.target == 'production' && 'Production' \|\| 'production-staging' \}\}/)
  assert.ok(shared.indexOf('verify-release.sh') < shared.indexOf('Azure/functions-action@v1'))
  assert.ok(shared.indexOf('verify-function-app.sh') < shared.indexOf('Azure/functions-action@v1'))
  assert.match(shared,/verify-functions.sh/)
  assert.match(workflow('manual_production'),/run-name: Production web - \$\{\{ inputs.release_sha \}\}/)
  const bicep=readFileSync('infra/background-jobs/main.bicep','utf8')
  assert.match(bicep,/JOBS_ENABLED: 'false'/)
  for(const name of ['syncVisitStatuses','discoverVisitRefills','discoverLeadReminders','dispatchJobOutbox','processBackgroundJob']) {
    assert.ok(bicep.includes(`'AzureWebJobs.${name}.Disabled': 'true'`))
  }
  assert.doesNotMatch(shared,/appsettings set|JOBS_ENABLED: 'true'/)
})

test('higher environments reuse their existing vaults and keep code deployment permissions separate', () => {
  const bicep = readFileSync('infra/background-jobs/main.bicep', 'utf8')
  const infra = readFileSync('.github/workflows/production-background-jobs-infra.yml', 'utf8')
  const deploy = readFileSync('.github/workflows/deploy-background-jobs.yml', 'utf8')
  const verifier = readFileSync('scripts/background-jobs/verify-function-app.sh', 'utf8')
  assert.match(bicep, /var createKeyVault = deploymentEnvironment == 'uat'/)
  assert.match(bicep, /'kv-mycaresight-stg' : 'kv-mcs-prod-amc6lvbswu'/)
  for (const resource of ['keyVault', 'keyVaultDiagnostics', 'roleKeyVaultSecretsUser']) {
    assert.match(bicep, new RegExp(`resource ${resource} '[^']+' = if \\(createKeyVault\\)`))
  }
  assert.match(bicep, /var mailgunSecretPrefix = createKeyVault \? 'uat' : '\$\{nameSegment\}-jobs'/)
  assert.match(infra, /JOBS_INFRA_AZURE_CLIENT_ID/)
  assert.match(infra, /properties.enableRbacAuthorization/)
  assert.match(infra, /--name "\$APP_NAME" --resource-group "\$RESOURCE_GROUP"/)
  assert.doesNotMatch(infra, /az group create/)
  assert.match(deploy, /EXPECTED_VAULT_NAME: \$\{\{ steps.target.outputs.vault_name \}\}/)
  assert.doesNotMatch(deploy, /JOBS_INFRA_AZURE_CLIENT_ID/)
  assert.match(verifier, /\.vaultName == \$vault/)
  assert.match(verifier, /\$\{SECRET_PREFIX\}-jobs-mailgun-api-key/)
  assert.match(bicep, /'vnet-mycaresight-prod', 'snet-functions-\$\{nameSegment\}'/)
  assert.match(bicep, /deploymentEnvironment == 'uat' \? \{\} : \{\s*virtualNetworkSubnetId: functionSubnetId/)
  assert.match(infra, /Microsoft.App\/environments/)
  assert.match(verifier, /properties.virtualNetworkSubnetId/)
})
