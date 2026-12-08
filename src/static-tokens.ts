import type { Env } from "./env";
import { parseStaticTokens } from "./config";
import { sha256Hex, timingSafeEqualStr } from "./util";

/**
 * Resolves a static bearer token (CLI agents) to its connection label, or null.
 *
 * - The token is hashed once; the hash is compared against EVERY configured hash in constant
 *   time with no early exit, so response time does not reveal which entry (if any) matched.
 * - Invalid configuration disables all static tokens (fail closed) and is logged once per
 *   request without any secret material.
 */
export async function resolveStaticToken(env: Env, token: string): Promise<string | null> {
  const config = parseStaticTokens(env.STATIC_TOKEN_HASHES);
  if (config.status === "disabled") return null;
  if (config.status === "invalid") {
    console.error(`static tokens disabled: invalid STATIC_TOKEN_HASHES (${config.reason})`);
    return null;
  }
  if (token.length < 16 || token.length > 512) return null;
  const presented = await sha256Hex(token);
  let match: string | null = null;
  for (const entry of config.entries) {
    if (timingSafeEqualStr(presented, entry.hash)) match = entry.label;
  }
  return match;
}
