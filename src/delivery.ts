import { expiredSql, type Delivery } from "./store";

export function validRoute(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

// One bounded metadata check for all local sessions. Never fetch answer text in the watcher.
export async function pending(db: D1Database, connection: string, now = Date.now()) {
  const rows = await db.prepare(
    `SELECT id, route, CASE WHEN status = 'answered' OR delivery != 'waiting' THEN delivery
     WHEN deadline_at <= ?2 THEN 'expired' ELSE 'open' END AS state,
       CASE WHEN delivery = 'waking' AND delivery_at <= ?3 THEN 1 ELSE 0 END AS stale
     FROM items WHERE connection_id = ?1 AND route IS NOT NULL AND status IN ('open','answered')
     AND delivery IN ('waiting','waking')`
  ).bind(connection, now, now - 5 * 60_000).all();
  return rows.results;
}

// Only the first reservation can wake a session. A late read can still confirm a failed wake.
export async function advanceDelivery(
  db: D1Database, connection: string, route: string, ids: string[], state: Exclude<Delivery, "waiting">,
) {
  const guard = state === "waking" ? "delivery = 'waiting'" : state === "failed" ? "delivery = 'waking'" : "delivery != 'received'";
  const result = await db.prepare(
    `UPDATE items SET delivery = ?1, delivery_at = ?4 WHERE connection_id = ?2 AND route = ?3
     AND id IN (${ids.map((_, i) => "?" + (i + 5)).join(",")})
     AND (status = 'answered' OR (${expiredSql("?4")})) AND ${guard} RETURNING id`
  ).bind(state, connection, route, Date.now(), ...ids).all<{ id: string }>();
  return result.results.map(row => row.id);
}
