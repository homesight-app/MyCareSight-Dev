import type { Db } from './db.js'
import { sendTaskReminder } from './email.js'

type Work = { id:string; job_name:string; agency_id:string|null; subject_id:string; recipient_user_id:string|null; status:string; idempotency_key:string }

async function loadWork(db: Db, outboxId: string): Promise<Work | null> {
  const rows=await db<Work[]>`
    WITH claimed AS (
      UPDATE background_job_items item
      SET status='processing',attempt_count=item.attempt_count+1,
          lease_expires_at=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp()
      FROM background_job_outbox outbox
      WHERE outbox.id=${outboxId} AND item.id=outbox.job_item_id
        AND (item.status IN ('pending','queued','retry')
          OR (item.status='processing' AND item.lease_expires_at<clock_timestamp()))
      RETURNING item.id,item.job_name,item.agency_id,item.subject_id,item.recipient_user_id,item.status,item.idempotency_key
    )
    SELECT * FROM claimed
  `
  return rows[0]??null
}

export async function processQueueItem(db: Db, outboxId: string) {
  const work=await loadWork(db,outboxId)
  if (!work || ['succeeded','skipped','dead_letter'].includes(work.status)) return { skipped:true }
  if (work.job_name==='refill-visit-series') return refillSeries(db,work)
  if (work.job_name==='deliver-lead-task-reminder') return deliverReminder(db,work)
  throw Object.assign(new Error('Unknown job'),{code:'UNKNOWN_JOB_NAME'})
}

async function refillSeries(db: Db, work: Work) {
  const [version, seriesId, occurrence] = work.idempotency_key.split(':')
  return db.begin(async tx => {
    const [item]=await tx<{ status:string }[]>`SELECT status FROM background_job_items WHERE id=${work.id} FOR UPDATE`
    if (!item || ['succeeded','skipped'].includes(item.status)) return { skipped:true }
    if (version !== 'refill-v2' || !work.agency_id || seriesId !== work.subject_id || !/^\d{4}-\d{2}-\d{2}$/.test(occurrence)) {
      await tx`UPDATE background_job_items SET status='skipped',last_error_code='LEGACY_REFILL_ITEM',
        completed_at=clock_timestamp(),lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=${work.id}`
      return { skipped:true }
    }
    const [result] = await tx<{ visit_id: string | null; review_code: string | null }[]>`
      SELECT * FROM public.refill_visit_occurrence(${work.agency_id}::uuid,${work.subject_id}::uuid,${occurrence}::date)`
    if (!result) throw new Error('Refill did not return an outcome')
    await tx`UPDATE background_job_items SET status=${result.visit_id ? 'succeeded' : 'skipped'},
      result_record_id=${result.visit_id},completed_at=clock_timestamp(),lease_expires_at=NULL,
      last_error_code=${result.review_code},updated_at=clock_timestamp() WHERE id=${work.id}`
    return { skipped: !result.visit_id }
  })
}

async function deliverReminder(db: Db, work: Work) {
  if (!work.recipient_user_id) throw Object.assign(new Error('Missing recipient'),{code:'MISSING_RECIPIENT'})
  const rows=await db<{email:string; notification_id:string|null}[]>`
    SELECT profile.email,item.result_record_id AS notification_id FROM background_job_items item
    JOIN lead_tasks task ON task.id=item.subject_id AND task.completed_at IS NULL
    JOIN user_profiles profile ON profile.id=item.recipient_user_id AND profile.is_active=true
    WHERE item.id=${work.id}`
  if (!rows[0]) {
    await db`UPDATE background_job_items SET status='skipped',completed_at=clock_timestamp(),
      updated_at=clock_timestamp() WHERE id=${work.id}`
    return { skipped:true }
  }
  const notificationId=rows[0].notification_id ?? await db.begin(async tx => {
    const [locked]=await tx<{result_record_id:string|null}[]>`
      SELECT result_record_id FROM background_job_items WHERE id=${work.id} FOR UPDATE`
    if (locked.result_record_id) return locked.result_record_id
    const [created]=await tx<{id:string}[]>`INSERT INTO notifications(user_id,title,type,message,icon_type,action_url)
      VALUES (${work.recipient_user_id},'Task due','task_due','A task is due. Sign in to review it.',
        'calendar','/pages/agency/leads') RETURNING id`
    await tx`UPDATE background_job_items SET result_record_id=${created.id},updated_at=clock_timestamp()
      WHERE id=${work.id}`
    return created.id
  })
  await sendTaskReminder(rows[0].email,work.id)
  await db`UPDATE background_job_items SET status='succeeded',completed_at=clock_timestamp(),
    lease_expires_at=NULL,last_error_code=NULL,updated_at=clock_timestamp() WHERE id=${work.id}`
  return { skipped:false }
}

export async function recordFailure(db: Db, outboxId: string, code: string) {
  await db`UPDATE background_job_items item SET
    status=CASE WHEN item.attempt_count>=5 THEN 'dead_letter' ELSE 'retry' END,
    available_at=clock_timestamp()+make_interval(secs=>least(3600,30*power(2,least(item.attempt_count,7)))::int),
    lease_expires_at=NULL,last_error_code=${code},updated_at=clock_timestamp()
    FROM background_job_outbox outbox WHERE outbox.id=${outboxId} AND item.id=outbox.job_item_id`
}
