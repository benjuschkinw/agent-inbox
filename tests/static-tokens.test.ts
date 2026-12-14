import { beforeAll, describe, expect, it } from "vitest";
import { call, installFetchMock, makeStaticToken, rpc, staticEnv, tool } from "./helpers";
import { parseStaticTokens } from "../src/config";

beforeAll(() => {
  installFetchMock();
});

const ping = async (token: string, env: Record<string, unknown>) => (await rpc(token, "ping", undefined, env)).status;

describe("static bearer tokens (CLI agents)", () => {
  it("provisions the optional bridge separately without aliasing existing credentials", async () => {
    const device = await makeStaticToken();
    const existing = await makeStaticToken();
    const binding = { BRIDGE_TOKEN_HASH: device.hash };
    const env = { ...staticEnv(existing), ...binding };
    expect(await ping(device.token, binding)).toBe(200);
    expect(await ping(device.token, env)).toBe(200);
    expect(await ping(existing.token, env)).toBe(200);
    expect(await ping(device.token, staticEnv(existing))).toBe(401);
    for (const bad of [existing.hash, "0".repeat(64), "bad"]) {
      expect(await ping(existing.token, { ...env, BRIDGE_TOKEN_HASH: bad })).toBe(401);
    }
    expect(await ping(device.token, { ...binding, ...staticEnv({ ...existing, label: "inbox-bridge" }) })).toBe(401);
    expect(await ping(device.token, { ...binding, STATIC_TOKEN_HASHES: "invalid" })).toBe(401);
  });

  it("accepts a configured token and binds it to its label", async () => {
    const a = await makeStaticToken();
    const b = await makeStaticToken();
    const env = staticEnv(a, b);
    expect(await ping(a.token, env)).toBe(200);
    expect(await ping(b.token, env)).toBe(200);
    const id = (await tool(a.token, "ask", { question: "q", context: "c" }, env)).data.id;
    expect((await tool(b.token, "check_answers", {}, env)).data.open).toEqual([]);
    expect((await tool(b.token, "withdraw", { id }, env)).text).toBe("No such item.");
    expect((await tool(a.token, "check_answers", {}, env)).data.open).toHaveLength(1);
  });

  it("rejects wrong, empty, truncated, extended and hash-as-token credentials", async () => {
    const a = await makeStaticToken();
    const env = staticEnv(a);
    for (const bad of ["", "x", "not-a-configured-token-at-all-0123456789", a.token.slice(0, -1), `${a.token}x`, a.hash, a.token.toUpperCase()]) {
      expect(await ping(bad, env), JSON.stringify(bad)).toBe(401);
    }
    const noHeader = await call("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, env);
    expect(noHeader.status).toBe(401);
    const basic = await call("/mcp", { method: "POST", headers: { Authorization: `Basic ${a.token}`, "Content-Type": "application/json" }, body: "{}" }, env);
    expect(basic.status).toBe(401);
  });

  it("is disabled when no mapping is configured", async () => {
    const a = await makeStaticToken();
    expect(await ping(a.token, {})).toBe(401);
    expect(await ping(a.token, { STATIC_TOKEN_HASHES: "" })).toBe(401);
  });

  it("fails closed on invalid configuration: nothing is accepted, not even the valid entries", async () => {
    const good = await makeStaticToken();
    const other = await makeStaticToken();
    const bad: Record<string, string> = {
      "short hash": JSON.stringify({ [good.label]: good.hash, [other.label]: "abc123" }),
      "uppercase hash": JSON.stringify({ [good.label]: good.hash.toUpperCase() }),
      "long hash": JSON.stringify({ [good.label]: `${good.hash}00` }),
      "placeholder hash": JSON.stringify({ [good.label]: "0".repeat(64) }),
      "duplicate hash": JSON.stringify({ [good.label]: good.hash, [other.label]: good.hash }),
      "duplicate label": `{"${good.label}":"${good.hash}","${good.label}":"${other.hash}"}`,
      "bad label": JSON.stringify({ [good.label]: good.hash, "Bad Label": other.hash }),
      "non-string": JSON.stringify({ [good.label]: 123 }),
      array: JSON.stringify([good.hash]),
      "not json": "label:hash",
      empty: "{}",
    };
    for (const [name, raw] of Object.entries(bad)) {
      const env = { STATIC_TOKEN_HASHES: raw };
      expect(parseStaticTokens(raw).status, name).toBe("invalid");
      expect(await ping(good.token, env), name).toBe(401);
      expect(await ping(other.token, env), name).toBe(401);
    }
  });

  it("static tokens do not break OAuth-issued tokens and vice versa", async () => {
    const a = await makeStaticToken();
    // Invalid static config must not affect the rest of the service.
    const env = { STATIC_TOKEN_HASHES: "garbage" };
    expect((await call("/.well-known/oauth-protected-resource/mcp", {}, env)).status).toBe(200);
    expect(await ping(a.token, env)).toBe(401);
  });
});
