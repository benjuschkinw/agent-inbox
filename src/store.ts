import { LIMITS, type AskInput, type JobState, type ReportInput } from "./validate";
import { sha256Hex } from "./util";

export type Status = "open" | "answered" | "done" | "withdrawn";

export interface Item {
  id: string;
  connectionId: string;
  label: string;
  question: string;
  context: string;
  options: string[] | null;
  recommendation: string | null;
  status: Status;
  answer: string | null;
  result: string | null;
  createdAt: number;
  answeredAt: number | null;
  doneAt: number | null;
  withdrawnAt: number | null;
  /** Set while the human has parked an open item under "Später". Agents still see it as open. */
  snoozedAt: number | null;
  urgent: boolean;
  tag: string | null;
  why: string | null;
  recommendationReason: string | null;
}

interface Row {
  id: string;
  connection_id: string;
  label: string;
  question: string;
  context: string;
  options_json: string | null;
  recommendation: string | null;
  status: Status;
  answer: string | null;
  result: string | null;
  created_at: number;
  answered_at: number | null;
  done_at: number | null;
  withdrawn_at: number | null;
  snoozed_at: number | null;
  urgent: number;
  tag: string | null;
  why: string | null;
  recommendation_reason: string | null;
}

const COLUMNS =
  "id, connection_id, label, question, context, options_json, recommendation, status, answer, result, created_at, answered_at, done_at, withdrawn_at, snoozed_at, urgent, tag, why, recommendation_reason";

function toItem(row: Row): Item {
  return {
    id: row.id,
    connectionId: row.connection_id,
    label: row.label,
    question: row.question,
    context: row.context,
    options: row.options_json ? (JSON.parse(row.options_json) as string[]) : null,
    recommendation: row.recommendation,
    status: row.status,
    answer: row.answer,
    result: row.result,
    createdAt: row.created_at,
    answeredAt: row.answered_at,
    doneAt: row.done_at,
    withdrawnAt: row.withdrawn_at,
    snoozedAt: row.snoozed_at,
    urgent: row.urgent === 1,
    tag: row.tag,
    why: row.why,
    recommendationReason: row.recommendation_reason,
  };
}

/**
 * Canonical content hash used for idempotency. A JSON array encoding is unambiguous: no field can bleed into another.
 * The newer fields are appended only when at least one is set, so an ask without them keeps the fingerprint it
 * always had (identical re-asks of items created before this field set still deduplicate).
 */
export async function fingerprint(input: AskInput): Promise<string> {
  const base = [input.question, input.context, input.options, input.recommendation];
  const extended = input.urgent || input.tag !== null || input.why !== null || input.recommendationReason !== null;
  return sha256Hex(JSON.stringify(extended ? [...base, input.urgent, input.tag, input.why, input.recommendationReason] : base));
}

export type AskOutcome =
  | { kind: "created"; item: Item }
  | { kind: "duplicate"; item: Item }
  | { kind: "limit" }
  | { kind: "budget" };

export interface ConnectionRef {
  id: string;
  label: string;
}

/**
 * Creates an item, atomically and idempotently:
 * - the partial UNIQUE index (connection_id, fingerprint) WHERE status IN ('open','answered') makes an
 *   identical active item a conflict that the database resolves (ON CONFLICT DO NOTHING);
 * - the cap on active items and the rolling-window creation budget are part of the same
 *   INSERT ... SELECT ... WHERE statement, so concurrent asks cannot overshoot either.
 * Zero changed rows therefore means: identical active item, active cap reached, or budget used up.
 * An identical re-ask returns the existing item and does not consume budget.
 */
export async function createItem(db: D1Database, conn: ConnectionRef, input: AskInput, now = Date.now()): Promise<AskOutcome> {
  const id = crypto.randomUUID();
  const fp = await fingerprint(input);
  const result = await db
    .prepare(
      `INSERT INTO items (id, connection_id, label, question, context, options_json, recommendation, fingerprint, status, created_at,
                          urgent, tag, why, recommendation_reason)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'open', ?9, ?13, ?14, ?15, ?16
       WHERE (SELECT COUNT(*) FROM items WHERE connection_id = ?2 AND status IN ('open', 'answered')) < ?10
         AND (SELECT COUNT(*) FROM items WHERE connection_id = ?2 AND created_at > ?11) < ?12
       ON CONFLICT DO NOTHING`,
    )
    .bind(
      id,
      conn.id,
      conn.label,
      input.question,
      input.context,
      input.options ? JSON.stringify(input.options) : null,
      input.recommendation,
      fp,
      now,
      LIMITS.maxActivePerConnection,
      now - LIMITS.askBudgetWindowMs,
      LIMITS.askBudget,
      input.urgent ? 1 : 0,
      input.tag,
      input.why,
      input.recommendationReason,
    )
    .run();
  if (result.meta.changes > 0) {
    const created = await getItem(db, conn.id, id);
    if (!created) throw new Error("created item vanished");
    return { kind: "created", item: created };
  }
  const existing = await db
    .prepare(`SELECT ${COLUMNS} FROM items WHERE connection_id = ?1 AND fingerprint = ?2 AND status IN ('open', 'answered')`)
    .bind(conn.id, fp)
    .first<Row>();
  if (existing) return { kind: "duplicate", item: toItem(existing) };
  const active = await db
    .prepare(`SELECT COUNT(*) AS n FROM items WHERE connection_id = ?1 AND status IN ('open', 'answered')`)
    .bind(conn.id)
    .first<{ n: number }>();
  return (active?.n ?? 0) >= LIMITS.maxActivePerConnection ? { kind: "limit" } : { kind: "budget" };
}

/** Always scoped to the connection id: another connection's id is indistinguishable from a missing one. */
export async function getItem(db: D1Database, connectionId: string, id: string): Promise<Item | null> {
  const row = await db.prepare(`SELECT ${COLUMNS} FROM items WHERE id = ?1 AND connection_id = ?2`).bind(id, connectionId).first<Row>();
  return row ? toItem(row) : null;
}

export async function listForConnection(db: D1Database, connectionId: string): Promise<{ answered: Item[]; open: Item[] }> {
  const [answered, open] = await Promise.all([
    db
      .prepare(`SELECT ${COLUMNS} FROM items WHERE connection_id = ?1 AND status = 'answered' ORDER BY answered_at ASC, id ASC LIMIT 100`)
      .bind(connectionId)
      .all<Row>(),
    db
      .prepare(`SELECT ${COLUMNS} FROM items WHERE connection_id = ?1 AND status = 'open' ORDER BY created_at ASC, id ASC LIMIT 100`)
      .bind(connectionId)
      .all<Row>(),
  ]);
  return { answered: answered.results.map(toItem), open: open.results.map(toItem) };
}

export type Transition = { ok: true; item: Item; alreadyApplied?: boolean } | { ok: false; reason: "not_found" | "wrong_state"; status?: Status };

/** open -> answered (human side). Conditional UPDATE: succeeds for exactly one writer, never overwrites. */
export async function answerItem(db: D1Database, id: string, answer: string, now = Date.now()): Promise<{ ok: true } | { ok: false; status: Status | null }> {
  const result = await db
    .prepare(`UPDATE items SET status = 'answered', answer = ?2, answered_at = ?3 WHERE id = ?1 AND status = 'open'`)
    .bind(id, answer, now)
    .run();
  if (result.meta.changes > 0) return { ok: true };
  const current = await db.prepare(`SELECT status FROM items WHERE id = ?1`).bind(id).first<{ status: Status }>();
  return { ok: false, status: current?.status ?? null };
}

/** answered -> done (agent side, own items only). Idempotent for an identical repeated call. */
export async function markDone(db: D1Database, connectionId: string, id: string, resultText: string, now = Date.now()): Promise<Transition> {
  const result = await db
    .prepare(`UPDATE items SET status = 'done', result = ?3, done_at = ?4 WHERE id = ?1 AND connection_id = ?2 AND status = 'answered'`)
    .bind(id, connectionId, resultText, now)
    .run();
  const item = await getItem(db, connectionId, id);
  if (!item) return { ok: false, reason: "not_found" };
  if (result.meta.changes > 0) return { ok: true, item };
  if (item.status === "done" && item.result === resultText) return { ok: true, item, alreadyApplied: true };
  return { ok: false, reason: "wrong_state", status: item.status };
}

/** open -> withdrawn (agent side, own items only). Idempotent for an already withdrawn item. */
export async function withdrawItem(db: D1Database, connectionId: string, id: string, now = Date.now()): Promise<Transition> {
  const result = await db
    .prepare(`UPDATE items SET status = 'withdrawn', withdrawn_at = ?3 WHERE id = ?1 AND connection_id = ?2 AND status = 'open'`)
    .bind(id, connectionId, now)
    .run();
  const item = await getItem(db, connectionId, id);
  if (!item) return { ok: false, reason: "not_found" };
  if (result.meta.changes > 0) return { ok: true, item };
  if (item.status === "withdrawn") return { ok: true, item, alreadyApplied: true };
  return { ok: false, reason: "wrong_state", status: item.status };
}

export interface AgentCount {
  connectionId: string;
  label: string;
  count: number;
}

/** Bound of the per-agent breakdown; a full list may omit agents that do have open questions. */
export const PER_AGENT_LIMIT = 200;

export interface Inbox {
  /** Open, not snoozed: urgent first, then oldest first. At most LIMITS.inboxList rows; `activeTotal` is the true count. */
  active: Item[];
  activeTotal: number;
  /** True count of active urgent questions (not limited by the list bound). */
  urgentTotal: number;
  /** Open and snoozed, bounded the same way, so many parked items can never hide the active ones. */
  snoozed: Item[];
  snoozedTotal: number;
  /** True per-agent counts of active questions (not limited by the list bound). */
  perAgent: AgentCount[];
  history: Item[];
}

/** Human side: open questions (every connection), split into active and snoozed with true counts, and recent history. */
export async function listInbox(db: D1Database): Promise<Inbox> {
  const openList = (snoozed: boolean) =>
    db
      .prepare(
        `SELECT ${COLUMNS} FROM items WHERE status = 'open' AND snoozed_at IS ${snoozed ? "NOT NULL" : "NULL"}
         ORDER BY urgent DESC, created_at ASC, id ASC LIMIT ?1`,
      )
      .bind(LIMITS.inboxList)
      .all<Row>();
  const [active, snoozed, agents, activeCount, snoozedCount, history] = await Promise.all([
    openList(false),
    openList(true),
    db
      .prepare(
        `SELECT connection_id, MAX(label) AS label, COUNT(*) AS n FROM items
         WHERE status = 'open' AND snoozed_at IS NULL GROUP BY connection_id ORDER BY n DESC, label ASC LIMIT ?1`,
      )
      .bind(PER_AGENT_LIMIT)
      .all<{ connection_id: string; label: string; n: number }>(),
    // Own COUNTs: the per-agent breakdown above is bounded and must not define the totals.
    db
      .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(urgent = 1), 0) AS u FROM items WHERE status = 'open' AND snoozed_at IS NULL`)
      .first<{ n: number; u: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM items WHERE status = 'open' AND snoozed_at IS NOT NULL`).first<{ n: number }>(),
    db
      .prepare(
        `SELECT ${COLUMNS} FROM items WHERE status != 'open'
         ORDER BY COALESCE(done_at, withdrawn_at, answered_at, created_at) DESC, id DESC LIMIT 50`,
      )
      .all<Row>(),
  ]);
  const perAgent = agents.results.map((r) => ({ connectionId: r.connection_id, label: r.label, count: r.n }));
  return {
    active: active.results.map(toItem),
    activeTotal: activeCount?.n ?? 0,
    urgentTotal: activeCount?.u ?? 0,
    snoozed: snoozed.results.map(toItem),
    snoozedTotal: snoozedCount?.n ?? 0,
    perAgent,
    history: history.results.map(toItem),
  };
}

/** Human side: items by id (callers pass at most LIMITS.maxBulkItems ids; D1 allows 100 bound parameters). */
export async function getItemsForHuman(db: D1Database, ids: string[]): Promise<Map<string, Item>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .prepare(`SELECT ${COLUMNS} FROM items WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")})`)
    .bind(...ids)
    .all<Row>();
  return new Map(rows.results.map((row) => [row.id, toItem(row)]));
}

/**
 * Human side: park an open item under "Später" (snoozed) or bring it back. Only open items change;
 * the status stays 'open', so agents are unaffected. Returns false when the item is no longer open.
 */
export async function setSnoozed(db: D1Database, id: string, snoozed: boolean, now = Date.now()): Promise<boolean> {
  const result = await db
    .prepare(`UPDATE items SET snoozed_at = ?2 WHERE id = ?1 AND status = 'open'`)
    .bind(id, snoozed ? now : null)
    .run();
  return result.meta.changes > 0;
}

// ---------------------------------------------------------------- pickups (check_answers)

/** Cheap upsert: remembers when a connection last read its answers. */
export async function recordPickup(db: D1Database, conn: ConnectionRef, now = Date.now()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO connection_pickups (connection_id, label, last_check_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (connection_id) DO UPDATE SET label = excluded.label, last_check_at = excluded.last_check_at`,
    )
    .bind(conn.id, conn.label, now)
    .run();
}

/** Deletes pickup rows of connections that have not checked for the item retention period. */
export async function purgeStalePickups(db: D1Database, now = Date.now()): Promise<number> {
  const result = await db.prepare(`DELETE FROM connection_pickups WHERE last_check_at < ?1`).bind(now - LIMITS.retentionMs).run();
  return result.meta.changes;
}

/**
 * Answers a connection has not read yet: status 'answered' and given after its last check_answers call
 * (or the connection never checked). One grouped query for all connections.
 */
export async function listUnreadAnswers(db: D1Database): Promise<Map<string, number>> {
  const rows = await db
    .prepare(
      `SELECT i.connection_id, COUNT(*) AS n FROM items i LEFT JOIN connection_pickups p ON p.connection_id = i.connection_id
       WHERE i.status = 'answered' AND (p.last_check_at IS NULL OR i.answered_at > p.last_check_at)
       GROUP BY i.connection_id LIMIT 500`,
    )
    .all<{ connection_id: string; n: number }>();
  return new Map(rows.results.map((r) => [r.connection_id, r.n]));
}

export async function listPickups(db: D1Database): Promise<Map<string, number>> {
  const rows = await db
    .prepare(`SELECT connection_id, last_check_at FROM connection_pickups LIMIT 500`)
    .all<{ connection_id: string; last_check_at: number }>();
  return new Map(rows.results.map((r) => [r.connection_id, r.last_check_at]));
}

// ---------------------------------------------------------------- connections (OAuth)

export interface Connection {
  id: string;
  label: string;
  createdAt: number;
}

export async function listConnections(db: D1Database): Promise<Connection[]> {
  const rows = await db
    .prepare(`SELECT id, label, created_at FROM connections ORDER BY label ASC LIMIT 200`)
    .all<{ id: string; label: string; created_at: number }>();
  return rows.results.map((r) => ({ id: r.id, label: r.label, createdAt: r.created_at }));
}

const WEEK_MS = 604_800_000;
export const SPARK_WEEKS = 8;

/** Questions asked per connection in each of the last 8 weeks (rolling 7-day buckets ending at `now`), oldest to newest. */
export async function weeklyQuestionCounts(db: D1Database, now = Date.now()): Promise<Map<string, number[]>> {
  const rows = await db
    .prepare(
      `SELECT connection_id, CAST((?1 - created_at) / ${WEEK_MS} AS INTEGER) AS wk, COUNT(*) AS n FROM items
       WHERE created_at > ?2 GROUP BY connection_id, wk`,
    )
    .bind(now, now - SPARK_WEEKS * WEEK_MS)
    .all<{ connection_id: string; wk: number; n: number }>();
  const out = new Map<string, number[]>();
  for (const { connection_id, wk, n } of rows.results) {
    if (wk < 0 || wk >= SPARK_WEEKS) continue;
    const series = out.get(connection_id) ?? new Array<number>(SPARK_WEEKS).fill(0);
    series[SPARK_WEEKS - 1 - wk] = (series[SPARK_WEEKS - 1 - wk] ?? 0) + n;
    out.set(connection_id, series);
  }
  return out;
}

export async function getConnection(db: D1Database, id: string): Promise<Connection | null> {
  const row = await db
    .prepare(`SELECT id, label, created_at FROM connections WHERE id = ?1`)
    .bind(id)
    .first<{ id: string; label: string; created_at: number }>();
  return row ? { id: row.id, label: row.label, createdAt: row.created_at } : null;
}

export async function labelExists(db: D1Database, label: string): Promise<boolean> {
  return (await db.prepare(`SELECT 1 AS x FROM connections WHERE label = ?1`).bind(label).first()) !== null;
}

/** Creates a connection; the UNIQUE(label) constraint decides races. */
export async function createConnection(db: D1Database, id: string, label: string, now = Date.now()): Promise<boolean> {
  const result = await db
    .prepare(`INSERT INTO connections (id, label, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING`)
    .bind(id, label, now)
    .run();
  return result.meta.changes > 0;
}

export async function deleteConnection(db: D1Database, id: string): Promise<void> {
  await db.prepare(`DELETE FROM connections WHERE id = ?1`).bind(id).run();
}

/**
 * Owner-side disconnect of an OAuth connection (grants are revoked by the caller first): open items
 * become withdrawn (same transition as the agent-side withdraw), jobs and the pickup marker go, and
 * the connection row is deleted. One atomic batch. Answered/done items stay for the history.
 */
export async function disconnectConnection(db: D1Database, id: string, now = Date.now()): Promise<{ withdrawn: number }> {
  const [withdrawn] = await db.batch([
    db.prepare(`UPDATE items SET status = 'withdrawn', withdrawn_at = ?2 WHERE connection_id = ?1 AND status = 'open'`).bind(id, now),
    db.prepare(`DELETE FROM jobs WHERE connection_id = ?1`).bind(id),
    db.prepare(`DELETE FROM connection_pickups WHERE connection_id = ?1`).bind(id),
    db.prepare(`DELETE FROM connections WHERE id = ?1`).bind(id),
  ]);
  return { withdrawn: withdrawn?.meta.changes ?? 0 };
}

// ---------------------------------------------------------------- jobs (report_status)

export interface Job {
  connectionId: string;
  label: string;
  job: string;
  title: string;
  state: JobState;
  schedule: string | null;
  note: string | null;
  nextRunAt: number | null;
  lastReportAt: number;
  createdAt: number;
}

interface JobRow {
  connection_id: string;
  label: string;
  job: string;
  title: string;
  state: JobState;
  schedule: string | null;
  note: string | null;
  next_run_at: number | null;
  last_report_at: number;
  created_at: number;
}

const JOB_COLUMNS = "connection_id, label, job, title, state, schedule, note, next_run_at, last_report_at, created_at";

function toJob(row: JobRow): Job {
  return {
    connectionId: row.connection_id,
    label: row.label,
    job: row.job,
    title: row.title,
    state: row.state,
    schedule: row.schedule,
    note: row.note,
    nextRunAt: row.next_run_at,
    lastReportAt: row.last_report_at,
    createdAt: row.created_at,
  };
}

export type ReportOutcome = { kind: "stored"; job: Job; created: boolean } | { kind: "budget" } | { kind: "limit" };

/**
 * Upserts one job of one connection (full snapshot: omitted optional fields become NULL).
 * - the report budget is a per-connection hourly counter bumped atomically before the write;
 * - the cap on distinct jobs is part of the same INSERT ... SELECT ... WHERE, so concurrent first
 *   reports cannot overshoot it; updating an existing job is always allowed.
 */
export async function reportJob(db: D1Database, conn: ConnectionRef, input: ReportInput, now = Date.now()): Promise<ReportOutcome> {
  const bucket = Math.floor(now / LIMITS.reportBudgetWindowMs);
  const counted = await db
    .prepare(
      `INSERT INTO job_report_usage (connection_id, bucket, count) VALUES (?1, ?2, 1)
       ON CONFLICT (connection_id, bucket) DO UPDATE SET count = count + 1 WHERE job_report_usage.count < ?3
       RETURNING count`,
    )
    .bind(conn.id, bucket, LIMITS.reportBudget)
    .first<{ count: number }>();
  if (!counted) return { kind: "budget" };
  const existed = (await getJob(db, conn.id, input.job)) !== null;
  const result = await db
    .prepare(
      `INSERT INTO jobs (connection_id, job, label, title, state, schedule, note, next_run_at, last_report_at, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9
       WHERE EXISTS (SELECT 1 FROM jobs WHERE connection_id = ?1 AND job = ?2)
          OR (SELECT COUNT(*) FROM jobs WHERE connection_id = ?1) < ?10
       ON CONFLICT (connection_id, job) DO UPDATE SET
         label = excluded.label, title = excluded.title, state = excluded.state, schedule = excluded.schedule,
         note = excluded.note, next_run_at = excluded.next_run_at, last_report_at = excluded.last_report_at`,
    )
    .bind(conn.id, input.job, conn.label, input.title, input.state, input.schedule, input.note, input.nextRunAt, now, LIMITS.maxJobsPerConnection)
    .run();
  if (result.meta.changes === 0) return { kind: "limit" };
  const stored = await getJob(db, conn.id, input.job);
  if (!stored) throw new Error("stored job vanished");
  return { kind: "stored", job: stored, created: !existed };
}

/** Always scoped to the connection id. */
export async function getJob(db: D1Database, connectionId: string, job: string): Promise<Job | null> {
  const row = await db.prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE connection_id = ?1 AND job = ?2`).bind(connectionId, job).first<JobRow>();
  return row ? toJob(row) : null;
}

/** Deletes one job of the calling connection only; false when it did not exist. */
export async function clearJob(db: D1Database, connectionId: string, job: string): Promise<boolean> {
  const result = await db.prepare(`DELETE FROM jobs WHERE connection_id = ?1 AND job = ?2`).bind(connectionId, job).run();
  return result.meta.changes > 0;
}

/**
 * Human side: jobs of every connection. The list is bounded, so the ones needing attention
 * (failed, or overdue: next_run_at before overdueBefore) are selected first and can never be
 * pushed out by many healthy jobs; then most recently reported first.
 */
export async function listJobs(db: D1Database, overdueBefore: number): Promise<Job[]> {
  const rows = await db
    .prepare(
      `SELECT ${JOB_COLUMNS} FROM jobs
       ORDER BY (state = 'failed' OR (next_run_at IS NOT NULL AND next_run_at < ?1)) DESC,
                last_report_at DESC, connection_id ASC, job ASC
       LIMIT 500`,
    )
    .bind(overdueBefore)
    .all<JobRow>();
  return rows.results.map(toJob);
}

/** Deletes jobs without a report for 30 days, and report-budget buckets older than a day. */
export async function purgeStaleJobs(db: D1Database, now = Date.now()): Promise<number> {
  const result = await db.prepare(`DELETE FROM jobs WHERE last_report_at < ?1`).bind(now - LIMITS.jobRetentionMs).run();
  await db
    .prepare(`DELETE FROM job_report_usage WHERE bucket < ?1`)
    .bind(Math.floor((now - 24 * 60 * 60 * 1000) / LIMITS.reportBudgetWindowMs))
    .run();
  return result.meta.changes;
}

// ---------------------------------------------------------------- retention

/**
 * Deletes done/withdrawn items older than the retention period (open and answered items are never
 * purged: they are bounded by the per-connection cap). Batched so one run stays small.
 */
export async function purgeOldItems(db: D1Database, now = Date.now(), batch = 500, maxBatches = 20): Promise<number> {
  const cutoff = now - LIMITS.retentionMs;
  let deleted = 0;
  for (let i = 0; i < maxBatches; i++) {
    const result = await db
      .prepare(
        `DELETE FROM items WHERE id IN (
           SELECT id FROM items
           WHERE (status = 'done' AND done_at < ?1) OR (status = 'withdrawn' AND withdrawn_at < ?1)
           LIMIT ?2)`,
      )
      .bind(cutoff, batch)
      .run();
    deleted += result.meta.changes;
    if (result.meta.changes < batch) break;
  }
  return deleted;
}
