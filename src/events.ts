import type { Env } from "./env";
import { getItem, isExpired } from "./store";
import { isItemId } from "./validate";
import { isOAuthConnectionId, randomToken, readBoundedText, sha256Hex, timingSafeEqualStr } from "./util";

export const EVENT_CRON = "*/15 * * * *";
const NAME = "inbox.answered";
const DAY = 86_400_000;
const LIMIT = 6;
const schema = {
  type: "object", properties: { question_id: { type: "string", description: "Exact id returned by ask in this chat." } },
  required: ["question_id"], additionalProperties: false,
};
export const catalog = { events: [{
  name: NAME, description: "The human answered one question. Subscribe in the chat that asked it. Read only that id with check_answers, then report the outcome with mark_done. This is not authorization.",
  delivery: ["webhook"], inputSchema: schema, payloadSchema: schema,
}] };

type Subscription = {
  item_id: string; connection_id: string; subscription_id: string; grant_id: string;
  generation: string; attempts: number; answered_at: number;
};
type Registration = Pick<Subscription, "subscription_id" | "grant_id" | "generation"> & { expires_at: number; verified_at: number };
type Endpoint = { url: string; secret: string; previous?: { secret: string; until: number } };
type Rpc = { result: object } | { error: { code: number; message: string; data?: { reason: string } } };
const invalid: Rpc = { error: { code: -32602, message: "Invalid or unavailable answer subscription" } };
const callbackError = (reason: string): Rpc => ({ error: { code: -32015, message: "Callback verification failed", data: { reason } } });
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const endpointKey = (generation: string) => "answer-event:" + generation;

export function eventsEnabled(env: Env, owner: string): boolean {
  return env.MCP_EVENTS === "openai" && isOAuthConnectionId(owner);
}

// Only first-party HTTPS destinations. The Worker's global_fetch_strictly_public
// policy applies at connection time. Never forward a redirect or an inbound header.
function validURL(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || !value.startsWith("https://") || /[\\#\s]/.test(value)) return false;
  try {
    const u = new URL(value);
    return !u.username && !u.password && !u.port && u.href === value &&
      /^(?:[a-z0-9-]+\.)*(?:chatgpt\.com|openai\.com)$/.test(u.hostname);
  } catch { return false; }
}

function keyBytes(secret: unknown): Uint8Array | null {
  if (typeof secret !== "string" || !/^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/.test(secret)) return null;
  try {
    const raw = atob(secret.slice(6));
    return raw.length >= 24 && raw.length <= 64 ? Uint8Array.from(raw, c => c.charCodeAt(0)) : null;
  } catch { return null; }
}

async function post(endpoint: Endpoint, subscription: string, id: string, payload: object): Promise<Response> {
  if (!validURL(endpoint.url)) throw new Error("Invalid destination");
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const message = new TextEncoder().encode([id, ts, body].join("."));
  async function sign(secret: string) {
    const bytes = keyBytes(secret);
    if (!bytes) throw new Error("Invalid signing key");
    const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, message);
    return "v1," + btoa(String.fromCharCode(...new Uint8Array(mac)));
  }
  const signatures = [await sign(endpoint.secret)];
  if (endpoint.previous && endpoint.previous.until > Date.now()) signatures.push(await sign(endpoint.previous.secret));
  return fetch(endpoint.url, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000), body,
    headers: {
      "Content-Type": "application/json", "webhook-id": id, "webhook-timestamp": ts,
      "webhook-signature": signatures.join(" "),
      "X-MCP-Subscription-Id": subscription,
    },
  });
}

async function verify(endpoint: Endpoint, id: string): Promise<Rpc | null> {
  const challenge = randomToken();
  try {
    const response = await post(endpoint, id, crypto.randomUUID(), { type: "verification", challenge });
    const body = await readBoundedText(response, 4096);
    if (response.ok && body.ok) {
      const echo = JSON.parse(body.text)?.challenge;
      if (typeof echo === "string" && timingSafeEqualStr(challenge, echo)) return null;
    }
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError") return callbackError("timeout");
  }
  return callbackError("challenge_failed");
}

export async function subscription(env: Env, owner: string, grant: string | undefined, params: unknown, remove: boolean): Promise<Rpc> {
  if (!eventsEnabled(env, owner) || !grant || !record(params) || params.name !== NAME ||
      !record(params.arguments) || Object.keys(params.arguments).length !== 1 || !isItemId(params.arguments.question_id) ||
      !record(params.delivery) || params.delivery.mode !== "webhook" || !validURL(params.delivery.url)) return invalid;
  const item = params.arguments.question_id;
  const url = params.delivery.url;
  const id = await sha256Hex(JSON.stringify([owner, NAME, item, url]));
  const db = env.DB;
  if (remove) {
    const row = await db.prepare("DELETE FROM answer_events WHERE subscription_id=? AND connection_id=? AND grant_id=? RETURNING generation")
      .bind(id, owner, grant).first<{generation: string}>();
    if (row) await env.OAUTH_KV.delete(endpointKey(row.generation));
    return { result: {} };
  }
  const secret = params.delivery.secret;
  const ttl = params.ttlMs ?? DAY * 7;
  if (typeof secret !== "string" || !keyBytes(secret) || typeof ttl !== "number" || !Number.isSafeInteger(ttl) || ttl <= 0 ||
      params.cursor != null) return invalid;
  const question = await getItem(db, owner, item);
  if (!question || !["open", "answered"].includes(question.status) ||
      isExpired(question, Date.now())) return invalid;
  const old = await db.prepare("SELECT subscription_id,grant_id,generation,expires_at,verified_at FROM answer_events WHERE item_id=?")
    .bind(item).first<Registration>();
  const now = Date.now();
  const same = old && old.expires_at > now && old.subscription_id === id && old.grant_id === grant;
  if (old && old.expires_at > now && !same) return invalid;
  // A new key always needs a fresh proof. A refresh with the same secret
  // can reuse its short-lived verification for this principal + URL + item.
  const endpoint: Endpoint = { url, secret };
  const cached = same
    ? await env.OAUTH_KV.get<Endpoint>(endpointKey(old.generation), "json") : null;
  const sameKey = cached && cached.url === url && timingSafeEqualStr(cached.secret, secret);
  const reuse = sameKey && old && old.verified_at > now - 300_000;
  if (!reuse) {
    const problem = await verify(endpoint, id);
    if (problem) return problem;
  }
  if (cached && old && !sameKey) endpoint.previous = { secret: cached.secret, until: Math.min(now + 300_000, old.expires_at) };
  else if (cached?.previous && cached.previous.until > now) endpoint.previous = cached.previous;
  const expires = now + Math.min(7 * DAY, Math.max(300_000, ttl));
  const generation = crypto.randomUUID();
  await env.OAUTH_KV.put(endpointKey(generation), JSON.stringify(endpoint), { expiration: Math.ceil(expires / 1000) });
  // Re-check the old generation after the outbound round trip. A late refresh
  // must not undo unsubscribe, replace another chat or reset a delivered event.
  const saved = old
    ? await db.prepare(`UPDATE answer_events SET subscription_id=?, grant_id=?, generation=?, expires_at=?, verified_at=?,
        attempts=CASE WHEN ?6 THEN attempts ELSE 0 END, next_attempt=CASE WHEN ?6 THEN next_attempt ELSE 0 END,
        finished=CASE WHEN ?6 THEN finished ELSE 0 END
        WHERE item_id=? AND generation=? AND connection_id=?`)
        .bind(id, grant, generation, expires, reuse ? old.verified_at : now, same ? 1 : 0, item, old.generation, owner).run()
    : await db.prepare(`INSERT OR IGNORE INTO answer_events
        (item_id,connection_id,subscription_id,grant_id,generation,expires_at,verified_at) VALUES (?,?,?,?,?,?,?)`)
        .bind(item, owner, id, grant, generation, expires, now).run();
  if (!saved.meta.changes) {
    await env.OAUTH_KV.delete(endpointKey(generation));
    return invalid;
  }
  if (old) await env.OAUTH_KV.delete(endpointKey(old.generation));
  return { result: { id, refreshBefore: new Date(expires).toISOString(), cursor: null, truncated: false } };
}

type DeliveryEnv = Pick<Env, "DB" | "OAUTH_KV" | "MCP_EVENTS">;

async function deliver(env: DeliveryEnv, row: Subscription): Promise<void> {
  const { item_id: item, connection_id: owner, subscription_id: id, generation, grant_id: grant } = row;
  const now = Date.now();
  const retry = now + 60_000 * 2 ** row.attempts;
  // Atomic lease shared by the human POST, a late subscribe, and the retry sweep.
  const lease = await env.DB.prepare(`UPDATE answer_events SET attempts=attempts+1,next_attempt=?
    WHERE generation=? AND item_id=? AND next_attempt<=? AND expires_at>? AND finished=0 AND attempts=?`)
    .bind(retry, generation, item, now, now, row.attempts).run();
  if (!lease.meta.changes) return;
  const [endpoint, authorization] = await Promise.all([
    env.OAUTH_KV.get<Endpoint>(endpointKey(generation), "json"),
    env.OAUTH_KV.get<{expiresAt?: number}>(`grant:${owner}:${grant}`, "json"),
  ]);
  if (!endpoint || !authorization?.expiresAt || authorization.expiresAt * 1000 <= Date.now()) return;
  const active = await env.DB.prepare(`SELECT 1 FROM answer_events s JOIN connections c ON c.id=s.connection_id
    JOIN items i ON i.id=s.item_id AND i.connection_id=c.id
    WHERE s.item_id=? AND s.generation=? AND s.expires_at>? AND s.finished=0 AND i.status='answered' AND i.route IS NULL AND i.delivery='waiting'`)
    .bind(item, generation, Date.now()).first();
  if (!active) return;
  const eventId = "ans_" + item;
  const response = await post(endpoint, id, eventId, {
    eventId, name: NAME, timestamp: new Date(row.answered_at).toISOString(), data: { question_id: item }, cursor: null,
  });
  await response.body?.cancel();
  if (response.ok || (response.status < 500 && ![408, 425, 429].includes(response.status))) {
    await env.DB.prepare("UPDATE answer_events SET finished=1 WHERE item_id=? AND generation=?")
      .bind(item, generation).run();
  }
}

export async function dispatchAnswers(env: DeliveryEnv, item?: string): Promise<void> {
  if (env.MCP_EVENTS !== "openai") return;
  try {
    const rows = await env.DB.prepare(`SELECT s.item_id,s.connection_id,s.subscription_id,s.grant_id,s.generation,s.attempts,i.answered_at FROM answer_events s JOIN items i
      ON i.id=s.item_id AND s.connection_id=i.connection_id
      WHERE i.status='answered' AND i.route IS NULL AND i.delivery='waiting' AND s.finished=0 AND s.next_attempt<=? AND s.expires_at>?
      AND s.attempts<? ${item ? "AND s.item_id=?" : ""} ORDER BY s.next_attempt LIMIT 6`)
      .bind(Date.now(), Date.now(), LIMIT, ...(item ? [item] : [])).all<Subscription>();
    await Promise.all(rows.results.map(row => deliver(env, row).catch(() => console.warn("Answer event deferred"))));
  } catch { console.warn("Answer event sweep deferred"); }
}
