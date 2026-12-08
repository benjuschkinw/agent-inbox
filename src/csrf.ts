import type { Env } from "./env";
import { publicOrigin } from "./config";
import { randomToken, timingSafeEqualStr } from "./util";

/**
 * CSRF protection for every state-changing human request: strict Origin check plus a
 * double-submit token. The cookie uses the `__Host-` prefix (Secure, Path=/, no Domain), so
 * sibling subdomains cannot plant it. SameSite=Lax is deliberate: the OAuth consent page is
 * reached through a cross-site redirect from the connector and must still be able to set it.
 */
const COOKIE_NAME = "__Host-pf-csrf";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

/** Returns the token to embed in a form and, if a fresh cookie is needed, its Set-Cookie value. */
export function issueCsrf(request: Request): { token: string; setCookie: string | null } {
  const existing = readCookie(request, COOKIE_NAME);
  if (existing && TOKEN_PATTERN.test(existing)) return { token: existing, setCookie: null };
  const token = randomToken(32);
  return { token, setCookie: `${COOKIE_NAME}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax` };
}

/** null = ok, otherwise a short machine reason (never shown to the agent side). */
export function checkCsrf(request: Request, env: Env, formToken: string | null): string | null {
  const origin = publicOrigin(env);
  if (!origin) return "not configured";
  const requestOrigin = request.headers.get("Origin");
  if (requestOrigin !== origin) return "bad origin";
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "same-origin") return "cross-site request";
  const cookie = readCookie(request, COOKIE_NAME);
  if (!cookie || !TOKEN_PATTERN.test(cookie) || !formToken) return "missing token";
  if (!timingSafeEqualStr(cookie, formToken)) return "token mismatch";
  return null;
}

export function csrfCookieHeaders(setCookie: string | null): Headers {
  const headers = new Headers();
  if (setCookie) headers.append("Set-Cookie", setCookie);
  return headers;
}
