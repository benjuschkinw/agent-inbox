import { parseVapid, type VapidConfig } from "./config";
import type { Env } from "./env";
import { messagesOf, type Messages } from "./i18n";
import { claimReminderDay, dueReminder } from "./store";
import { berlinDayKey, dayLabel } from "./time";
import { base64urlDecode, base64urlEncode } from "./util";

/**
 * Web Push with WebCrypto only: RFC 8291 (aes128gcm message encryption, single record) and
 * RFC 8292 (VAPID, ES256 JWT). Push must never make `ask` fail or slow down: the caller runs
 * everything inside ctx.waitUntil and every error is caught and logged without secrets
 * (subscription endpoints are capability URLs and are never logged).
 */

export const MAX_SUBSCRIPTIONS = 10;
export const PUSH_TIMEOUT_MS = 5000;
const TTL_SECONDS = 86400;
const VAPID_EXP_SECONDS = 11 * 3600; // RFC 8292: at most 24 h; keep well below 12 h

const enc = new TextEncoder();

// ---------------------------------------------------------------- endpoint allowlist (SSRF)

const EXACT_HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"]);
const HOST_SUFFIXES = [".notify.windows.com", ".push.apple.com"];

/**
 * The Worker later fetches this URL, so only https URLs on known push services are accepted
 * (no IP literals, ports, credentials or look-alike hosts such as fcm.googleapis.com.evil.com).
 */
export function isAllowedPushEndpoint(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1000) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port !== "" || url.hash) return false;
  const host = url.hostname.toLowerCase();
  if (EXACT_HOSTS.has(host)) return true;
  return HOST_SUFFIXES.some((suffix) => host.length > suffix.length && host.endsWith(suffix));
}

export function decodeP256dh(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || value.length > 120) return null;
  try {
    const bytes = base64urlDecode(value);
    return bytes.length === 65 && bytes[0] === 4 ? bytes : null;
  } catch {
    return null;
  }
}

export function decodeAuthSecret(value: unknown): Uint8Array | null {
  if (typeof value !== "string" || value.length > 40) return null;
  try {
    const bytes = base64urlDecode(value);
    return bytes.length === 16 ? bytes : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- RFC 8291 encryption

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

function publicJwk(point: Uint8Array): JsonWebKey {
  return { kty: "EC", crv: "P-256", x: base64urlEncode(point.slice(1, 33)), y: base64urlEncode(point.slice(33, 65)), ext: true };
}

export interface EncryptOptions {
  /** Test hook: fixed ephemeral key pair (RFC 8291 Appendix A). Production generates a fresh one per message. */
  senderKey?: { publicKey: Uint8Array; privateD: Uint8Array };
  /** Test hook: fixed salt. */
  salt?: Uint8Array;
}

/** Returns the complete aes128gcm request body (header + single encrypted record). */
export async function encryptPayload(
  plaintext: Uint8Array,
  uaPublic: Uint8Array,
  authSecret: Uint8Array,
  options: EncryptOptions = {},
): Promise<Uint8Array> {
  let senderPrivate: CryptoKey;
  let asPublic: Uint8Array;
  if (options.senderKey) {
    asPublic = options.senderKey.publicKey;
    senderPrivate = await crypto.subtle.importKey(
      "jwk",
      { ...publicJwk(asPublic), d: base64urlEncode(options.senderKey.privateD) },
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
  } else {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    senderPrivate = pair.privateKey;
    asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  }
  const uaKey = await crypto.subtle.importKey("jwk", publicJwk(uaPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm, senderPrivate, 256));

  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const keyInfo = concat(enc.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  // Single record: plaintext + 0x02 (last-record padding delimiter). Max plaintext 4096 - 17 bytes.
  if (plaintext.length > 4096 - 17) throw new Error("push payload too large");
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, concat(plaintext, new Uint8Array([2]))),
  );
  const header = concat(salt, new Uint8Array([0, 0, 0x10, 0]), new Uint8Array([asPublic.length]), asPublic);
  return concat(header, ciphertext);
}

// ---------------------------------------------------------------- RFC 8292 VAPID

export async function vapidAuthorization(endpoint: string, vapid: VapidConfig, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const pub = base64urlDecode(vapid.publicKey);
  const key = await crypto.subtle.importKey(
    "jwk",
    { ...publicJwk(pub), d: vapid.privateKey },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const b64json = (value: unknown) => base64urlEncode(enc.encode(JSON.stringify(value)));
  const signingInput = `${b64json({ typ: "JWT", alg: "ES256" })}.${b64json({
    aud: new URL(endpoint).origin,
    exp: nowSeconds + VAPID_EXP_SECONDS,
    sub: vapid.subject,
  })}`;
  // WebCrypto ECDSA returns the raw r||s form that JWS ES256 requires.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(signingInput)));
  return `vapid t=${signingInput}.${base64urlEncode(signature)}, k=${vapid.publicKey}`;
}

// ---------------------------------------------------------------- subscriptions (D1)

export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type SubscribeResult = { ok: true } | { ok: false; reason: "limit" };

/** Upserts one subscription. A new endpoint is refused when the cap is reached (atomic, one statement). */
export async function saveSubscription(db: D1Database, sub: Subscription, now = Date.now()): Promise<SubscribeResult> {
  const updated = await db
    .prepare("UPDATE push_subscriptions SET p256dh = ?2, auth = ?3 WHERE endpoint = ?1")
    .bind(sub.endpoint, sub.p256dh, sub.auth)
    .run();
  if (updated.meta.changes > 0) return { ok: true };
  const inserted = await db
    .prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at)
       SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM push_subscriptions) < ?5
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
    )
    .bind(sub.endpoint, sub.p256dh, sub.auth, now, MAX_SUBSCRIPTIONS)
    .run();
  return inserted.meta.changes > 0 ? { ok: true } : { ok: false, reason: "limit" };
}

export async function deleteSubscription(db: D1Database, endpoint: string): Promise<void> {
  await db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?1").bind(endpoint).run();
}

async function listSubscriptions(db: D1Database): Promise<Subscription[]> {
  const rows = await db
    .prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions ORDER BY id ASC LIMIT ?1")
    .bind(MAX_SUBSCRIPTIONS)
    .all<Subscription>();
  return rows.results;
}

// ---------------------------------------------------------------- sending

async function sendOne(env: Env, vapid: VapidConfig, sub: Subscription, payload: Uint8Array): Promise<void> {
  const uaPublic = decodeP256dh(sub.p256dh);
  const auth = decodeAuthSecret(sub.auth);
  if (!isAllowedPushEndpoint(sub.endpoint) || !uaPublic || !auth) {
    // Corrupt or no-longer-allowed row: never fetch it.
    await deleteSubscription(env.DB, sub.endpoint);
    return;
  }
  const body = await encryptPayload(payload, uaPublic, auth);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
  const host = new URL(sub.endpoint).hostname;
  try {
    const response = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(TTL_SECONDS),
        Urgency: "high",
        Authorization: await vapidAuthorization(sub.endpoint, vapid),
      },
      body,
      redirect: "manual", // a push service must not bounce us to another URL
      signal: controller.signal,
    });
    await response.body?.cancel();
    if (response.status === 404 || response.status === 410) {
      await deleteSubscription(env.DB, sub.endpoint);
      console.log(`push: subscription gone (${response.status}) at ${host}, removed`);
    } else if (!response.ok) {
      console.warn(`push: ${host} answered ${response.status}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Sends one message to every subscription. Never throws; a single failing device does not affect the others. */
async function sendToAll(env: Env, message: { title: string; body: string; url: string }): Promise<void> {
  try {
    const vapid = parseVapid(env);
    if (!vapid) return;
    const subs = await listSubscriptions(env.DB);
    if (subs.length === 0) return;
    const payload = enc.encode(JSON.stringify(message));
    const results = await Promise.allSettled(subs.map((sub) => sendOne(env, vapid, sub, payload)));
    for (const result of results) {
      if (result.status === "rejected") {
        console.warn("push: send failed", result.reason instanceof Error ? result.reason.name : "error");
      }
    }
  } catch (error) {
    console.warn("push: notify failed", error instanceof Error ? error.name : "error");
  }
}

/**
 * Notifies every subscription about a new item. Title/body deliberately carry no question text
 * (lock-screen privacy; an urgent question only changes the title). Never throws.
 */
export async function notifyNewItem(env: Env, label: string, itemId: string, urgent = false): Promise<void> {
  const m = messagesOf(env);
  await sendToAll(env, { title: `${urgent ? m.pushUrgentPrefix : ""}${m.pushAsks(label)}`, body: m.pushBody, url: `/inbox#item-${itemId}` });
}

/** The daily reminder in words: how many questions wait and since when the oldest one does. No question text. */
export function reminderText(m: Messages, count: number, oldestAt: number, now: number): { title: string; body: string } {
  const since = dayLabel(m, oldestAt, now);
  return count === 1
    ? { title: m.reminderOneTitle, body: m.reminderOneBody(since) }
    : { title: m.reminderManyTitle(count), body: m.reminderManyBody(since) };
}

/**
 * One push per day (08:00 Europe/Berlin, see index.ts) when questions have been waiting: only open,
 * not snoozed, not expired ones count, and only if the oldest has waited longer than
 * store.REMINDER_AFTER_MS. Nothing waiting means no push, and nothing is claimed then either.
 * The Berlin day is claimed atomically before sending, so a Cron Trigger delivered twice (they are
 * at-least-once) still sends only one reminder. Never throws.
 */
export async function sendDailyReminder(env: Env, now = Date.now()): Promise<boolean> {
  let due: { count: number; oldestAt: number } | null = null;
  try {
    due = await dueReminder(env.DB, now);
    if (due && !(await claimReminderDay(env.DB, berlinDayKey(now), now))) {
      console.log("reminder: already sent today");
      return false;
    }
  } catch (error) {
    console.warn("reminder: query failed", error instanceof Error ? error.name : "error");
    return false;
  }
  if (!due) return false;
  const { title, body } = reminderText(messagesOf(env), due.count, due.oldestAt, now);
  await sendToAll(env, { title, body, url: "/inbox" });
  console.log(`reminder: ${due.count} open questions`);
  return true;
}
