import type { Db } from './db.js'
import { utcDate } from './dates.js'
import { enqueueItem, finishRun, startRun, withRunFailure } from './job-control.js'
import { workerRelease } from './release.js'

const VERSION = workerRelease

export async function discoverVisitRefills(db: Db, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  const runId = await startRun(db, 'discover-visit-series-refill', today, now, VERSION)
  if (!runId) return { duplicate: true, examined: 0, queued: 0 }
  return withRunFailure(db,runId,async()=>{
    const [counts] = await db<{ examined: number; queued: number }[]>`
    WITH occurrences AS (
    SELECT series.id,series.agency_id,'refill-v2:'||series.id::text||':'||candidate.day::text||':'||${today}::text AS job_key
    FROM visit_series series
    CROSS JOIN LATERAL (
      SELECT ${today}::date + days.offset_days AS day
      FROM generate_series(0,20) days(offset_days)
      WHERE public.refill_series_occurs_on(series.repeat_frequency,series.days_of_week::integer[],series.repeat_monthly_rules,
        series.repeat_start,series.repeat_end,${today}::date + days.offset_days)
    ) candidate
    JOIN LATERAL (
      SELECT template.storage_timezone,template.visit_timezone,template.start_time
      FROM visit_series_refill_templates template WHERE template.series_id=series.id
        AND template.effective_from<=candidate.day AND template.weekday IN (-1,extract(dow FROM candidate.day)::integer)
      ORDER BY template.effective_from DESC,template.weekday DESC LIMIT 1
    ) template ON true
    WHERE series.status='active'
      AND ((candidate.day+template.start_time) AT TIME ZONE template.visit_timezone)>${now.toISOString()}::timestamptz
      AND NOT EXISTS (
      SELECT 1 FROM scheduled_visits visit WHERE visit.visit_series_id=series.id
        AND (visit.series_occurrence_date=candidate.day OR (visit.series_occurrence_date IS NULL AND visit.visit_date=
          ((candidate.day+template.start_time) AT TIME ZONE template.storage_timezone AT TIME ZONE 'UTC')::date))
    )
    ORDER BY candidate.day,series.agency_id,series.id
    LIMIT 10000
    ), items AS (
      INSERT INTO background_job_items(run_id,job_name,agency_id,subject_type,subject_id,idempotency_key)
      SELECT ${runId}::uuid,'refill-visit-series',agency_id,'visit_series',id,job_key FROM occurrences
      ON CONFLICT(idempotency_key) DO NOTHING RETURNING id
    ), outbox AS (
      INSERT INTO background_job_outbox(job_item_id) SELECT id FROM items RETURNING id
    )
    SELECT (SELECT count(*)::integer FROM occurrences) AS examined,(SELECT count(*)::integer FROM outbox) AS queued
  `
    const result = counts ?? { examined: 0, queued: 0 }
    await finishRun(db, runId, result)
    return { duplicate: false, ...result }
  })
}

export async function discoverLeadReminders(db: Db, now = new Date()) {
  const today = utcDate(now)
  const runId = await startRun(db, 'discover-lead-task-reminders', today, now, VERSION)
  if (!runId) return { duplicate: true, examined: 0, queued: 0 }
  return withRunFailure(db,runId,async()=>{
    const rows = await db<{ task_id:string; agency_id:string|null; recipient_id:string }[]>`
    SELECT task.id AS task_id, lead.agency_id, recipient.recipient_id
    FROM lead_tasks task
    JOIN leads lead ON lead.id=task.lead_id
    CROSS JOIN LATERAL (
      SELECT DISTINCT recipient_id FROM unnest(ARRAY[task.created_by, task.assigned_to]) recipient_id
      WHERE recipient_id IS NOT NULL
    ) recipient
    JOIN user_profiles profile ON profile.id=recipient.recipient_id AND profile.is_active=true
    WHERE task.due_date=${today}::date AND task.completed_at IS NULL
    ORDER BY lead.agency_id, task.id, recipient.recipient_id
    LIMIT 25000
  `
    let queued=0
    for (const row of rows) {
      if (await enqueueItem(db, { runId, jobName:'deliver-lead-task-reminder', agencyId:row.agency_id,
        subjectType:'lead_task_recipient', subjectId:row.task_id, recipientId:row.recipient_id,
        key:`reminder:${row.task_id}:${row.recipient_id}:${today}` })) queued++
    }
    await finishRun(db, runId, { examined: rows.length, queued })
    return { duplicate:false, examined:rows.length, queued }
  })
}
