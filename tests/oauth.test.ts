import { beforeAll, describe, expect, it } from "vitest";
import { getItem, listForConnection, markDone, withdrawItem } from "../src/store";
import {
  ORIGIN,
  authorizeUrl,
  call,
  cimdDocuments,
  connectOAuth,
  connectionIdFor,
  makeStaticToken,
  staticEnv,
  exchangeCode,
  installFetchMock,
  makePkce,
  openConsent,
  ownerHeaders,
  registerClient,
  submitConsent,
  tool,
  uniqueLabel,
} from "./helpers";

beforeAll(() => {
  installFetchMock();
});

async function dbExec(sql: string, ...binds: unknown[]) {
  const { env } = await import("cloudflare:workers");
  await env.DB.prepare(sql).bind(...binds).run();
}

const ask = (token: string, question = "Frage?") => tool(token, "ask", { question, context: "Kontext" });

describe("OAuth 2.1 code + PKCE flow", () => {
  it("publishes discovery metadata and challenges unauthenticated requests", async () => {
    const challenge = await call("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);

    const resource = (await (await call("/.well-known/oauth-protected-resource/mcp")).json()) as any;
    expect(resource.resource).toBe(`${ORIGIN}/mcp`);
    expect(resource.authorization_servers).toEqual([ORIGIN]);

    const server = (await (await call("/.well-known/oauth-authorization-server")).json()) as any;
    expect(server.issuer).toBe(ORIGIN);
    expect(server.authorization_endpoint).toBe(`${ORIGIN}/authorize`);
    expect(server.token_endpoint).toBe(`${ORIGIN}/oauth/token`);
    expect(server.registration_endpoint).toBe(`${ORIGIN}/oauth/register`);
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
    expect(server.client_id_metadata_document_supported).toBe(true);
  });

  it("runs the full flow and the token works on /mcp, including refresh", async () => {
    const label = uniqueLabel("flow");
    const { token, refresh, clientId } = await connectOAuth(label, "Claude Desktop");
    const created = await ask(token);
    expect(created.isError).toBe(false);

    // Refresh token flow keeps the same connection label.
    const refreshed = await call("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }).toString(),
    });
    expect(refreshed.status).toBe(200);
    const newToken = ((await refreshed.json()) as any).access_token as string;
    expect((await tool(newToken, "check_answers")).data.open.map((o: any) => o.id)).toEqual([created.data.id]);
  });

  it("prefills the label from the client name on the consent page", async () => {
    const clientId = await registerClient("My Cool Agent v2");
    const page = await openConsent(authorizeUrl(clientId, await makePkce()));
    expect(page.response.status).toBe(200);
    expect(page.html).toContain('name="label" value="my-cool-agent-v2"');
    expect(page.html).toContain("My Cool Agent v2");
    expect(page.html).toContain("client.example"); // redirect host is shown
    expect(page.response.headers.get("Content-Security-Policy")).not.toContain("form-action");
  });

  it("a new connection cannot take over an existing label (no silent re-attach by name)", async () => {
    const label = uniqueLabel("keep");
    const first = await connectOAuth(label, "Agent One");
    const id = (await ask(first.token, "Persistente Frage")).data.id;

    // A different client presenting the same name/label gets a suggestion that is NOT the taken label.
    const page = await openConsent(authorizeUrl(await registerClient(label), await makePkce()));
    expect(page.html).toContain(`name="label" value="${label}-2"`);

    // Forcing the taken label through the form is refused with a clear German message; the handle survives.
    const clash = await submitConsent(page, { mode: "new", label });
    expect(clash.status).toBe(409);
    expect(await clash.text()).toContain("bereits vergeben");
    const fresh = uniqueLabel("fresh");
    const ok = await submitConsent(page, { mode: "new", label: fresh });
    expect(ok.status).toBe(302);
    expect(new URL(ok.headers.get("Location")!).searchParams.get("code")).toBeTruthy();
    // The original connection is untouched.
    expect((await tool(first.token, "check_answers")).data.open.map((o: any) => o.id)).toEqual([id]);
  });

  it("rejects malformed labels without consuming the consent handle", async () => {
    const page = await openConsent(authorizeUrl(await registerClient("X"), await makePkce()));
    for (const bad of ["Has Space", "UPPER", "../x", "a:b", "", "x".repeat(41)]) {
      const response = await submitConsent(page, { mode: "new", label: bad });
      expect(response.status, bad).toBe(400);
    }
    expect((await submitConsent(page, { mode: "new", label: uniqueLabel("ok") })).status).toBe(302);
  });

  it("a separately connected client under a different label sees nothing of another connection", async () => {
    const first = await connectOAuth(uniqueLabel("a"), "Agent A");
    const id = (await ask(first.token, "Nur fuer A")).data.id;
    const other = await connectOAuth(uniqueLabel("b"), "Agent B");
    expect((await tool(other.token, "check_answers")).data.open).toEqual([]);
    expect((await tool(other.token, "withdraw", { id })).text).toBe("No such item.");
    expect((await tool(other.token, "mark_done", { id, result: "x" })).text).toBe("No such item.");
  });

  it("re-attaching to an existing connection is possible only through the explicit choice", async () => {
    const label = uniqueLabel("reattach");
    const first = await connectOAuth(label, "Agent One");
    const id = (await ask(first.token, "Persistente Frage")).data.id;
    const connectionId = await connectionIdFor(label);

    const again = await connectOAuth("ignored", "Agent One (new session)", { mode: "attach", attach: connectionId });
    expect((await tool(again.token, "check_answers")).data.open.map((o: any) => o.id)).toEqual([id]);

    // The consent page lists the connection by name, with its own warning, as a separate choice.
    const page = await openConsent(authorizeUrl(await registerClient("Somebody"), await makePkce()));
    expect(page.html).toContain(`<option value="${connectionId}">${label}</option>`);
    expect(page.html).toContain("Bestehende Verbindung übernehmen");
    expect(page.html).toContain("sieht deren Fragen und Antworten");
    // "new" is the default choice.
    expect(page.html).toMatch(/name="mode" value="new" checked/);
  });

  it("static-token connections are never listed or attachable via OAuth", async () => {
    const t = await makeStaticToken();
    const env = staticEnv(t);
    const id = (await tool(t.token, "ask", { question: "Token-Frage", context: "c" }, env)).data.id;

    const page = await openConsent(authorizeUrl(await registerClient("Attacker"), await makePkce()));
    expect(page.html).not.toContain(t.label);

    // Attach attempts with static ids or guessed ids are rejected, handle untouched.
    for (const attach of [`static-${t.label}`, t.label, "oauth-00000000-0000-0000-0000-000000000000", "", "../x"]) {
      const response = await submitConsent(page, { mode: "attach", attach }, { env });
      expect(response.status, attach).toBe(400);
    }
    // Neither can the static label be claimed as a new OAuth label.
    const claim = await submitConsent(page, { mode: "new", label: t.label }, { env });
    expect(claim.status).toBe(409);
    // A missing mode is rejected as well (no implicit choice).
    expect((await submitConsent(page, { mode: "" }, { env })).status).toBe(400);
    expect((await tool(t.token, "check_answers", {}, env)).data.open.map((o: any) => o.id)).toEqual([id]);
  });

  it("identity is the connection id: even equal display labels never share data", async () => {
    const t = await makeStaticToken();
    const env = staticEnv(t);
    const id = (await tool(t.token, "ask", { question: "Geheim", context: "c" }, env)).data.id as string;
    // Simulate a collision that bypasses the consent checks: an OAuth connection with the same label.
    const oauthId = `oauth-${crypto.randomUUID()}`;
    await dbExec("INSERT INTO connections (id, label, created_at) VALUES (?1, ?2, 1)", oauthId, t.label);
    const { env: db } = await import("cloudflare:workers");
    expect(await getItem(db.DB, oauthId, id)).toBeNull();
    expect((await listForConnection(db.DB, oauthId)).open).toEqual([]);
    expect(await withdrawItem(db.DB, oauthId, id)).toEqual({ ok: false, reason: "not_found" });
    expect(await markDone(db.DB, oauthId, id, "x")).toEqual({ ok: false, reason: "not_found" });
    expect((await tool(t.token, "check_answers", {}, env)).data.open.map((o: any) => o.id)).toEqual([id]);
  });

  it("the consent page and its responses do not set a restrictive COOP (connector popups keep window.opener)", async () => {
    const clientId = await registerClient("Popup Client");
    const page = await openConsent(authorizeUrl(clientId, await makePkce()));
    expect(page.response.headers.get("Cross-Origin-Opener-Policy")).toBe("unsafe-none");
    const submitted = await submitConsent(page, { mode: "new", label: uniqueLabel("coop") });
    expect(submitted.headers.get("Cross-Origin-Opener-Policy")).toBe("unsafe-none");
    // Errors on /authorize too.
    const err = await call("/authorize");
    expect(err.headers.get("Cross-Origin-Opener-Policy")).toBe("unsafe-none");
    // Everywhere else the strict policy stays.
    const inbox = await call("/inbox", { headers: await ownerHeaders() });
    expect(inbox.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  });

  it("denying redirects with access_denied", async () => {
    const clientId = await registerClient("Denied");
    const page = await openConsent(authorizeUrl(clientId, await makePkce(), undefined, "deny-state"));
    const response = await submitConsent(page, { decision: "deny" });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location")!);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe("deny-state");
  });

  it("PKCE is enforced: wrong verifier fails, codes are single use", async () => {
    const clientId = await registerClient("Pkce");
    const pkce = await makePkce();
    const page = await openConsent(authorizeUrl(clientId, pkce));
    const approved = await submitConsent(page, { label: uniqueLabel("pkce") });
    const code = new URL(approved.headers.get("Location")!).searchParams.get("code")!;
    expect((await exchangeCode(clientId, code, "wrong-verifier-wrong-verifier-wrong-verifier-123")).status).toBe(400);
    expect((await exchangeCode(clientId, code, pkce.verifier)).status).toBe(200);
    // The code is single use: replaying it fails.
    expect((await exchangeCode(clientId, code, pkce.verifier)).status).toBe(400);
  });

  it("rejects authorization requests without PKCE and with unknown redirect URIs", async () => {
    const clientId = await registerClient("Strict");
    const noPkce = new URL(authorizeUrl(clientId, await makePkce()), ORIGIN);
    noPkce.searchParams.delete("code_challenge");
    noPkce.searchParams.delete("code_challenge_method");
    const missing = await call(noPkce.pathname + noPkce.search, { headers: await ownerHeaders() });
    expect([302, 400]).toContain(missing.status);
    if (missing.status === 302) expect(new URL(missing.headers.get("Location")!).searchParams.get("error")).toBeTruthy();

    const wrongRedirect = await call(authorizeUrl(clientId, await makePkce(), "https://evil.example/cb"), { headers: await ownerHeaders() });
    expect(wrongRedirect.status).toBe(400); // rendered locally, never redirected
    expect(wrongRedirect.headers.get("Location")).toBeNull();
  });

  it("the consent handle is bound to the browser that opened it", async () => {
    const clientId = await registerClient("Bound");
    const page = await openConsent(authorizeUrl(clientId, await makePkce()));
    const stolen = { ...page, cookies: { "__Host-pf-csrf": page.cookies["__Host-pf-csrf"]! } }; // csrf cookie only, no library binding cookie
    expect((await submitConsent(stolen, { label: uniqueLabel("x") })).status).toBe(400);
  });

  it("supports Client ID Metadata Documents", async () => {
    const clientId = "https://agent.example/.well-known/client.json";
    cimdDocuments.set(clientId, {
      client_id: clientId,
      client_name: "CIMD Agent",
      redirect_uris: ["https://agent.example/callback"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
    const pkce = await makePkce();
    const redirect = "https://agent.example/callback";
    const page = await openConsent(authorizeUrl(clientId, pkce, redirect));
    expect(page.response.status).toBe(200);
    expect(page.html).toContain("CIMD Agent");
    expect(page.html).toContain("agent.example");
    const approved = await submitConsent(page, { label: uniqueLabel("cimd") });
    expect(approved.status).toBe(302);
    const code = new URL(approved.headers.get("Location")!).searchParams.get("code")!;
    const token = await exchangeCode(clientId, code, pkce.verifier, redirect);
    expect(token.status).toBe(200);
  });
});
