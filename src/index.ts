import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { publicOrigin } from "./config";
import type { Env } from "./env";
import { LIFETIMES, capGrantLifetime } from "./grant-lifetime";
import { handleMcp } from "./mcp";
import { sendDailyReminder } from "./push";
import { resolveStaticToken } from "./static-tokens";
import { purgeOldItems, purgeStaleJobs, purgeStalePickups } from "./store";
import { berlinHour } from "./time";
import { readBoundedBytes, staticConnectionId } from "./util";
import { dispatchAnswers, EVENT_CRON } from "./events";
import { handleHuman } from "./ui";

/** The two crons that may carry the daily reminder (UTC); they must match wrangler.jsonc exactly. */
export const REMINDER_CRONS = new Set(["0 6 * * *", "0 7 * * *"]);
/** Local hour in Berlin at which the reminder goes out, year-round. */
export const REMINDER_HOUR_BERLIN = 8;

/** The OAuth library parses these bodies without a size guard; cap them before it sees the request. */
const OAUTH_BODY_MAX_BYTES = 16 * 1024;
const BOUNDED_OAUTH_PATHS = new Set(["/oauth/token", "/oauth/register"]);

/** Dynamic client registration limits (anonymous endpoint, every accepted client is stored in KV). */
const REGISTRATION_LIMITS = { redirectUris: 5, redirectUriLength: 512, clientNameLength: 100 } as const;

function invalidRegistration(description: string) {
  return { code: "invalid_client_metadata", description, status: 400 };
}

export function checkRegistration(metadata: Record<string, unknown>): { code: string; description: string; status: number } | undefined {
  const uris = metadata.redirect_uris;
  if (Array.isArray(uris)) {
    if (uris.length > REGISTRATION_LIMITS.redirectUris) return invalidRegistration(`At most ${REGISTRATION_LIMITS.redirectUris} redirect_uris are allowed`);
    if (uris.some((u) => typeof u === "string" && u.length > REGISTRATION_LIMITS.redirectUriLength)) {
      return invalidRegistration(`redirect_uris must be at most ${REGISTRATION_LIMITS.redirectUriLength} characters`);
    }
  }
  const name = metadata.client_name;
  if (typeof name === "string" && name.length > REGISTRATION_LIMITS.clientNameLength) {
    return invalidRegistration(`client_name must be at most ${REGISTRATION_LIMITS.clientNameLength} characters`);
  }
  return undefined;
}

const DAILY_REGISTRATIONS = 50;

function tooMany(retryAfter: number): Response {
  return new Response(JSON.stringify({ error: "temporarily_unavailable", error_description: "Too many requests, try again later" }), {
    status: 429,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": String(retryAfter) },
  });
}

/** Global cap: every registration writes a KV key and Workers Free allows only 1,000 KV writes per day. */
async function chargeRegistration(db: D1Database, now = Date.now()): Promise<boolean> {
  const day = new Date(now).toISOString().slice(0, 10);
  const row = await db
    .prepare("INSERT INTO registration_usage(day, count) VALUES(?1, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1 WHERE registration_usage.count < ?2 RETURNING count")
    .bind(day, DAILY_REGISTRATIONS)
    .first();
  if (!row) return false;
  await db.prepare("DELETE FROM registration_usage WHERE day < date(?1, '-7 days')").bind(day).run();
  return true;
}

function secondsUntilUtcMidnight(now: number): number {
  const day = new Date(now).toISOString().slice(0, 10);
  return Math.max(60, Math.ceil((Date.parse(`${day}T00:00:00Z`) + 86400000 - now) / 1000));
}

/** Per-IP limit via the Rate Limiting binding; fails open when the binding or the client IP is missing. */
async function ipRateLimit(request: Request, env: Env, path: string): Promise<Response | null> {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!env.OAUTH_RATE_LIMITER || !ip) return null;
  try {
    const { success } = await env.OAUTH_RATE_LIMITER.limit({ key: `${path}:${ip}` });
    return success ? null : tooMany(60);
  } catch {
    return null;
  }
}

async function boundedOAuthRequest(request: Request): Promise<Request | Response> {
  const body = await readBoundedBytes(request, OAUTH_BODY_MAX_BYTES);
  if (!body.ok) {
    return new Response(JSON.stringify({ error: "invalid_request", error_description: "Request body too large" }), {
      status: 413,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  return new Request(request.url, { method: request.method, headers, body: body.bytes });
}

/**
 * The OAuth provider needs absolute URLs, which depend on the deployment (PUBLIC_ORIGIN). It is
 * therefore built lazily, once per origin, instead of at module scope with hardcoded values.
 */
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    provider = buildProvider(origin, null);
    providers.set(origin, provider);
  }
  return provider;
}

/**
 * The registration callback receives no env, so /oauth/register gets its own provider instance whose
 * callback closes over that request's D1 binding (no shared mutable state). Everything the instances
 * use (KV via env, the helpers via env.OAUTH_PROVIDER) comes from the request env, so they are equivalent.
 */
function buildProvider(origin: string, registrationDb: D1Database | null): OAuthProvider<Env> {
  const resource = `${origin}/mcp`;
  return new OAuthProvider<Env>({
    apiRoute: resource,
    // Only routes under /mcp reach this handler, and only with a valid bearer (OAuth or static).
    // Cloudflare Access headers are never consulted here.
    apiHandler: {
      async fetch(request, env, ctx) {
        return handleMcp(request, env, ctx.props, (promise) => ctx.waitUntil(promise));
      },
    },
    // Everything else is the human side (/inbox, /authorize), which authenticates with Access only.
    defaultHandler: {
      async fetch(request, env, ctx) {
        return handleHuman(request, env, promise => ctx.waitUntil(promise));
      },
    },
    authorizeEndpoint: `${origin}/authorize`,
    tokenEndpoint: `${origin}/oauth/token`,
    clientRegistrationEndpoint: `${origin}/oauth/register`,
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: ["mcp"],
    requiredScopes: ["mcp"],
    resourceMetadata: {
      resource,
      authorization_servers: [origin],
      resource_name: "agent-inbox",
    },
    accessTokenTTL: LIFETIMES.accessToken,
    refreshTokenTTL: LIFETIMES.refreshToken,
    // Slides the grant expiry on every refresh; capGrantLifetime clamps it to the absolute
    // horizon (LIFETIMES.maxGrant after the consent), so a leaked refresh token cannot be kept
    // alive forever. The token endpoint also serves RFC 7009 revocation (see README).
    refreshTokenIdleTTL: LIFETIMES.refreshIdle,
    async tokenExchangeCallback(options) {
      const lifetime = await capGrantLifetime(options);
      if (options.env.MCP_EVENTS !== "openai") return lifetime;
      // Supplied by the provider, never by an MCP request. Bind events to
      // the issuing grant so a later disconnect or revocation stops delivery.
      return { ...lifetime, accessTokenProps: { ...options.props, inboxGrant: options.grantId } };
    },
    // Static bearer tokens for CLI agents. The library calls this only after its own token lookup failed.
    resolveExternalToken: async ({ token, env }) => {
      const label = await resolveStaticToken(env, token);
      return label ? { props: { connectionId: staticConnectionId(label), label }, audience: resource } : null;
    },
    // Runs after the library's own validation and before the KV write: only registrations that would
    // be stored are charged to the daily budget.
    clientRegistrationCallback: async ({ clientMetadata }) => {
      const rejected = checkRegistration(clientMetadata);
      if (rejected) return rejected;
      if (!registrationDb) return { code: "server_error", description: "Registration unavailable", status: 503 };
      if (!(await chargeRegistration(registrationDb))) {
        return { code: "temporarily_unavailable", description: "Daily registration limit reached", status: 429 };
      }
      return undefined;
    },
    onError({ code, status, internal }) {
      console.warn(`oauth error ${status} ${code} ${internal.category}/${internal.reason}`);
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = publicOrigin(env);
    if (!origin) {
      console.error("PUBLIC_ORIGIN is missing or invalid");
      return new Response("Service not configured", { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    // Serve only the configured origin; Access and OAuth issuer URLs are bound to it.
    if (new URL(request.url).origin !== origin) {
      return new Response("Misdirected Request", { status: 421, headers: { "Cache-Control": "no-store" } });
    }
    let forwarded = request;
    if (request.method === "POST" && BOUNDED_OAUTH_PATHS.has(new URL(request.url).pathname)) {
      const path = new URL(request.url).pathname;
      const limited = await ipRateLimit(request, env, path);
      if (limited) return limited;
      const bounded = await boundedOAuthRequest(request);
      if (bounded instanceof Response) return bounded;
      if (path === "/oauth/register") {
        const response = await buildProvider(origin, env.DB).fetch(bounded, env, ctx);
        if (response.status !== 429 || response.headers.has("Retry-After")) return response;
        // The provider cannot set headers on a callback rejection; add Retry-After for the daily cap.
        const headers = new Headers(response.headers);
        headers.set("Retry-After", String(secondsUntilUtcMidnight(Date.now())));
        return new Response(response.body, { status: 429, headers });
      }
      forwarded = bounded;
    }
    return providerFor(origin).fetch(forwarded, env, ctx);
  },
  /**
   * Cron Triggers (see wrangler.jsonc "triggers"): the two reminder crons at 06:00 and 07:00 UTC
   * cover 08:00 Europe/Berlin in summer and in winter, and the Berlin hour of the scheduled instant
   * decides which of them sends: exactly one of the two is 08:00 local (06:00 UTC only at UTC+2,
   * 07:00 UTC only at UTC+1; the changeover happens at 01:00 UTC). The reminder clock is Europe/Berlin
   * for every deployment, whatever UI_LANG is; another time zone needs crons that match it.
   * Against a cron that is delivered twice, push.sendDailyReminder claims the Berlin day before
   * sending. Apart from the event retry sweep, other schedules run retention, so a changed or added cron keeps the daily
   * cleanup rather than silently dropping it.
   */
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === EVENT_CRON) {
      if (env.MCP_EVENTS === "openai") ctx.waitUntil(dispatchAnswers(env));
      return;
    }
    if (REMINDER_CRONS.has(controller.cron)) {
      const at = controller.scheduledTime;
      if (berlinHour(at) !== REMINDER_HOUR_BERLIN) return;
      ctx.waitUntil(sendDailyReminder(env, at));
      return;
    }
    if (env.MCP_EVENTS === "openai") {
      ctx.waitUntil(env.DB.prepare(`DELETE FROM answer_events WHERE expires_at<=? OR
        item_id IN (SELECT id FROM items WHERE status IN ('done','withdrawn'))`).bind(Date.now()).run());
    }
    ctx.waitUntil(
      Promise.all([purgeOldItems(env.DB), purgeStaleJobs(env.DB), purgeStalePickups(env.DB)]).then(([items, jobs, pickups]) => {
        console.log(`retention: purged ${items} items, ${jobs} jobs, ${pickups} pickups`);
      }),
    );
  },
} satisfies ExportedHandler<Env>;
