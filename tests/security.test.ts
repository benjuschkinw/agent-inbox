import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ORIGIN,
  call,
  connectOAuth,
  connectionIdFor,
  cookieHeader,
  cookiePairs,
  formBody,
  installFetchMock,
  makeStaticToken,
  ownerHeaders,
  rpc,
  staticEnv,
  tool,
  uniqueLabel,
} from "./helpers";

beforeAll(() => {
  installFetchMock();
});

async function connectionsSession() {
  const response = await call("/inbox/connections", { headers: await ownerHeaders() });
  const html = await response.text();
  return { response, html, csrf: /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "", cookies: cookiePairs(response) };
}

async function disconnect(
  fields: Record<string, string>,
  session: { cookies: Record<string, string> },
  options: { origin?: string | null; access?: boolean } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Cookie: cookieHeader(session.cookies),
    ...(options.access === false ? {} : await ownerHeaders()),
  };
  if (options.origin !== null) headers.Origin = options.origin ?? ORIGIN;
  return call("/inbox/connections/disconnect", { method: "POST", headers, body: formBody(fields) });
}

const refreshWith = (refresh: string, clientId: string) =>
  call("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }),
  });

const ask = (token: string, question: string) => tool(token, "ask", { question, context: "Kontext" });

describe("disconnect an OAuth connection", () => {
  it("lists connections and offers Trennen only for OAuth ones", async () => {
    const label = uniqueLabel("list");
    await connectOAuth(label);
    const stat = await makeStaticToken();
    const { html } = await (async () => {
      await tool(stat.token, "ask", { question: "x", context: "y" }, staticEnv(stat));
      const response = await call("/inbox/connections", { headers: await ownerHeaders() }, staticEnv(stat));
      return { html: await response.text() };
    })();
    expect(html).toContain(label);
    expect(html).toContain(stat.label);
    expect(html).toContain("STATIC_TOKEN_HASHES");
    const id = await connectionIdFor(label);
    expect(html).toContain(`name="id" value="${id}"`);
    expect(html).not.toContain(`value="static-${stat.label}"`);
    // One sparkline per connection card, with the 7-day count for the static token that just asked once.
    expect(html.match(/<svg class="spark"[^>]*role="img" aria-label="Fragen pro Woche, letzte 8 Wochen"><polyline/g)!.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain("1 Frage in 7 Tagen");
    expect(html).not.toContain(" style=");
  });

  it("revokes grants, withdraws open items, clears jobs, deletes the row and cuts the old token", async () => {
    const label = uniqueLabel("dc");
    const { token, refresh, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    const created = await ask(token, "Noch offen?");
    await tool(token, "report_status", { job: "j1", title: "Job", state: "running" });
    expect((await env.OAUTH_KV.list({ prefix: `grant:${id}:` })).keys.length).toBe(1);

    // Refresh works before the disconnect (and rotates the refresh token).
    const before = await refreshWith(refresh, clientId);
    expect(before.status).toBe(200);
    const refreshNow = ((await before.json()) as { refresh_token: string }).refresh_token;

    const session = await connectionsSession();
    const response = await disconnect({ csrf: session.csrf, id, confirm: "yes" }, session);
    expect(response.status).toBe(303);

    expect((await env.OAUTH_KV.list({ prefix: `grant:${id}:` })).keys.length).toBe(0);
    // Not only the grants: the access tokens issued from them are gone from KV as well.
    expect((await env.OAUTH_KV.list({ prefix: `token:${id}:` })).keys.length).toBe(0);
    expect(await env.DB.prepare("SELECT 1 FROM connections WHERE id = ?1").bind(id).first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM jobs WHERE connection_id = ?1").bind(id).first()).toBeNull();
    const item = await env.DB.prepare("SELECT status, withdrawn_at FROM items WHERE id = ?1").bind(created.data.id).first<{ status: string; withdrawn_at: number | null }>();
    expect(item?.status).toBe("withdrawn");
    expect(item?.withdrawn_at).not.toBeNull();

    // The access token itself would still be cryptographically valid; the missing row rejects it.
    expect((await rpc(token, "ping")).status).toBe(401);
    // The refresh token no longer works either.
    expect((await refreshWith(refreshNow, clientId)).status).toBeGreaterThanOrEqual(400);
  });

  it("MCP rejects an OAuth token once only the D1 row is gone (grants and tokens left in KV)", async () => {
    const label = uniqueLabel("live");
    const { token } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    expect((await rpc(token, "ping")).status).toBe(200);
    await env.DB.prepare("DELETE FROM connections WHERE id = ?1").bind(id).run();
    expect((await env.OAUTH_KV.list({ prefix: `grant:${id}:` })).keys.length).toBe(1);
    const response = await rpc(token, "ping");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("invalid_token");
  });

  it("reports an incomplete disconnect when revoking fails partway, and a retry completes", async () => {
    const label = uniqueLabel("partial");
    await connectOAuth(label);
    const id = await connectionIdFor(label);
    await connectOAuth("ignored", "Second session", { mode: "attach", attach: id });
    expect((await env.OAUTH_KV.list({ prefix: `grant:${id}:` })).keys.length).toBe(2);

    // Fail the second grant deletion; the library's revokeGrant then throws.
    let grantDeletes = 0;
    const flaky = new Proxy(env.OAUTH_KV, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (prop === "delete") {
          return async (key: string) => {
            if (key.startsWith("grant:") && ++grantDeletes === 2) throw new Error("kv down");
            return (target.delete as (k: string) => Promise<void>)(key);
          };
        }
        return typeof value === "function" ? (value as Function).bind(target) : value;
      },
    });
    const session = await connectionsSession();
    const failed = await call(
      "/inbox/connections/disconnect",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookieHeader(session.cookies), Origin: ORIGIN, ...(await ownerHeaders()) },
        body: formBody({ csrf: session.csrf, id, confirm: "yes" }),
      },
      { OAUTH_KV: flaky },
    );
    expect(failed.status).toBe(502);
    expect(await failed.text()).toContain("Trennen unvollständig");
    expect(await env.DB.prepare("SELECT 1 FROM connections WHERE id = ?1").bind(id).first()).not.toBeNull();
    expect((await env.OAUTH_KV.list({ prefix: `grant:${id}:` })).keys.length).toBe(1);

    expect((await disconnect({ csrf: session.csrf, id, confirm: "yes" }, session)).status).toBe(303);
    expect((await env.OAUTH_KV.list({ prefix: `grant:${id}:` })).keys.length).toBe(0);
    expect(await env.DB.prepare("SELECT 1 FROM connections WHERE id = ?1").bind(id).first()).toBeNull();
  });

  it("requires Access, a valid CSRF token and an explicit confirmation", async () => {
    const label = uniqueLabel("guard");
    await connectOAuth(label);
    const id = await connectionIdFor(label);
    const session = await connectionsSession();
    expect((await disconnect({ csrf: session.csrf, id, confirm: "yes" }, session, { access: false })).status).toBe(401);
    expect((await disconnect({ csrf: session.csrf, id, confirm: "yes" }, session, { origin: "https://evil.example" })).status).toBe(403);
    expect((await disconnect({ csrf: "A".repeat(43), id, confirm: "yes" }, session)).status).toBe(403);
    expect((await disconnect({ csrf: session.csrf, id }, session)).status).toBe(400);
    expect((await disconnect({ csrf: session.csrf, id: `static-${label}`, confirm: "yes" }, session)).status).toBe(400);
    expect(await env.DB.prepare("SELECT 1 FROM connections WHERE id = ?1").bind(id).first()).not.toBeNull();
    expect((await call("/inbox/connections")).status).toBe(401);
  });
});

describe("MCP hardening", () => {
  it("serves only exactly /mcp", async () => {
    const stat = await makeStaticToken();
    const response = await call("/mcp/x", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${stat.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    }, staticEnv(stat));
    expect(response.status).toBe(404);
  });

  it("truncates an echoed unknown tool name", async () => {
    const stat = await makeStaticToken();
    const response = await rpc(stat.token, "tools/call", { name: "x".repeat(5000) }, staticEnv(stat));
    const body = (await response.json()) as any;
    expect(body.error.message.length).toBeLessThan(100);
  });
});

describe("bounded OAuth bodies and registration admission", () => {
  it("rejects oversized /oauth/token and /oauth/register bodies with 413", async () => {
    for (const path of ["/oauth/token", "/oauth/register"]) {
      const big = await call(path, {
        method: "POST",
        headers: { "Content-Type": path === "/oauth/token" ? "application/x-www-form-urlencoded" : "application/json" },
        body: "a".repeat(20 * 1024),
      });
      expect(big.status, path).toBe(413);
      expect(((await big.json()) as any).error).toBe("invalid_request");
    }
  });

  it("still accepts a normal registration and rejects excessive metadata", async () => {
    const register = (meta: Record<string, unknown>) =>
      call("/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"], ...meta }),
      });
    expect((await register({ client_name: "ok", redirect_uris: ["https://a.example/cb"] })).status).toBe(201);
    const six = Array.from({ length: 6 }, (_, i) => `https://a.example/cb${i}`);
    const tooMany = await register({ client_name: "x", redirect_uris: six });
    expect(tooMany.status).toBe(400);
    expect(((await tooMany.json()) as any).error).toBe("invalid_client_metadata");
    expect((await register({ client_name: "x", redirect_uris: [`https://a.example/${"p".repeat(520)}`] })).status).toBe(400);
    expect((await register({ client_name: "n".repeat(101), redirect_uris: ["https://a.example/cb"] })).status).toBe(400);
  });
});

describe("OAuth rate limits", () => {
  const reg = (headers: Record<string, string> = {}, envOverrides: Record<string, unknown> = {}) =>
    call(
      "/oauth/register",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ client_name: "c", redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "none" }),
      },
      envOverrides,
    );

  it("caps registrations globally per UTC day (51st gets 429)", async () => {
    const day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("DELETE FROM registration_usage").run();
    await env.DB.prepare("INSERT INTO registration_usage(day, count) VALUES(?1, 49)").bind(day).run();
    expect((await reg()).status).toBe(201);
    const over = await reg();
    expect(over.status).toBe(429);
    expect(((await over.json()) as any).error).toBe("temporarily_unavailable");
    expect(Number(over.headers.get("Retry-After"))).toBeGreaterThan(0);
    await env.DB.prepare("DELETE FROM registration_usage").run();
  });

  it("charges only valid registrations to the daily budget", async () => {
    const day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("DELETE FROM registration_usage").run();
    const raw = (body: string) => call("/oauth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    for (let i = 0; i < 50; i++) {
      const body = [`{not json`, `{}`, JSON.stringify({ client_name: "n".repeat(101), redirect_uris: ["https://a.example/cb"] })][i % 3]!;
      expect((await raw(body)).status).toBeGreaterThanOrEqual(400);
    }
    const used = await env.DB.prepare("SELECT count FROM registration_usage WHERE day = ?1").bind(day).first<{ count: number }>();
    expect(used?.count ?? 0).toBe(0);
    // Now fill the budget with valid registrations; the 51st valid one is refused.
    await env.DB.prepare("INSERT INTO registration_usage(day, count) VALUES(?1, 50)").bind(day).run();
    const over = await reg();
    expect(over.status).toBe(429);
    expect(over.headers.get("Retry-After")).not.toBeNull();
    await env.DB.prepare("DELETE FROM registration_usage").run();
    expect((await reg()).status).toBe(201);
    await env.DB.prepare("DELETE FROM registration_usage").run();
  });

  it("charges each interleaved registration to its own D1 binding", async () => {
    const calls: string[] = [];
    const stubDb = (name: string) =>
      new Proxy(env.DB, {
        get(target, prop) {
          if (prop === "prepare") {
            return (sql: string) => {
              if (sql.includes("registration_usage")) calls.push(name);
              return target.prepare(sql);
            };
          }
          const value = Reflect.get(target, prop, target) as unknown;
          return typeof value === "function" ? (value as Function).bind(target) : value;
        },
      });
    const [a, b] = await Promise.all([reg({}, { DB: stubDb("A") }), reg({}, { DB: stubDb("B") })]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(calls.filter((c) => c === "A").length).toBeGreaterThan(0);
    expect(calls.filter((c) => c === "B").length).toBeGreaterThan(0);
    expect(new Set(calls)).toEqual(new Set(["A", "B"]));
    await env.DB.prepare("DELETE FROM registration_usage").run();
  });

  it("answers 429 when the per-IP limiter denies, and passes keys per path and IP", async () => {
    const keys: string[] = [];
    const deny = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) };
    const r = await reg({ "CF-Connecting-IP": "203.0.113.7" }, { OAUTH_RATE_LIMITER: deny });
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("60");
    const t = await call("/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "CF-Connecting-IP": "203.0.113.7" }, body: "x=1" }, { OAUTH_RATE_LIMITER: deny });
    expect(t.status).toBe(429);
    expect(keys).toEqual(["/oauth/register:203.0.113.7", "/oauth/token:203.0.113.7"]);
  });

  it("fails open without the binding and when the limiter allows", async () => {
    await env.DB.prepare("DELETE FROM registration_usage").run();
    expect((await reg({ "CF-Connecting-IP": "203.0.113.8" }, { OAUTH_RATE_LIMITER: undefined })).status).toBe(201);
    const allow = { limit: async () => ({ success: true }) };
    expect((await reg({ "CF-Connecting-IP": "203.0.113.8" }, { OAUTH_RATE_LIMITER: allow })).status).toBe(201);
  });
});
