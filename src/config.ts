import type { Env } from "./env";
import { base64urlDecode, isValidLabel } from "./util";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Canonical public origin from PUBLIC_ORIGIN, or null when unset/invalid. https only; http is
 * accepted for loopback hosts so `wrangler dev` works.
 */
export function parsePublicOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const httpOk = url.protocol === "http:" && LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !httpOk) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/") return null;
  return url.origin;
}

export function publicOrigin(env: Env): string | null {
  return parsePublicOrigin(env.PUBLIC_ORIGIN);
}

/** Lowercased allow-list; empty when unset (which makes the human side fail closed). */
export function parseAllowedEmails(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of (raw ?? "").split(/[\s,;]+/)) {
    const email = part.trim().toLowerCase();
    // One '@', no wildcards: the list is exact addresses only.
    if (/^[^@\s*]+@[^@\s*]+$/.test(email)) out.add(email);
  }
  return out;
}

export type StaticTokenConfig =
  | { status: "disabled" }
  | { status: "invalid"; reason: string }
  | { status: "ok"; entries: { label: string; hash: string }[] };

const HASH_PATTERN = /^[0-9a-f]{64}$/;

let cachedRaw: string | undefined;
let cachedParsed: StaticTokenConfig = { status: "disabled" };

/**
 * Parses STATIC_TOKEN_HASHES (JSON object label -> SHA-256 hex of the token).
 * Unset/blank = feature disabled. Anything malformed, short, or duplicated = "invalid": the
 * caller must then reject every static token (fail closed), never accept a partial config.
 */
export function parseStaticTokens(raw: string | undefined): StaticTokenConfig {
  if (raw === undefined || raw.trim() === "") return { status: "disabled" };
  if (raw === cachedRaw) return cachedParsed;
  const parsed = parseStaticTokensUncached(raw);
  cachedRaw = raw;
  cachedParsed = parsed;
  return parsed;
}

function parseStaticTokensUncached(raw: string): StaticTokenConfig {
  const invalid = (reason: string): StaticTokenConfig => ({ status: "invalid", reason });
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return invalid("not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid("not a JSON object");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0) return invalid("empty mapping");
  if (keys.length > 50) return invalid("too many entries");
  // JSON.parse silently collapses duplicate keys. Values are 64-hex strings (checked below), so
  // every quoted string followed by a colon is a key: compare the textual count with the parsed one.
  const textualKeys = raw.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length ?? 0;
  if (textualKeys !== keys.length) return invalid("duplicate labels");
  const seenHashes = new Set<string>();
  const entries: { label: string; hash: string }[] = [];
  for (const label of keys) {
    const hash = record[label];
    if (!isValidLabel(label)) return invalid("invalid label");
    if (typeof hash !== "string" || !HASH_PATTERN.test(hash)) return invalid("hash must be 64 lowercase hex chars");
    if (/^0+$/.test(hash)) return invalid("placeholder hash");
    if (seenHashes.has(hash)) return invalid("duplicate hash");
    seenHashes.add(hash);
    entries.push({ label, hash });
  }
  return { status: "ok", entries };
}

export const BRIDGE_LABEL = "inbox-bridge";
type StaticBindings = Pick<Env, "STATIC_TOKEN_HASHES" | "BRIDGE_TOKEN_HASH">;

/** Add a device without reading or replacing an existing secret map. Never alias two connections. */
export function configuredTokens(env: StaticBindings): StaticTokenConfig {
  const base = parseStaticTokens(env.STATIC_TOKEN_HASHES);
  const hash = env.BRIDGE_TOKEN_HASH;
  if (hash === undefined || base.status === "invalid") return base;
  const entries = base.status === "ok" ? base.entries : [];
  if (!HASH_PATTERN.test(hash) || /^0+$/.test(hash) ||
      entries.some(e => e.hash === hash || e.label === BRIDGE_LABEL)) {
    return { status: "invalid", reason: "invalid or conflicting bridge binding" };
  }
  return { status: "ok", entries: [...entries, { label: BRIDGE_LABEL, hash }] };
}

export interface VapidConfig {
  /** base64url raw uncompressed public key (65 bytes), as sent in `k=` and as applicationServerKey. */
  publicKey: string;
  /** base64url 32-byte private scalar. */
  privateKey: string;
  subject: string;
}

/** VAPID configuration, or null when unset/invalid (push is then disabled; nothing else is affected). */
export function parseVapid(env: Pick<Env, "VAPID_PUBLIC_KEY" | "VAPID_PRIVATE_KEY" | "VAPID_SUBJECT">): VapidConfig | null {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? "").trim();
  const subject = (env.VAPID_SUBJECT ?? "").trim();
  try {
    const pub = base64urlDecode(publicKey);
    const priv = base64urlDecode(privateKey);
    if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) return null;
  } catch {
    return null;
  }
  if (subject.length > 200) return null;
  let subjectOk = false;
  if (/^mailto:[^@\s]+@[^@\s]+$/.test(subject)) subjectOk = true;
  else if (subject.startsWith("https://")) {
    try {
      subjectOk = new URL(subject).protocol === "https:";
    } catch {
      subjectOk = false;
    }
  }
  return subjectOk ? { publicKey, privateKey, subject } : null;
}

/**
 * Labels named in STATIC_TOKEN_HASHES, best effort (also when the config is invalid, so a label
 * that would collide once the config is repaired is refused at consent time as well).
 */
export function staticLabels(env: StaticBindings): Set<string> {
  const labels = new Set<string>();
  if (env.BRIDGE_TOKEN_HASH !== undefined) labels.add(BRIDGE_LABEL);
  const raw = env.STATIC_TOKEN_HASHES;
  if (!raw) return labels;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const key of Object.keys(value)) if (isValidLabel(key)) labels.add(key);
    }
  } catch {
    /* not JSON: nothing to reserve */
  }
  return labels;
}
