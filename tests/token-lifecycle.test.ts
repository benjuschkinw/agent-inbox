import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { LIFETIMES, boundedIdleTTL } from "../src/grant-lifetime";
import {
  ORIGIN,
  authorizeUrl,
  call,
  connectOAuth,
  connectionIdFor,
  formBody,
  installFetchMock,
  makePkce,
  openConsent,
  rpc,
  submitConsent,
  uniqueLabel,
} from "./helpers";

beforeAll(() => {
  installFetchMock();
});

const DAY = 86400;

// ---------------------------------------------------------------- token endpoint helpers

function post(fields: Record<string, string>, headers: Record<string, string> = {}, envOverrides: Record<string, unknown> = {}) {
  return call(
    "/oauth/token",
    { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers }, body: formBody(fields) },
    envOverrides,
  );
}

const revoke = (token: string, clientId: string, extra: Record<string, string> = {}) => post({ token, client_id: clientId, ...extra });

const refresh = (refreshToken: string, clientId: string, extra: Record<string, string> = {}) =>
  post({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, ...extra });

async function registerConfidentialClient(redirect = "https://conf.example/cb"): Promise<{ clientId: string; clientSecret: string }> {
  const response = await call("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Confidential Client",
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "client_secret_post",
    }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { client_id: string; client_secret: string };
  expect(body.client_secret).toBeTruthy();
  return { clientId: body.client_id, clientSecret: body.client_secret };
}

/** Full code + PKCE flow for a client that authenticates with client_secret_post. */
async function connectConfidential(label: string): Promise<{ token: string; refresh: string; clientId: string; clientSecret: string }> {
  const redirect = "https://conf.example/cb";
  const { clientId, clientSecret } = await registerConfidentialClient(redirect);
  const pkce = await makePkce();
  const page = await openConsent(authorizeUrl(clientId, pkce, redirect));
  expect(page.response.status).toBe(200);
  const approved = await submitConsent(page, { mode: "new", label });
  expect(approved.status).toBe(302);
  const code = new URL(approved.headers.get("Location")!).searchParams.get("code")!;
  const exchanged = await post({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect,
    client_id: clientId,
    client_secret: clientSecret,
    code_verifier: pkce.verifier,
    resource: `${ORIGIN}/mcp`,
  });
  expect(exchanged.status).toBe(200);
  const body = (await exchanged.json()) as { access_token: string; refresh_token: string };
  return { token: body.access_token, refresh: body.refresh_token, clientId, clientSecret };
}

// ---------------------------------------------------------------- the library's grant record

interface GrantRecord {
  createdAt: number;
  expiresAt?: number;
  [key: string]: unknown;
}

async function grantRecord(connectionId: string): Promise<{ key: string; value: GrantRecord }> {
  const { keys } = await env.OAUTH_KV.list({ prefix: `grant:${connectionId}:` });
  expect(keys.length).toBe(1);
  const key = keys[0]!.name;
  return { key, value: (await env.OAUTH_KV.get(key, { type: "json" })) as GrantRecord };
}

/** Rewrites fields of the stored grant, e.g. to pose as a grant that was created months ago. */
async function patchGrant(connectionId: string, patch: Record<string, unknown>): Promise<GrantRecord> {
  const { key, value } = await grantRecord(connectionId);
  const next = { ...value, ...patch };
  await env.OAUTH_KV.put(key, JSON.stringify(next));
  return next as GrantRecord;
}

const grantKeys = async (connectionId: string) => (await env.OAUTH_KV.list({ prefix: `grant:${connectionId}:` })).keys.length;
const tokenKeys = async (connectionId: string) => (await env.OAUTH_KV.list({ prefix: `token:${connectionId}:` })).keys.length;

// ---------------------------------------------------------------- RFC 7009

describe("RFC 7009 token revocation", () => {
  it("advertises the revocation endpoint in the authorization-server metadata", async () => {
    const metadata = (await (await call("/.well-known/oauth-authorization-server")).json()) as Record<string, string>;
    expect(metadata.revocation_endpoint).toBe(`${ORIGIN}/oauth/token`);
    expect(metadata.token_endpoint).toBe(`${ORIGIN}/oauth/token`);
  });

  it("revokes one access token and leaves the grant and the refresh token alive", async () => {
    const label = uniqueLabel("rv-at");
    const { token, refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    expect((await rpc(token, "ping")).status).toBe(200);

    const revoked = await revoke(token, clientId, { token_type_hint: "access_token" });
    expect(revoked.status).toBe(200);
    expect(await revoked.text()).toBe("");

    expect((await rpc(token, "ping")).status).toBe(401);
    expect(await grantKeys(id)).toBe(1);
    const again = await refresh(refreshToken, clientId);
    expect(again.status).toBe(200);
    const fresh = ((await again.json()) as { access_token: string }).access_token;
    expect((await rpc(fresh, "ping")).status).toBe(200);
  });

  it("revokes the whole grant when the refresh token is revoked", async () => {
    const label = uniqueLabel("rv-rt");
    const { token, refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);

    const revoked = await revoke(refreshToken, clientId, { token_type_hint: "refresh_token" });
    expect(revoked.status).toBe(200);

    expect(await grantKeys(id)).toBe(0);
    expect(await tokenKeys(id)).toBe(0);
    expect((await rpc(token, "ping")).status).toBe(401);
    expect((await refresh(refreshToken, clientId)).status).toBe(400);
    // The connection row survives: the agent can authorize again and keep its history.
    expect(await env.DB.prepare("SELECT 1 FROM connections WHERE id = ?1").bind(id).first()).not.toBeNull();
  });

  it("answers 200 for an unknown, malformed or already revoked token", async () => {
    const label = uniqueLabel("rv-unknown");
    const { token, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    for (const unknown of ["not-a-token", `${id}:nosuchgrant:deadbeef`, "a:b:c"]) {
      const response = await revoke(unknown, clientId);
      expect(response.status, unknown).toBe(200);
    }
    expect((await rpc(token, "ping")).status).toBe(200);
    expect(await grantKeys(id)).toBe(1);
    // Revoking twice is not an error either.
    expect((await revoke(token, clientId)).status).toBe(200);
    expect((await revoke(token, clientId)).status).toBe(200);
  });

  it("ignores a revocation by a client the token was not issued to", async () => {
    const label = uniqueLabel("rv-other");
    const { token, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    const other = await registerConfidentialClient("https://other.example/cb");

    // Authenticated, but not this token's client: RFC 7009 §2.1 forbids revoking it.
    const response = await post({ token, client_id: other.clientId, client_secret: other.clientSecret });
    expect(response.status).toBe(200);
    expect((await rpc(token, "ping")).status).toBe(200);
    expect(await grantKeys(id)).toBe(1);
  });

  it("requires client authentication from a confidential client and accepts it from the owner", async () => {
    const label = uniqueLabel("rv-conf");
    const { token, clientId, clientSecret } = await connectConfidential(label);
    const id = await connectionIdFor(label);
    expect((await rpc(token, "ping")).status).toBe(200);

    const noSecret = await post({ token, client_id: clientId });
    expect(noSecret.status).toBe(401);
    expect(((await noSecret.json()) as { error: string }).error).toBe("invalid_client");
    const wrongSecret = await post({ token, client_id: clientId, client_secret: "wrong" });
    expect(wrongSecret.status).toBe(401);
    expect((await rpc(token, "ping")).status).toBe(200);

    // Only the method the client registered is accepted: Basic from a client_secret_post client fails.
    expect((await post({ token }, { Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}` })).status).toBe(401);
    const authenticated = await post({ token, client_id: clientId, client_secret: clientSecret });
    expect(authenticated.status).toBe(200);
    expect((await rpc(token, "ping")).status).toBe(401);
    expect(await grantKeys(id)).toBe(1); // only the access token, the grant stays
  });

  it("refuses an unknown client and a token without any client identification", async () => {
    const label = uniqueLabel("rv-anon");
    const { token } = await connectOAuth(label);
    const anonymous = await post({ token });
    expect(anonymous.status).toBe(401);
    expect(((await anonymous.json()) as { error: string }).error).toBe("invalid_client");
    expect((await post({ token, client_id: "nosuchclient" })).status).toBe(401);
    expect((await rpc(token, "ping")).status).toBe(200);
  });

  it("applies the same body cap and per-IP rate limit as a token request", async () => {
    const big = await call("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `token=${"a".repeat(20 * 1024)}`,
    });
    expect(big.status).toBe(413);

    const keys: string[] = [];
    const deny = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) };
    const limited = await post({ token: "x:y:z", client_id: "c" }, { "CF-Connecting-IP": "203.0.113.9" }, { OAUTH_RATE_LIMITER: deny });
    expect(limited.status).toBe(429);
    expect(keys).toEqual(["/oauth/token:203.0.113.9"]);
  });
});

// ---------------------------------------------------------------- absolute grant lifetime

describe("absolute grant lifetime", () => {
  it("reads the creation time the library really writes: Unix seconds on the grant record", async () => {
    // Pins the one field of the library's record the ceiling depends on. If a future version
    // changed its name or unit, this fails here instead of quietly lifting the ceiling in production.
    const label = uniqueLabel("abs-contract");
    await connectOAuth(label);
    const { value } = await grantRecord(await connectionIdFor(label));
    const now = Math.floor(Date.now() / 1000);
    expect(typeof value.createdAt).toBe("number");
    expect(value.createdAt).toBeGreaterThan(now - 300);
    expect(value.createdAt).toBeLessThanOrEqual(now + 5);
  });

  it("clamps the slid expiry to the horizon of the grant's creation", async () => {
    const label = uniqueLabel("abs-cap");
    const { refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    const createdAt = Math.floor(Date.now() / 1000) - 100 * DAY;
    await patchGrant(id, { createdAt, expiresAt: Math.floor(Date.now() / 1000) + LIFETIMES.refreshIdle });

    const refreshed = await refresh(refreshToken, clientId);
    expect(refreshed.status).toBe(200);
    const body = (await refreshed.json()) as { expires_in: number };
    expect(body.expires_in).toBe(LIFETIMES.accessToken);

    const { value } = await grantRecord(id);
    // Without the ceiling this would be now + 90 days, i.e. 10 days past the horizon. With it the
    // grant ends at the horizon, or a few seconds before it (SETTLE_MARGIN), never after.
    const horizon = createdAt + LIFETIMES.maxGrant;
    expect(value.expiresAt).toBeLessThanOrEqual(horizon);
    expect(value.expiresAt).toBeGreaterThan(horizon - 60);
  });

  it("gives a grant created before the ceiling existed the horizon from its own creation", async () => {
    const label = uniqueLabel("abs-old");
    const { refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    const now = Math.floor(Date.now() / 1000);
    // A production grant from three days ago whose expiry was already slid to the full idle TTL.
    const createdAt = now - 3 * DAY;
    await patchGrant(id, { createdAt, expiresAt: now + LIFETIMES.refreshIdle });

    const refreshed = await refresh(refreshToken, clientId);
    expect(refreshed.status).toBe(200);
    const { value } = await grantRecord(id);
    // 177 days of horizon left, so the full idle TTL still fits: nothing is cut off.
    expect(value.expiresAt).toBeGreaterThanOrEqual(now + LIFETIMES.refreshIdle - 5);
    expect(value.expiresAt).toBeLessThanOrEqual(createdAt + LIFETIMES.maxGrant);
    const token = ((await refreshed.json()) as { access_token: string }).access_token;
    expect((await rpc(token, "ping")).status).toBe(200);
  });

  it("refuses and revokes a grant that is past the horizon, even with a future expiry", async () => {
    const label = uniqueLabel("abs-dead");
    const { token, refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    const now = Math.floor(Date.now() / 1000);
    await patchGrant(id, { createdAt: now - 200 * DAY, expiresAt: now + LIFETIMES.refreshIdle });

    const refused = await refresh(refreshToken, clientId);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe("invalid_grant");
    expect(await grantKeys(id)).toBe(0);
    expect(await tokenKeys(id)).toBe(0);
    expect((await rpc(token, "ping")).status).toBe(401);
    expect((await refresh(refreshToken, clientId)).status).toBe(400);
  });

  it("keeps the last access token inside the horizon and ends the grant at it", async () => {
    const label = uniqueLabel("abs-edge");
    const { refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    const now = Math.floor(Date.now() / 1000);
    await patchGrant(id, { createdAt: now - (LIFETIMES.maxGrant - 1800), expiresAt: now + LIFETIMES.refreshIdle });

    const refreshed = await refresh(refreshToken, clientId);
    expect(refreshed.status).toBe(200);
    const body = (await refreshed.json()) as { expires_in: number; refresh_token: string };
    expect(body.expires_in).toBeLessThanOrEqual(1800); // never valid past the horizon
    expect(body.expires_in).toBeGreaterThan(0);

    // Inside the last minute nothing can be issued any more: the grant ends instead.
    await patchGrant(id, { createdAt: now - (LIFETIMES.maxGrant - 30) });
    const refused = await refresh(body.refresh_token, clientId);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe("invalid_grant");
    expect(await grantKeys(id)).toBe(0);
  });

  it("ends a grant whose record carries no usable creation time", async () => {
    const label = uniqueLabel("abs-nocreate");
    const { refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    await patchGrant(id, { createdAt: "not a number" });
    const refused = await refresh(refreshToken, clientId);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe("invalid_grant");
    expect(await grantKeys(id)).toBe(0);
  });

  it("re-authorizing through Access starts a new horizon and keeps the connection's history", async () => {
    const label = uniqueLabel("abs-again");
    const { refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    const now = Math.floor(Date.now() / 1000);
    await patchGrant(id, { createdAt: now - 200 * DAY, expiresAt: now + LIFETIMES.refreshIdle });
    expect((await refresh(refreshToken, clientId)).status).toBe(400);

    const again = await connectOAuth("ignored-label", "Same Agent Again", { mode: "attach", attach: id });
    expect((await rpc(again.token, "ping")).status).toBe(200);
    const { value } = await grantRecord(id);
    expect(value.createdAt).toBeGreaterThanOrEqual(now);
    expect((await refresh(again.refresh, again.clientId)).status).toBe(200);
  });

  it("fails closed and retryable when the grant record cannot be read", async () => {
    const kv = {
      get: async () => {
        throw new Error("kv down");
      },
    } as unknown as KVNamespace;
    await expect(boundedIdleTTL({ kv, userId: "oauth-x", grantId: "g", idleTTL: LIFETIMES.refreshIdle })).rejects.toMatchObject({
      code: "temporarily_unavailable",
      statusCode: 503,
    });
  });

  it("never lets the horizon move when the read itself takes time", async () => {
    const label = uniqueLabel("abs-slow");
    const { refresh: refreshToken, clientId } = await connectOAuth(label);
    const id = await connectionIdFor(label);
    const base = Math.floor(Date.now() / 1000);
    const createdAt = base - (LIFETIMES.maxGrant - 3600); // one hour of horizon left
    await patchGrant(id, { createdAt, expiresAt: base + LIFETIMES.refreshIdle });

    // Every read of the grant record costs seven seconds of wall clock — deliberately more than
    // SETTLE_MARGIN, so measuring the budget before the read again would overshoot and fail here.
    // The grant must still end at its horizon, not one read later.
    let offset = 0;
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset * 1000);
    const slow = new Proxy(env.OAUTH_KV, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (prop === "get") {
          return async (key: string, options?: unknown) => {
            if (typeof key === "string" && key.startsWith("grant:")) offset += 7;
            return (target.get as (k: string, o?: unknown) => Promise<unknown>)(key, options);
          };
        }
        return typeof value === "function" ? (value as Function).bind(target) : value;
      },
    });
    try {
      const refreshed = await call(
        "/oauth/token",
        { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: formBody({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }) },
        { OAUTH_KV: slow },
      );
      expect(refreshed.status).toBe(200);
      expect(offset).toBeGreaterThanOrEqual(14); // the library's read plus ours
    } finally {
      clock.mockRestore();
    }
    const { value } = await grantRecord(id);
    expect(value.expiresAt).toBeLessThanOrEqual(createdAt + LIFETIMES.maxGrant);
  });

  it("clamps, never extends, and never returns a TTL below the KV minimum", async () => {
    const createdAt = 1_000_000;
    const kv = { get: async () => ({ createdAt }) } as unknown as KVNamespace;
    const at = (seconds: number) => ({ kv, userId: "oauth-x", grantId: "g", idleTTL: LIFETIMES.refreshIdle, now: seconds * 1000 });
    const margin = 5; // SETTLE_MARGIN: the library anchors the expiry to its own later clock read
    expect(await boundedIdleTTL(at(createdAt + 1))).toBe(LIFETIMES.refreshIdle);
    expect(await boundedIdleTTL(at(createdAt + 100 * DAY))).toBe(LIFETIMES.maxGrant - 100 * DAY - margin);
    expect(await boundedIdleTTL(at(createdAt + LIFETIMES.maxGrant - 60 - margin))).toBe(60);
    await expect(boundedIdleTTL(at(createdAt + LIFETIMES.maxGrant - 59 - margin))).rejects.toMatchObject({ code: "invalid_grant" });
    await expect(boundedIdleTTL(at(createdAt + LIFETIMES.maxGrant + DAY))).rejects.toMatchObject({ code: "invalid_grant" });
    // A missing record is treated as gone, not as a fresh grant.
    const empty = { get: async () => null } as unknown as KVNamespace;
    await expect(
      boundedIdleTTL({ kv: empty, userId: "oauth-x", grantId: "g", idleTTL: LIFETIMES.refreshIdle }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    // A creation time in the future (e.g. milliseconds instead of seconds) must not lift the ceiling.
    const future = { get: async () => ({ createdAt: Date.now() }) } as unknown as KVNamespace;
    await expect(
      boundedIdleTTL({ kv: future, userId: "oauth-x", grantId: "g", idleTTL: LIFETIMES.refreshIdle }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    const skewed = { get: async () => ({ createdAt: Math.floor(Date.now() / 1000) + 60 }) } as unknown as KVNamespace;
    expect(await boundedIdleTTL({ kv: skewed, userId: "oauth-x", grantId: "g", idleTTL: LIFETIMES.refreshIdle })).toBe(LIFETIMES.refreshIdle);
  });
});

// ---------------------------------------------------------------- refresh token rotation

describe("refresh token rotation", () => {
  it("rotates on every refresh and keeps exactly the token just used valid as a grace generation", async () => {
    const label = uniqueLabel("rot");
    const { refresh: r0, clientId } = await connectOAuth(label);

    const first = await refresh(r0, clientId);
    expect(first.status).toBe(200);
    const r1 = ((await first.json()) as { refresh_token: string }).refresh_token;
    expect(r1).not.toBe(r0);

    // A client that retries with the token it already used (lost response) still gets through.
    const retry = await refresh(r0, clientId);
    expect(retry.status).toBe(200);
    const r2 = ((await retry.json()) as { refresh_token: string }).refresh_token;
    expect(r2).not.toBe(r1);

    // r1 was never used, so the retry replaced it: only the current token and the one just used work.
    const stale = await refresh(r1, clientId);
    expect(stale.status).toBe(400);
    expect(((await stale.json()) as { error: string }).error).toBe("invalid_grant");
    expect((await refresh(r2, clientId)).status).toBe(200);
  });

  it("does not let another client use a refresh token", async () => {
    const label = uniqueLabel("rot-client");
    const { refresh: refreshToken } = await connectOAuth(label);
    const other = await registerConfidentialClient("https://other2.example/cb");
    const response = await post({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: other.clientId,
      client_secret: other.clientSecret,
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("invalid_grant");
  });
});
