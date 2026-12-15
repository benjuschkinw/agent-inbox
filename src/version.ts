import { staticLabels } from "./config";
import type { Env } from "./env";
import { sha256Hex } from "./util";

/** A job counts as overdue after this long past its next_run_at (the Running tab marks it then). Shared with ui.ts. */
export const OVERDUE_AFTER_MS = 3_600_000;

/**
 * "Resting" on the Running tab: an entry that needs no human is resting when it is paused and has not reported for
 * PAUSED_REST_AFTER_MS, or has not reported for SILENT_REST_AFTER_MS without a next_run_at in the future. A future
 * next_run_at keeps a quiet entry active; a "running" state alone does not (a run that stopped reporting is gone).
 * Shared by ui.ts (grouping), store.listJobs (bounded selection) and dashboardVersion (the clock-only change).
 */
export const PAUSED_REST_AFTER_MS = 12 * 3_600_000;
export const SILENT_REST_AFTER_MS = 24 * 3_600_000;

/** The one rule for "resting", on a job's own fields (the SQL twin below must stay equivalent). Callers exclude needs-human jobs. */
export function isResting(job: { state: string; lastReportAt: number; nextRunAt: number | null }, now: number): boolean {
  if (job.state === "paused" && job.lastReportAt < now - PAUSED_REST_AFTER_MS) return true;
  return job.lastReportAt < now - SILENT_REST_AFTER_MS && !(job.nextRunAt !== null && job.nextRunAt > now);
}

/** SQL twin of isResting, with ?{a} = now - PAUSED_REST_AFTER_MS, ?{b} = now - SILENT_REST_AFTER_MS, ?{c} = now. */
export function restingSql(a: string, b: string, c: string): string {
  return `((state = 'paused' AND last_report_at < ${a}) OR (last_report_at < ${b} AND NOT (next_run_at IS NOT NULL AND next_run_at > ${c})))`;
}

/** A deadline closer than this is shown with emphasis (ui.ts, renderOpenItem). Part of the fingerprint, so crossing it refreshes the page. */
export const DEADLINE_SOON_MS = 24 * 3_600_000;

/** An answer that waited this long for pickup gets an attention look in the history (ui.ts); crossing it refreshes the page. */
export const ANSWER_WAITING_ATTENTION_MS = 24 * 3_600_000;

// A connection-wide poll says nothing about a specific originating session.
export const unreadSql = `(i.delivery IN ('waiting','waking','failed') OR
  (i.route IS NULL AND i.delivery IS NULL AND (p.last_check_at IS NULL OR i.answered_at > p.last_check_at)))`;

type Aggregate = Record<string, number | null>;

/**
 * Cheap fingerprint of everything the dashboard renders, except purely relative time labels
 * ("5 min ago"). Only aggregates: counts, sums and maxima of state/time columns, so any added,
 * removed, answered, withdrawn, parked, urgent-flagged or re-reported row moves it. Two of the item
 * aggregates depend on the clock alone, so the page also refreshes when nothing is written: a question
 * whose deadline just passed (it leaves the open list for the history) and one whose deadline moved
 * inside the next 24 hours (its chip gains emphasis). The job texts
 * the human acts on (action, url) add their presence, total length and a cheap checksum (first and
 * last character); that is no digest, but the real guarantee is that only report_status writes
 * them, and it always writes last_report_at with them, which is part of the fingerprint. Pickups count
 * only as a set (a first pickup changes "never picked up"); later pickup times are relative labels
 * and must not trigger a reload on every agent poll. The inbox page embeds the value it was rendered
 * with; /inbox/version returns the current one, and the page reloads only when they differ.
 */
export async function dashboardVersion(env: Env, now = Date.now()): Promise<string> {
  const resting = restingSql("?2", "?3", "?4");
  const results = await env.DB.batch<Aggregate>([
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(CASE status WHEN 'open' THEN 1 WHEN 'answered' THEN 2 WHEN 'done' THEN 3 ELSE 4 END), 0) AS st,
              COALESCE(SUM(urgent), 0) AS u, COALESCE(SUM(snoozed_at), 0) AS sn, COALESCE(SUM(snoozed_at IS NOT NULL), 0) AS snc,
              COALESCE(SUM(created_at), 0) AS cs, COALESCE(MAX(created_at), 0) AS cm, COALESCE(SUM(answered_at), 0) AS an,
              COALESCE(SUM(done_at), 0) AS dn, COALESCE(SUM(withdrawn_at), 0) AS wd,
              COALESCE(SUM(deadline_at), 0) AS dl, COALESCE(SUM(deadline_at IS NOT NULL), 0) AS dlc,
              COALESCE(SUM(if_no_answer IS NOT NULL), 0) AS na, COALESCE(SUM(LENGTH(if_no_answer)), 0) AS nal,
              COALESCE(SUM(status = 'open' AND deadline_at IS NOT NULL AND deadline_at <= ?1), 0) AS dlx,
              COALESCE(SUM(status = 'open' AND deadline_at IS NOT NULL AND deadline_at <= ?2), 0) AS dls FROM items`,
    ).bind(now, now + DEADLINE_SOON_MS),
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(last_report_at), 0) AS lr, COALESCE(MAX(last_report_at), 0) AS lm,
              COALESCE(SUM(action IS NOT NULL), 0) AS ac, COALESCE(SUM(LENGTH(action)), 0) AS al,
              COALESCE(SUM(url IS NOT NULL), 0) AS uc, COALESCE(SUM(LENGTH(url)), 0) AS ul,
              COALESCE(SUM(UNICODE(action) * LENGTH(action) + UNICODE(SUBSTR(action, -1))), 0) AS ak,
              COALESCE(SUM(UNICODE(url) * LENGTH(url) + UNICODE(SUBSTR(url, -1))), 0) AS uk,
              COALESCE(SUM(next_run_at IS NOT NULL AND next_run_at < ?1), 0) AS od,
              COALESCE(SUM(${resting}), 0) AS rs, COALESCE(SUM(CASE WHEN ${resting} THEN last_report_at ELSE 0 END), 0) AS rk FROM jobs`,
    ).bind(now - OVERDUE_AFTER_MS, now - PAUSED_REST_AFTER_MS, now - SILENT_REST_AFTER_MS, now),
    env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(connection_id)), 0) AS l FROM connection_pickups`),
    env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(created_at), 0) AS c FROM connections`),
    // Unread answers per agent row ("1 answer not read yet") and the history lifecycle line (waiting / picked up): moves when an answer arrives or an agent reads it; w counts those waiting past the attention threshold (clock only).
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(i.connection_id)), 0) AS l,
              COALESCE(SUM(i.answered_at <= ?1), 0) AS w,
              SUM(i.delivery = 'waking') AS waking, SUM(i.delivery = 'failed') AS failed FROM items i
       LEFT JOIN connection_pickups p ON p.connection_id = i.connection_id
       WHERE (i.status = 'answered' OR (i.status = 'open' AND i.route IS NOT NULL AND i.deadline_at <= ?2))
         AND ${unreadSql}`,
    ).bind(now - ANSWER_WAITING_ATTENTION_MS, now),
  ]);
  const statics = [...staticLabels(env)].sort().join(",");
  const digest = await sha256Hex(JSON.stringify([...results.map((r) => r.results[0] ?? {}), statics]));
  return digest.slice(0, 16);
}
