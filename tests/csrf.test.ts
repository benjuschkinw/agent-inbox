import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import {
  ORIGIN,
  authorizeUrl,
  call,
  cookieHeader,
  csrfSession,
  formBody,
  installFetchMock,
  makePkce,
  makeStaticToken,
  openConsent,
  ownerHeaders,
  postAnswer,
  registerClient,
  staticEnv,
  submitConsent,
  tool,
  uniqueLabel,
} from "./helpers";

beforeAll(() => {
  installFetchMock();
});

async function openItem() {
  const t = await makeStaticToken();
  const created = await tool(t.token, "ask", { question: "CSRF?", context: "c" }, staticEnv(t));
  return { t, id: created.data.id as string };
}

async function answerStatus(id: string) {
  return (await env.DB.prepare("SELECT status FROM items WHERE id = ?1").bind(id).first<{ status: string }>())!.status;
}

describe("CSRF: inbox answer form", () => {
  it("accepts a request with matching Origin and token", async () => {
    const { id } = await openItem();
    expect((await postAnswer(id, { text: "ok" })).status).toBe(303);
  });

  it("rejects a missing, null, foreign or look-alike Origin", async () => {
    const { id } = await openItem();
    for (const origin of [null, "null", "https://evil.example", `${ORIGIN}.evil.example`, "http://postfach.test"]) {
      const response = await postAnswer(id, { text: "x" }, undefined, { origin });
      expect(response.status, String(origin)).toBe(403);
    }
    expect(await answerStatus(id)).toBe("open");
  });

  it("rejects a missing or mismatched token, or a missing cookie", async () => {
    const { id } = await openItem();
    const session = await csrfSession();
    expect((await postAnswer(id, { text: "x", csrf: "" }, session)).status).toBe(403);
    expect((await postAnswer(id, { text: "x", csrf: "A".repeat(43) }, session)).status).toBe(403);
    expect((await postAnswer(id, { text: "x" }, { ...session, cookies: {} })).status).toBe(403);
    const other = await csrfSession();
    expect((await postAnswer(id, { text: "x", csrf: other.csrf }, { ...session, cookies: { "__Host-pf-csrf": "B".repeat(43) } })).status).toBe(403);
    expect(await answerStatus(id)).toBe("open");
  });

  it("rejects a cross-site fetch even with valid Origin and token", async () => {
    const { id } = await openItem();
    const response = await postAnswer(id, { text: "x" }, undefined, { headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(response.status).toBe(403);
    expect(await answerStatus(id)).toBe("open");
  });

  it("is checked after Access: an unauthenticated forged POST gets 401", async () => {
    const { id } = await openItem();
    const response = await call("/inbox/answers", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN },
      body: formBody({ id, text: "x" }),
    });
    expect(response.status).toBe(401);
  });

  it("sets a hardened CSRF cookie and reuses a valid one", async () => {
    const first = await call("/inbox", { headers: await ownerHeaders() });
    const setCookie = first.headers.getSetCookie().find((c) => c.startsWith("__Host-pf-csrf="))!;
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).not.toMatch(/Domain=/);
    const value = setCookie.split(";")[0]!;
    const second = await call("/inbox", { headers: { ...(await ownerHeaders()), Cookie: value } });
    expect(second.headers.getSetCookie().some((c) => c.startsWith("__Host-pf-csrf="))).toBe(false);
  });
});

describe("CSRF: OAuth consent form", () => {
  async function page() {
    return openConsent(authorizeUrl(await registerClient("Csrf Client"), await makePkce()));
  }

  it("rejects bad Origin or token and does not consume the handle", async () => {
    const p = await page();
    const label = uniqueLabel("csrf");
    for (const origin of [null, "https://evil.example"]) {
      expect((await submitConsent(p, { label }, { origin })).status).toBe(403);
    }
    expect((await submitConsent(p, { label }, { csrf: "C".repeat(43) })).status).toBe(403);
    expect((await submitConsent(p, { label }, { csrf: "" })).status).toBe(403);
    const response = await call("/authorize", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: ORIGIN,
        Cookie: cookieHeader({ ...p.cookies, "__Host-pf-csrf": "D".repeat(43) }),
        ...(await ownerHeaders()),
      },
      body: formBody({ handle: p.handle, csrf: p.csrf, decision: "approve", label }),
    });
    expect(response.status).toBe(403);
    // Handle still usable by the legitimate form.
    expect((await submitConsent(p, { label })).status).toBe(302);
  });

  it("also protects the deny path", async () => {
    const p = await page();
    expect((await submitConsent(p, { decision: "deny" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await submitConsent(p, { decision: "deny" })).status).toBe(302);
  });
});
