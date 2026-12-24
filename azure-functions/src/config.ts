export function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing required setting: ${name}`)
  return value
}

export function jobsEnabled(): boolean {
  return process.env.JOBS_ENABLED === 'true'
}

/** Retained compatibility export; client status changes are always manual now. */
export function clientStatusSchedulerEnabled(): boolean {
  return false
}

export const queueName = process.env.JOBS_QUEUE_NAME?.trim() || 'mycaresight-background-jobs'

type JobEnvironment = 'uat' | 'production-staging' | 'production'

/** Existing UAT installations have no explicit environment binding. The two
 * higher-environment apps must always declare their matching binding. */
export function jobEnvironment(env: NodeJS.ProcessEnv = process.env): JobEnvironment | undefined {
  const app = env.WEBSITE_SITE_NAME?.toLowerCase()
  const expected = app === 'mycaresight-staging-jobs' ? 'production-staging'
    : app === 'mycaresight-prod-jobs' ? 'production' : app === 'mycaresight-uat-jobs' ? 'uat' : undefined
  const configured = env.JOBS_ENVIRONMENT?.trim()
  if ((!configured && expected && expected !== 'uat') ||
      (configured && !['uat','production-staging','production'].includes(configured)) ||
      (expected && configured && configured !== expected)) {
    throw Object.assign(new Error('Job environment configuration mismatch'), {code:'JOB_ENVIRONMENT_MISMATCH'})
  }
  return (configured || expected) as JobEnvironment | undefined
}

/** Staging reminder acceptance uses an approved test mailbox only. */
export function reminderRecipient(recipient: string, env: NodeJS.ProcessEnv = process.env): string {
  if (jobEnvironment(env) !== 'production-staging') return recipient
  const testRecipient = env.JOBS_TEST_EMAIL_RECIPIENT?.trim()
  if (!testRecipient || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(testRecipient)) {
    throw Object.assign(new Error('Missing or invalid staging reminder recipient'), {code:'JOB_TEST_RECIPIENT_INVALID'})
  }
  return testRecipient
}
