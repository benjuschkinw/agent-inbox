const encoder = new TextEncoder();

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (const b of view) out += b.toString(16).padStart(2, "0");
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

/**
 * Constant-time string comparison. Always walks the longer input so that neither the position of
 * the first difference nor (for equal-length hashes, our use) the length leaks through timing.
 */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

export function base64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64urlDecode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("invalid base64url");
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32): string {
  return base64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** Connection labels: stable, URL/log-safe slugs. */
export const LABEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,39}$/;

export function isValidLabel(value: unknown): value is string {
  return typeof value === "string" && LABEL_PATTERN.test(value);
}

/**
 * Internal connection identity. OAuth connections get a random id on first consent; static-token
 * connections are "static-<label>". The two namespaces cannot collide, so an OAuth grant can never
 * address a static-token connection's data. No ':' (the OAuth library reserves it in user ids).
 */
const OAUTH_CONNECTION_ID = /^oauth-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATIC_CONNECTION_ID = /^static-[a-z0-9][a-z0-9._-]{0,39}$/;

export function newOAuthConnectionId(): string {
  return `oauth-${crypto.randomUUID()}`;
}

export function staticConnectionId(label: string): string {
  return `static-${label}`;
}

export function isOAuthConnectionId(value: unknown): value is string {
  return typeof value === "string" && OAUTH_CONNECTION_ID.test(value);
}

export function isConnectionId(value: unknown): value is string {
  return typeof value === "string" && (OAUTH_CONNECTION_ID.test(value) || STATIC_CONNECTION_ID.test(value));
}

/** Suggests a label from a client name for the consent form. */
export function slugifyLabel(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 40)
    .replace(/[-._]+$/, "");
  return isValidLabel(slug) ? slug : "agent";
}

/**
 * Reads a request body with a hard byte cap, enforced on the declared Content-Length and again
 * while streaming (chunked bodies have no length). Invalid UTF-8 is rejected.
 */
export async function readBoundedText(
  request: Request | Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413 }> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) return { ok: false, status: 413 };
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false, status: 413 };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(merged) };
  } catch {
    return { ok: false, status: 400 };
  }
}

/** Like readBoundedText but returns raw bytes (audio). Same two-layer cap: declared length, then while streaming. */
export async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: 400 | 413 }> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) return { ok: false, status: 413 };
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false, status: 413 };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}
