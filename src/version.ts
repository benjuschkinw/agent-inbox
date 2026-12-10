import { staticLabels } from "./config";
import type { Env } from "./env";
import { sha256Hex } from "./util";

/** A job counts as overdue after this long past its next_run_at (the Running tab marks it then). Shared with ui.ts. */
export const OVERDUE_AFTER_MS = 3_600_000;

/** A running/waiting job without next_run_at and without a report for this long is flagged as silent (the Running tab). */
export const STALE_AFTER_MS = 2 * 24 * 3_600_000;

type Aggregate = Record<string, number | null>;

/**
 * Cheap fingerprint of everything the dashboard renders, except purely relative time labels
 * ("5 min ago"). Only aggregates: counts, sums and maxima of state/time columns, so any added,
 * removed, answered, withdrawn, parked, urgent-flagged or re-reported row moves it. Pickups count
 * only as a set (a first pickup changes "never picked up"); later pickup times are relative labels
 * and must not trigger a reload on every agent poll. The inbox page embeds the value it was rendered
 * with; /inbox/version returns the current one, and the page reloads only when they differ.
 */
export async function dashboardVersion(env: Env, now = Date.now()): Promise<string> {
  const results = await env.DB.batch<Aggregate>([
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(CASE status WHEN 'open' THEN 1 WHEN 'answered' THEN 2 WHEN 'done' THEN 3 ELSE 4 END), 0) AS st,
              COALESCE(SUM(urgent), 0) AS u, COALESCE(SUM(snoozed_at), 0) AS sn, COALESCE(SUM(snoozed_at IS NOT NULL), 0) AS snc,
              COALESCE(SUM(created_at), 0) AS cs, COALESCE(MAX(created_at), 0) AS cm, COALESCE(SUM(answered_at), 0) AS an,
              COALESCE(SUM(done_at), 0) AS dn, COALESCE(SUM(withdrawn_at), 0) AS wd FROM items`,
    ),
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(last_report_at), 0) AS lr, COALESCE(MAX(last_report_at), 0) AS lm,
              COALESCE(SUM(next_run_at IS NOT NULL AND next_run_at < ?1), 0) AS od,
              COALESCE(SUM(state != 'paused' AND next_run_at IS NULL AND last_report_at < ?2), 0) AS stale FROM jobs`,
    ).bind(now - OVERDUE_AFTER_MS, now - STALE_AFTER_MS),
    env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(connection_id)), 0) AS l FROM connection_pickups`),
    env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(created_at), 0) AS c FROM connections`),
    // Unread answers per agent row ("1 Antwort noch nicht gelesen"): moves when an answer arrives or an agent reads it.
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(i.connection_id)), 0) AS l FROM items i
       LEFT JOIN connection_pickups p ON p.connection_id = i.connection_id
       WHERE i.status = 'answered' AND (p.last_check_at IS NULL OR i.answered_at > p.last_check_at)`,
    ),
  ]);
  const statics = [...staticLabels(env.STATIC_TOKEN_HASHES)].sort().join(",");
  const digest = await sha256Hex(JSON.stringify([...results.map((r) => r.results[0] ?? {}), statics]));
  return digest.slice(0, 16);
}
