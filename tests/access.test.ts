import { beforeAll, describe, expect, it } from "vitest";
import {
  AUD,
  OWNER,
  TEAM,
  call,
  connectOAuth,
  foreignKey,
  installFetchMock,
  makeStaticToken,
  ownerHeaders,
  signJwt,
  staticEnv,
  uniqueLabel,
} from "./helpers";

beforeAll(() => {
  installFetchMock();
});

const inbox = (headers: Record<string, string>, env: Record<string, unknown> = {}) => call("/inbox", { headers }, env);
const jwt = async (claims?: Record<string, unknown>, options?: Parameters<typeof signJwt>[1]) => ({
  "Cf-Access-Jwt-Assertion": await signJwt(claims, options),
});

describe("Cloudflare Access JWT verification (human side)", () => {
  it("accepts a valid token from an allow-listed e-mail", async () => {
    const response = await inbox(await ownerHeaders());
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(OWNER);
  });

  it("matches the allow-list case-insensitively and supports several entries", async () => {
    expect((await inbox(await jwt({ email: "SECOND@example.com" }))).status).toBe(200);
  });

  it("rejects a missing token", async () => {
    expect((await inbox({})).status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    expect((await inbox(await jwt({ exp: past }))).status).toBe(401);
  });

  it("rejects a token that is not yet valid", async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    expect((await inbox(await jwt({ nbf: future }))).status).toBe(401);
  });

  it("rejects a token without exp", async () => {
    expect((await inbox(await jwt({ exp: undefined }))).status).toBe(401);
  });

  it("rejects the wrong audience (string and array form)", async () => {
    expect((await inbox(await jwt({ aud: ["other-app"] }))).status).toBe(401);
    expect((await inbox(await jwt({ aud: "other-app" }))).status).toBe(401);
    expect((await inbox(await jwt({ aud: AUD }))).status).toBe(200);
  });

  it("rejects the wrong issuer", async () => {
    expect((await inbox(await jwt({ iss: "https://evil.cloudflareaccess.com" }))).status).toBe(401);
    expect((await inbox(await jwt({ iss: `http://${TEAM}` }))).status).toBe(401);
  });

  it("rejects a token signed by a different key (same kid)", async () => {
    expect((await inbox(await jwt({}, { key: foreignKey }))).status).toBe(401);
  });

  it("rejects an unknown kid", async () => {
    expect((await inbox(await jwt({}, { kid: "no-such-kid" }))).status).toBe(401);
  });

  it("rejects alg none and HS256 header confusion", async () => {
    expect((await inbox(await jwt({}, { alg: "none" }))).status).toBe(401);
    expect((await inbox(await jwt({}, { alg: "HS256" }))).status).toBe(401);
  });

  it("rejects tampered payloads and malformed tokens", async () => {
    const good = await signJwt();
    const [h, , s] = good.split(".");
    const evil = btoa(JSON.stringify({ iss: `https://${TEAM}`, aud: [AUD], email: "attacker@example.com", exp: 9999999999 }))
      .replace(/=+$/, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    expect((await inbox({ "Cf-Access-Jwt-Assertion": `${h}.${evil}.${s}` })).status).toBe(401);
    for (const bad of ["garbage", "a.b", "a.b.c", "..", `${good}.extra`]) {
      expect((await inbox({ "Cf-Access-Jwt-Assertion": bad })).status).toBe(401);
    }
  });

  it("rejects an e-mail that is not on the allow-list, and a token without e-mail", async () => {
    expect((await inbox(await jwt({ email: "stranger@example.com" }))).status).toBe(403);
    expect((await inbox(await jwt({ email: undefined }))).status).toBe(403);
    expect((await inbox(await jwt({ email: "" }))).status).toBe(403);
  });

  it("does not trust plain Access identity headers", async () => {
    const response = await inbox({ "Cf-Access-Authenticated-User-Email": OWNER });
    expect(response.status).toBe(401);
  });

  it("fails closed when Access is not configured", async () => {
    const headers = await ownerHeaders();
    expect((await inbox(headers, { ACCESS_ALLOWED_EMAILS: "" })).status).toBe(503);
    expect((await inbox(headers, { ACCESS_ALLOWED_EMAILS: "*@example.com, *" })).status).toBe(503);
    expect((await inbox(headers, { ACCESS_AUD: "" })).status).toBe(503);
    expect((await inbox(headers, { ACCESS_TEAM_DOMAIN: "" })).status).toBe(503);
    expect((await inbox(headers, { ACCESS_TEAM_DOMAIN: "evil.example.com" })).status).toBe(503);
  });

  it("protects every human route", async () => {
    for (const [path, method] of [["/inbox", "GET"], ["/inbox/answers", "POST"], ["/authorize", "GET"], ["/authorize", "POST"]] as const) {
      const response = await call(path, { method });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe("credential separation", () => {
  it("agent credentials never work on human routes", async () => {
    const cli = await makeStaticToken();
    const oauth = await connectOAuth(uniqueLabel("sep"));
    for (const token of [cli.token, oauth.token]) {
      const env = staticEnv(cli);
      expect((await call("/inbox", { headers: { Authorization: `Bearer ${token}` } }, env)).status).toBe(401);
      expect((await call("/authorize?response_type=code", { headers: { Authorization: `Bearer ${token}` } }, env)).status).toBe(401);
      const post = await call(
        "/inbox/answers",
        { method: "POST", headers: { Authorization: `Bearer ${token}`, Origin: "https://postfach.test" }, body: "" },
        env,
      );
      expect(post.status).toBe(401);
    }
  });

  it("Access headers never grant MCP access", async () => {
    const headers = await ownerHeaders({
      "Content-Type": "application/json",
      "Cf-Access-Authenticated-User-Email": OWNER,
    });
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const noBearer = await call("/mcp", { method: "POST", headers, body });
    expect(noBearer.status).toBe(401);
    expect(noBearer.headers.get("WWW-Authenticate")).toContain("Bearer");
    const badBearer = await call("/mcp", { method: "POST", headers: { ...headers, Authorization: "Bearer not-a-token" }, body });
    expect(badBearer.status).toBe(401);
    // Even an Access JWT passed as a bearer is just an unknown token.
    const jwtBearer = await call("/mcp", { method: "POST", headers: { ...headers, Authorization: `Bearer ${await signJwt()}` }, body });
    expect(jwtBearer.status).toBe(401);
  });
});
