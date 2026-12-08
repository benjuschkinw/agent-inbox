import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { publicOrigin } from "./config";
import type { Env } from "./env";
import { handleMcp } from "./mcp";
import { resolveStaticToken } from "./static-tokens";
import { purgeOldItems, purgeStaleJobs, purgeStalePickups } from "./store";
import { staticConnectionId } from "./util";
import { handleHuman } from "./ui";

const DAY = 86400;

/**
 * The OAuth provider needs absolute URLs, which depend on the deployment (PUBLIC_ORIGIN). It is
 * therefore built lazily, once per origin, instead of at module scope with hardcoded values.
 */
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (provider) return provider;
  const resource = `${origin}/mcp`;
  provider = new OAuthProvider<Env>({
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
      async fetch(request, env) {
        return handleHuman(request, env);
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
    accessTokenTTL: 3600,
    refreshTokenTTL: 90 * DAY,
    refreshTokenIdleTTL: 90 * DAY,
    // Static bearer tokens for CLI agents. The library calls this only after its own token lookup failed.
    resolveExternalToken: async ({ token, env }) => {
      const label = await resolveStaticToken(env, token);
      return label ? { props: { connectionId: staticConnectionId(label), label }, audience: resource } : null;
    },
    onError({ code, status, internal }) {
      console.warn(`oauth error ${status} ${code} ${internal.category}/${internal.reason}`);
    },
  });
  providers.set(origin, provider);
  return provider;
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
    return providerFor(origin).fetch(request, env, ctx);
  },
  /** Cron Trigger: retention for done/withdrawn items (see wrangler.jsonc "triggers"). */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      Promise.all([purgeOldItems(env.DB), purgeStaleJobs(env.DB), purgeStalePickups(env.DB)]).then(([items, jobs, pickups]) => {
        console.log(`retention: purged ${items} items, ${jobs} jobs, ${pickups} pickups`);
      }),
    );
  },
} satisfies ExportedHandler<Env>;
