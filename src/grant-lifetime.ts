import { GrantType, OAuthError } from "@cloudflare/workers-oauth-provider";
import type { TokenExchangeCallbackOptions, TokenExchangeCallbackResult } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env";

const DAY = 86400;

/**
 * Token lifetimes of the authorization server, in seconds.
 *
 * - `accessToken`: how long one bearer token works on /mcp.
 * - `refreshToken`: lifetime of a grant created by an authorization code exchange.
 * - `refreshIdle`: how long a grant survives without being used. The library slides the grant's
 *   expiry to `now + refreshIdle` on every refresh, so this alone would let a stolen refresh
 *   token be kept alive forever (one refresh every 90 days keeps the chain going).
 * - `maxGrant`: the absolute ceiling enforced by `boundedIdleTTL` below, counted from the consent
 *   that created the grant. After it the agent must authorize again through Cloudflare Access.
 */
export const LIFETIMES = {
  accessToken: 3600,
  refreshToken: 90 * DAY,
  refreshIdle: 90 * DAY,
  maxGrant: 180 * DAY,
} as const;

/** Cloudflare KV's minimum expiration window; the library refuses any shorter refresh TTL. */
const MIN_IDLE_TTL = 60;

/**
 * Clock skew tolerated on the stored creation time, in seconds. A creation time further in the
 * future is not trusted: it would silently raise the ceiling, and it is what a future library
 * version writing milliseconds would look like. Such a grant ends instead of living unbounded
 * (`tests/token-lifecycle.test.ts` also pins the unit the library actually writes).
 */
const MAX_CLOCK_SKEW = 300;

/**
 * Safety margin in seconds, subtracted from the returned lifetime.
 *
 * The TTL we return is relative to the clock *the library* reads after this callback
 * (`grantData.expiresAt = now + refreshTokenIdleTTL`), not to ours. Without a margin the grant
 * would end that much time *after* the horizon, so the ceiling would slide by the duration of
 * every refresh. The margin is the upper bound we assume for that gap; the grant therefore ends
 * at the horizon or a few seconds before it, never after.
 */
const SETTLE_MARGIN = 5;

/** The library's own grant record. Only `createdAt` is read, never written. */
interface StoredGrant {
  createdAt?: unknown;
}

function expired(reason: string): OAuthError {
  // invalid_grant makes the library revoke this grant and all its tokens before answering.
  return new OAuthError("invalid_grant", {
    description: "This authorization has reached its maximum lifetime; authorize the agent again.",
    internal: { category: "grant-lifetime", reason },
  });
}

/**
 * The idle lifetime a refresh may give this grant, clamped so that the grant can never live
 * longer than `maxLifetime` after it was created.
 *
 * The creation time comes from the library's own grant record in KV (`grant:<userId>:<grantId>`,
 * field `createdAt`, Unix seconds — the record the library's migration guide has operators read
 * with `wrangler kv key get`), not from anything the client sends and not from our props, so a
 * grant that already exists keeps its real horizon and no client can move it. A grant that is
 * already past the horizon (possible for a grant whose expiry was slid before this ceiling
 * existed) is refused with `invalid_grant`, which also revokes it. Anything unusable in place of
 * the creation time ends the grant as well, so the ceiling can never silently stop applying.
 *
 * @throws OAuthError `temporarily_unavailable` when KV cannot be read (fail closed, retryable)
 * @throws OAuthError `invalid_grant` when the grant is gone, has no usable creation time, or is
 *   past its absolute horizon
 */
export async function boundedIdleTTL(options: {
  kv: KVNamespace;
  userId: string;
  grantId: string;
  idleTTL: number;
  maxLifetime?: number;
  now?: number;
}): Promise<number> {
  const maxLifetime = options.maxLifetime ?? LIFETIMES.maxGrant;
  let grant: StoredGrant | null;
  try {
    grant = await options.kv.get<StoredGrant>(`grant:${options.userId}:${options.grantId}`, { type: "json" });
  } catch (error) {
    // Never fall back to the unbounded TTL: a KV hiccup must not extend a grant past its horizon.
    throw new OAuthError("temporarily_unavailable", {
      description: "The grant lifetime could not be verified; retry shortly.",
      statusCode: 503,
      headers: { "Retry-After": "30" },
      internal: { category: "grant-lifetime", reason: "grant_read_failed", detail: error },
    });
  }
  // Read the clock only now: reading KV takes time, and a budget measured before it would end up
  // that much past the horizon once the library anchors the expiry to its own later timestamp.
  const now = Math.floor((options.now ?? Date.now()) / 1000);
  // The library read the same record moments ago, so this only happens on a concurrent revoke.
  if (!grant) throw expired("grant_missing");
  const createdAt = typeof grant.createdAt === "number" && Number.isFinite(grant.createdAt) ? Math.floor(grant.createdAt) : null;
  if (createdAt === null) throw expired("grant_creation_time_missing");
  if (createdAt > now + MAX_CLOCK_SKEW) throw expired("grant_creation_time_in_future");
  const remaining = createdAt + maxLifetime - now - SETTLE_MARGIN;
  if (remaining < MIN_IDLE_TTL) throw expired("absolute_lifetime_reached");
  return Math.min(options.idleTTL, remaining);
}

/**
 * `tokenExchangeCallback` for the provider: caps every refresh at the absolute grant horizon.
 *
 * Refreshing is the only way to get a new access token, and the library caps an access token at
 * the grant's remaining lifetime, so a grant and every token it issues end at the horizon. The
 * authorization code grant needs no cap: it creates a new grant, which starts a new horizon only
 * after the human approved it on the Access-protected consent page.
 */
export async function capGrantLifetime(options: TokenExchangeCallbackOptions<Env>): Promise<TokenExchangeCallbackResult | void> {
  if (options.grantType !== GrantType.REFRESH_TOKEN) return;
  return {
    refreshTokenIdleTTL: await boundedIdleTTL({
      kv: options.env.OAUTH_KV,
      userId: options.userId,
      grantId: options.grantId,
      idleTTL: LIFETIMES.refreshIdle,
    }),
  };
}
