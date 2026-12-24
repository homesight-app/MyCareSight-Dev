import test from 'node:test'
import assert from 'node:assert/strict'
import { addUtcDays, utcDate, utcWeekday } from '../dist/dates.js'
import { errorCode, sanitizedError } from '../dist/log.js'
import { processQueueItem } from '../dist/worker.js'
import { discoverVisitRefills } from '../dist/discovery.js'
import { assertJobDatabaseTarget } from '../dist/database-target.js'
import { jobEnvironment, reminderRecipient } from '../dist/config.js'

test('higher-environment jobs require the expected Neon branch, database and restricted job role', async () => {
  const env = { WEBSITE_SITE_NAME:'mycaresight-staging-jobs', JOBS_ENVIRONMENT:'production-staging',
    JOBS_EXPECTED_BRANCH_ID:'br-staging-test', JOBS_EXPECTED_DATABASE:'neondb' }
  const good = { database_name:'neondb', branch_id:'br-staging-test', role_ok:true }
  let reads=0
  const db = identity => async strings => {
    reads++
    assert.match(strings.join(''), /current_setting\('neon.branch_id',true\)/)
    assert.match(strings.join(''), /session_user='mycaresight_jobs'/)
    return [identity]
  }
  await assertJobDatabaseTarget(db(good),env)
  for (const identity of [{...good, branch_id:'br-production-test'}, {...good,database_name:'other'}, {...good,role_ok:false}]) {
    await assert.rejects(assertJobDatabaseTarget(db(identity),env), {code:'JOB_TARGET_MISMATCH'})
  }
  await assert.rejects(assertJobDatabaseTarget(db(good),{...env,JOBS_EXPECTED_BRANCH_ID:undefined}),{code:'JOB_TARGET_CONFIG_INVALID'})
  await assert.rejects(assertJobDatabaseTarget(db(good),{...env,JOBS_ENVIRONMENT:'production'}),{code:'JOB_ENVIRONMENT_MISMATCH'})
  await assert.rejects(assertJobDatabaseTarget(db(good),{WEBSITE_SITE_NAME:'mycaresight-prod-jobs'}),{code:'JOB_ENVIRONMENT_MISMATCH'})
  assert.equal(reads,4)
  await assertJobDatabaseTarget(db(good),{WEBSITE_SITE_NAME:'mycaresight-uat-jobs'})
})

test('staging reminders use the test recipient and other environments retain their recipient', () => {
  const staging={WEBSITE_SITE_NAME:'mycaresight-staging-jobs',JOBS_ENVIRONMENT:'production-staging',JOBS_TEST_EMAIL_RECIPIENT:'test@example.test'}
  assert.equal(reminderRecipient('original@example.test',staging),'test@example.test')
  assert.throws(()=>reminderRecipient('original@example.test',{...staging,JOBS_TEST_EMAIL_RECIPIENT:''}),{code:'JOB_TEST_RECIPIENT_INVALID'})
  assert.throws(()=>reminderRecipient('original@example.test',{...staging,JOBS_TEST_EMAIL_RECIPIENT:'test@example.test,other@example.test'}),{code:'JOB_TEST_RECIPIENT_INVALID'})
  assert.equal(reminderRecipient('original@example.test',{WEBSITE_SITE_NAME:'mycaresight-prod-jobs',JOBS_ENVIRONMENT:'production'}),'original@example.test')
  assert.equal(jobEnvironment({WEBSITE_SITE_NAME:'mycaresight-uat-jobs'}),'uat')
})

test('UTC recurrence calculations remain stable across month and leap boundaries', () => {
  assert.equal(addUtcDays('2028-02-09', 21), '2028-03-01')
  assert.equal(addUtcDays('2026-12-20', 21), '2027-01-10')
  assert.equal(utcWeekday('2026-09-24'), 4)
  assert.equal(utcDate(new Date('2026-09-24T23:59:59Z')), '2026-09-24')
})

test('telemetry exposes allowlisted error codes and suppresses error messages', () => {
  assert.equal(errorCode({ code: '23505', message: 'sensitive row content' }), '23505')
  assert.equal(errorCode(new Error('sensitive row content')), 'UNCLASSIFIED_ERROR')
  assert.equal(errorCode({ code: 'bad code with spaces' }), 'UNCLASSIFIED_ERROR')

  const sanitized = sanitizedError('28P01')
  assert.equal(sanitized.code, '28P01')
  assert.equal(sanitized.name, 'BackgroundJobError')
  assert.equal(sanitized.message, 'Background job failed: 28P01')
  assert.equal(sanitized.message.includes('sensitive row content'), false)
})

test('refill discovery uses a bounded Pacific-date window and enqueues one batch', async () => {
  const statements = []
  const db = async (strings, ...values) => {
    const query = strings.join('?')
    statements.push({ query, values })
    if (query.includes('INSERT INTO background_job_runs')) return [{ id: 'synthetic-run' }]
    if (query.includes('WITH occurrences')) return [{ examined: 3, queued: 2 }]
    return []
  }
  assert.deepEqual(await discoverVisitRefills(db, new Date('2026-12-17T04:00:00Z')), { duplicate: false, examined: 3, queued: 2 })
  assert.equal(statements[0].values[1], '2026-12-16')
  assert.match(statements[1].query, /generate_series\(0,20\)/)
  assert.match(statements[1].query, /visit_series_refill_templates/)
  assert.match(statements[1].query, /INSERT INTO background_job_outbox/)
  assert.equal(statements.length, 3)
})

test('the queued worker skips legacy jobs and records an over-limit outcome for a current job', async () => {
  const work = { id: 'item', agency_id: 'agency', subject_id: 'series', job_name: 'refill-visit-series', status: 'processing' }
  for (const version of ['refill', 'refill-v2']) {
    const statements = []
    const db = async (strings, ...values) => {
      const query = strings.join('?')
      statements.push({ query, values })
      if (query.includes('WITH claimed')) return [{ ...work, idempotency_key: `${version}:series:2026-12-18:2026-12-16` }]
      if (query.includes('FOR UPDATE')) return [{ status: 'processing' }]
      if (query.includes('refill_visit_occurrence')) return [{ visit_id: null, review_code: 'WEEKLY_LIMIT_EXCEEDED' }]
      return []
    }
    db.begin = async run => run(db)
    assert.deepEqual(await processQueueItem(db, 'outbox'), { skipped: true })
    const refill = statements.find(({ query }) => query.includes('refill_visit_occurrence'))
    if (version === 'refill') {
      assert.equal(refill, undefined)
      assert.match(statements.at(-1).query, /LEGACY_REFILL_ITEM/)
    } else {
      assert.deepEqual(refill?.values, ['agency', 'series', '2026-12-18'])
      assert.ok(statements.at(-1).values.includes('WEEKLY_LIMIT_EXCEEDED'))
    }
  }
})
