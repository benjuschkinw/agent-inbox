import type { Env } from "./env";
import { parseAllowedEmails } from "./config";
import { base64urlDecode } from "./util";

/**
 * Cloudflare Access identity for the human routes. The Worker verifies the
 * `Cf-Access-Jwt-Assertion` JWT itself (signature against the team's JWKS, issuer, audience,
 * expiry, not-before) and requires the e-mail to be on the allow-list. Nothing here trusts a
 * plain header, and a missing or malformed configuration denies everyone.
 */
export type AccessResult = { ok: true; email: string } | { ok: false; status: 401 | 403 | 503; reason: string };

const TEAM_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
const MAX_JWT_LENGTH = 8192;
const CLOCK_SKEW_SECONDS = 30;
// Refresh after 10 minutes; never use keys older than MAX_AGE (fail closed). Access rotates keys
// about every 6 weeks and keeps the previous key valid for 7 days, so a 6 hour ceiling is safe.
const JWKS_TTL_MS = 10 * 60 * 1000;
const JWKS_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const JWKS_UNKNOWN_KID_REFETCH_MS = 60 * 1000;
const JWKS_BACKOFF_BASE_MS = 5 * 1000;
const JWKS_BACKOFF_MAX_MS = 5 * 60 * 1000;
const MAX_JWKS_BYTES = 64 * 1024;
// Bounds the whole refresh (connect, headers and body), so a stalled endpoint can never hold the
// shared single-flight promise open: it fails, backs off, and the max-age ceiling still applies.
const JWKS_FETCH_TIMEOUT_MS = 5 * 1000;

type RsaJwk = { kty: "RSA"; kid: string; n: string; e: string; alg?: string; use?: string };

interface JwksEntry {
  keys: Map<string, CryptoKey> | null;
  fetchedAt: number;
  failures: number;
  nextAttemptAt: number;
  inflight: Promise<void> | null;
}
const jwksCache = new Map<string, JwksEntry>();

async function fetchJwksWithTimeout(teamDomain: string): Promise<Map<string, CryptoKey>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("JWKS fetch timed out"));
    }, JWKS_FETCH_TIMEOUT_MS);
  });
  try {
    return await Promise.race([fetchJwks(teamDomain, controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJwks(teamDomain: string, signal: AbortSignal): Promise<Map<string, CryptoKey>> {
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, { headers: { Accept: "application/json" }, signal });
  if (!response.ok) throw new Error(`JWKS fetch failed: ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_JWKS_BYTES) throw new Error("JWKS too large");
  const body = JSON.parse(text) as { keys?: unknown };
  if (!Array.isArray(body.keys)) throw new Error("JWKS malformed");
  const keys = new Map<string, CryptoKey>();
  for (const candidate of body.keys as Partial<RsaJwk>[]) {
    if (candidate?.kty !== "RSA" || typeof candidate.kid !== "string" || !candidate.n || !candidate.e) continue;
    if (candidate.use !== undefined && candidate.use !== "sig") continue;
    try {
      const key = await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: candidate.n, e: candidate.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      keys.set(candidate.kid, key);
    } catch {
      // Skip keys we cannot import.
    }
  }
  if (keys.size === 0) throw new Error("JWKS has no usable keys");
  return keys;
}

/** One refresh at a time per team domain (single-flight); failures back off exponentially. */
async function refreshJwks(teamDomain: string, entry: JwksEntry): Promise<void> {
  if (entry.inflight) return entry.inflight;
  if (Date.now() < entry.nextAttemptAt) return;
  entry.inflight = (async () => {
    try {
      entry.keys = await fetchJwksWithTimeout(teamDomain);
      entry.fetchedAt = Date.now();
      entry.failures = 0;
      entry.nextAttemptAt = 0;
    } catch (error) {
      entry.failures += 1;
      entry.nextAttemptAt = Date.now() + Math.min(JWKS_BACKOFF_BASE_MS * 2 ** (entry.failures - 1), JWKS_BACKOFF_MAX_MS);
      console.error("access: JWKS refresh failed", error instanceof Error ? error.message : "error");
    } finally {
      entry.inflight = null;
    }
  })();
  return entry.inflight;
}

async function getKey(teamDomain: string, kid: string): Promise<CryptoKey | null> {
  let entry = jwksCache.get(teamDomain);
  if (!entry) {
    entry = { keys: null, fetchedAt: 0, failures: 0, nextAttemptAt: 0, inflight: null };
    jwksCache.set(teamDomain, entry);
  }
  const age = () => Date.now() - entry.fetchedAt;
  const hasFreshKeys = entry.keys !== null && age() <= JWKS_TTL_MS;
  // Unknown kid may mean key rotation: allow one bounded refetch per cooldown.
  const unknownKid = entry.keys !== null && !entry.keys.has(kid) && age() > JWKS_UNKNOWN_KID_REFETCH_MS;
  if (!hasFreshKeys || unknownKid) await refreshJwks(teamDomain, entry);
  // Hard ceiling: keys that could not be refreshed for too long are not trusted any more.
  if (entry.keys === null || age() > JWKS_MAX_AGE_MS) return null;
  return entry.keys.get(kid) ?? null;
}

function parseJson(part: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(new TextDecoder().decode(base64urlDecode(part)));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function verifyAccess(request: Request, env: Env): Promise<AccessResult> {
  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").trim().toLowerCase();
  const audience = (env.ACCESS_AUD ?? "").trim();
  const allowed = parseAllowedEmails(env.ACCESS_ALLOWED_EMAILS);
  if (!TEAM_DOMAIN.test(teamDomain) || audience === "" || allowed.size === 0) {
    return { ok: false, status: 503, reason: "access not configured" };
  }

  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!jwt || jwt.length > MAX_JWT_LENGTH) return { ok: false, status: 401, reason: "missing token" };
  const parts = jwt.split(".");
  if (parts.length !== 3 || parts.some((p) => p === "")) return { ok: false, status: 401, reason: "malformed token" };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  const header = parseJson(headerPart);
  const payload = parseJson(payloadPart);
  if (!header || !payload) return { ok: false, status: 401, reason: "malformed token" };
  // Pin the algorithm: never trust the token to choose (blocks alg=none / HS256 confusion).
  if (header.alg !== "RS256" || typeof header.kid !== "string") return { ok: false, status: 401, reason: "bad header" };

  const key = await getKey(teamDomain, header.kid);
  if (!key) return { ok: false, status: 401, reason: "unknown key" };

  let signature: Uint8Array;
  try {
    signature = base64urlDecode(signaturePart);
  } catch {
    return { ok: false, status: 401, reason: "malformed token" };
  }
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    signature,
    new TextEncoder().encode(`${headerPart}.${payloadPart}`),
  );
  if (!valid) return { ok: false, status: 401, reason: "bad signature" };

  const now = Math.floor(Date.now() / 1000);
  const { iss, aud, exp, nbf, email } = payload;
  if (iss !== `https://${teamDomain}`) return { ok: false, status: 401, reason: "bad issuer" };
  const audiences = typeof aud === "string" ? [aud] : Array.isArray(aud) ? aud : [];
  if (!audiences.some((a) => a === audience)) return { ok: false, status: 401, reason: "bad audience" };
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp + CLOCK_SKEW_SECONDS <= now) {
    return { ok: false, status: 401, reason: "expired" };
  }
  if (nbf !== undefined && (typeof nbf !== "number" || nbf - CLOCK_SKEW_SECONDS > now)) {
    return { ok: false, status: 401, reason: "not yet valid" };
  }
  if (typeof email !== "string" || email === "") return { ok: false, status: 403, reason: "no email claim" };
  const normalized = email.trim().toLowerCase();
  if (!allowed.has(normalized)) return { ok: false, status: 403, reason: "email not allowed" };
  return { ok: true, email: normalized };
}
