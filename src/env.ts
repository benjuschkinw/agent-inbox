import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

/**
 * Worker environment. Deployment-specific values are Worker secrets (or `.dev.vars` locally);
 * nothing real is committed. Anything unset or malformed makes the affected feature fail closed.
 */
export interface Env {
  DB: D1Database;
  /** Explicit opt-in for per-question OpenAI MCP Events on OAuth connections. */
  MCP_EVENTS?: string;
  OAUTH_KV: KVNamespace;
  /** Workers AI binding for the voice button. Optional: without it the button is not rendered and the route answers 503. */
  AI?: Ai;
  /** Workers Rate Limiting binding (per IP) for /oauth/register and /oauth/token. Optional: without it limiting is skipped. */
  OAUTH_RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** Injected by the OAuth provider library into the default handler's env. */
  OAUTH_PROVIDER: OAuthHelpers;

  /** UI language for everything the human sees: `en` (default) or `de`. Anything else means `en`. Agent-facing text is always English. */
  UI_LANG?: string;
  /** Origin clients and browsers use, e.g. `https://postfach.example.com` (no path, no trailing slash). */
  PUBLIC_ORIGIN?: string;
  /** Cloudflare Access team domain, `<team>.cloudflareaccess.com`. */
  ACCESS_TEAM_DOMAIN?: string;
  /** Audience (AUD) tag of the Access application. */
  ACCESS_AUD?: string;
  /** Comma/space/newline separated e-mail allow-list for the human side. */
  ACCESS_ALLOWED_EMAILS?: string;
  /** JSON object: connection label -> lowercase hex SHA-256 of a static bearer token. Optional. */
  STATIC_TOKEN_HASHES?: string;
  /** Optional, independently provisioned SHA-256 for the local bridge. */
  BRIDGE_TOKEN_HASH?: string;
  /** Optional comma-separated allow-list for the `Origin` header on /mcp. */
  MCP_ALLOWED_ORIGINS?: string;
  /** Web Push (VAPID). All three must be valid, otherwise push is disabled. Public key: base64url raw 65-byte P-256 point. */
  VAPID_PUBLIC_KEY?: string;
  /** base64url 32-byte private scalar d. Secret. */
  VAPID_PRIVATE_KEY?: string;
  /** `mailto:` or `https:` contact URL sent to push services. */
  VAPID_SUBJECT?: string;
}

/** Props stored in the OAuth grant (and synthesized for static tokens). */
export interface ConnectionProps {
  /** Internal identity; authoritative for all data access. */
  connectionId: string;
  /** Display name only. */
  label: string;
}
