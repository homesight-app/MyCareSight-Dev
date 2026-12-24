import type { Db } from './db.js'
import { jobEnvironment } from './config.js'

/** Called before any job mutation. Never return database/credential details to logs. */
export async function assertJobDatabaseTarget(db: Db, env: NodeJS.ProcessEnv = process.env) {
  const environment = jobEnvironment(env)
  const expectedBranch = env.JOBS_EXPECTED_BRANCH_ID?.trim()
  const expectedDatabase = env.JOBS_EXPECTED_DATABASE?.trim()
  const bindingRequired = environment === 'production-staging' || environment === 'production'
  if (bindingRequired || expectedBranch || expectedDatabase) {
    if (!expectedBranch || !/^br-[a-z0-9-]+$/.test(expectedBranch) || !expectedDatabase) {
      throw Object.assign(new Error('Job database binding is incomplete'), {code:'JOB_TARGET_CONFIG_INVALID'})
    }
  }
  const [identity] = await db<{database_name:string;branch_id:string|null;role_ok:boolean}[]>`
    SELECT current_database() AS database_name, current_setting('neon.branch_id',true) AS branch_id,
      session_user='mycaresight_jobs' AND current_user='mycaresight_jobs' AND EXISTS (
        SELECT 1 FROM pg_roles role WHERE rolname=current_user AND rolcanlogin AND NOT rolsuper
          AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolinherit AND NOT rolbypassrls
          AND NOT EXISTS (SELECT 1 FROM pg_auth_members membership WHERE membership.member=role.oid)
      ) AS role_ok
  `
  if (!identity?.role_ok || (expectedBranch && identity.branch_id !== expectedBranch) ||
      (expectedDatabase && identity.database_name !== expectedDatabase)) {
    throw Object.assign(new Error('Job database target mismatch'), {code:'JOB_TARGET_MISMATCH'})
  }
}
