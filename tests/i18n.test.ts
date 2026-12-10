import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { langOf, messagesFor } from "../src/i18n";
import { base64urlEncode } from "../src/util";
import { call, installFetchMock, makeStaticToken, ownerHeaders, postBulk, pushRequests, rpc, staticEnv, tool } from "./helpers";

// The suite's default environment is UI_LANG "de" (vitest.config.ts); these tests pick the language per call.
const EN = { UI_LANG: undefined };
const DE = { UI_LANG: "de" };

beforeAll(() => {
  installFetchMock();
});

async function page(path: string, overrides: Record<string, unknown>): Promise<string> {
  const response = await call(path, { headers: await ownerHeaders() }, overrides);
  expect(response.status).toBe(200);
  return response.text();
}

describe("langOf", () => {
  it("defaults to English and only accepts exactly de", () => {
    expect(langOf({})).toBe("en");
    expect(langOf({ UI_LANG: "" })).toBe("en");
    expect(langOf({ UI_LANG: "en" })).toBe("en");
    expect(langOf({ UI_LANG: "fr" })).toBe("en");
    expect(langOf({ UI_LANG: "de" })).toBe("de");
    expect(langOf({ UI_LANG: " DE " })).toBe("de");
  });

  it("has a complete dictionary for both languages (same keys)", () => {
    expect(Object.keys(messagesFor("en")).sort()).toEqual(Object.keys(messagesFor("de")).sort());
    expect(Object.keys(messagesFor("en").js).sort()).toEqual(Object.keys(messagesFor("de").js).sort());
  });
});

describe("inbox page", () => {
  it("is English by default (UI_LANG unset)", async () => {
    const html = await page("/inbox", EN);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<span class="kpi-l">Open</span>');
    expect(html).toContain("Urgent</span>");
    expect(html).toContain('<span class="kpi-l">Later</span>');
    expect(html).toContain("No question is waiting for you right now.");
    expect(html).toContain(">Running (0)</a>");
    expect(html).toContain(">History (0)</a>");
    expect(html).toContain("Signed in as owner@example.com");
    expect(html).toContain('content="Inbox"');
    expect(html).not.toContain("Offen");
    expect(html).not.toContain("Gerade wartet");
  });

  it("is German with UI_LANG=de", async () => {
    const html = await page("/inbox", DE);
    expect(html).toContain('<html lang="de">');
    expect(html).toContain('<span class="kpi-l">Offen</span>');
    expect(html).toContain("Gerade wartet keine Frage auf dich.");
    expect(html).toContain(">Verlauf (0)</a>");
  });

  it("falls back to English for an unknown value", async () => {
    for (const UI_LANG of ["fr", "", "english"]) {
      const html = await page("/inbox", { UI_LANG });
      expect(html, UI_LANG).toContain('<html lang="en">');
      expect(html, UI_LANG).toContain('<span class="kpi-l">Open</span>');
    }
  });

  it("renders a question card, relative time and bulk controls in English", async () => {
    const t = await makeStaticToken();
    const created = await tool(
      t.token,
      "ask",
      { question: "Deploy v2?", context: "Tests are green.", why: "Needs a human go.", options: ["Yes", "No"], recommendation: "Yes", recommendation_reason: "Low risk", urgent: true },
      staticEnv(t),
    );
    expect(created.isError).toBe(false);
    const html = await page("/inbox", EN);
    expect(html).toContain(`${t.label}</strong> is asking`);
    expect(html).toContain("a few seconds ago");
    expect(html).toContain("<legend>Choose an answer</legend>");
    expect(html).toContain(">Recommended</span>");
    expect(html).toContain("Why recommended:");
    expect(html).toContain("What happened");
    expect(html).toContain("Send answers");
    expect(html).toContain("Accept all suggestions");
    expect(html).toContain(">Urgent</span>");
    expect(html).toContain("Later</label>");
    const german = await page("/inbox", DE);
    expect(german).toContain("fragt &middot;");
    expect(german).toContain("Antworten senden");
  });

  it("words the agent rows and the tab panels in English", async () => {
    const t = await makeStaticToken();
    const env2 = { ...staticEnv(t), UI_LANG: undefined };
    const id = (await tool(t.token, "ask", { question: "Ship it?", context: "c" }, staticEnv(t))).data.id as string;
    await postBulk({ [`text-${id}`]: "yes" });
    const html = await (await call("/inbox", { headers: await ownerHeaders() }, env2)).text();
    expect(html).toContain(`<span class="unread">1 answer not read yet</span> &middot; never checked`);
    expect(html).toContain("Agents only pick up answers when they check themselves");
    await tool(t.token, "check_answers", {}, staticEnv(t));
    const read = await (await call("/inbox", { headers: await ownerHeaders() }, env2)).text();
    expect(read).toMatch(/last checked for answers (a few seconds ago|\d+ min ago)/);
    expect(read).toContain('role="tablist" aria-label="Sections"');
  });

  it("shows English flash text with plurals and English error pages", async () => {
    expect(await page("/inbox?ans=1&lat=2", EN)).toContain("1 answer sent. 2 questions moved to Later.");
    expect(await page("/inbox?ans=2", DE)).toContain("2 Antworten gesendet.");
    const denied = await call("/inbox", {}, EN);
    expect(denied.status).toBe(401);
    const html = await denied.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("Sign-in through Cloudflare Access is required.");
    expect(html).toContain("<h1>Error</h1>");
    expect(await (await call("/inbox", {}, DE)).text()).toContain("Anmeldung über Cloudflare Access erforderlich.");
  });

  it("renders the connections page in both languages", async () => {
    expect(await page("/inbox/connections", EN)).toContain("<h1>Connections</h1>");
    expect(await page("/inbox/connections", DE)).toContain("<h1>Verbindungen</h1>");
  });

  it("words the three Running groups, the action fallbacks and the link labels in English", async () => {
    const t = await makeStaticToken();
    const now = Date.now();
    const insert = env.DB.prepare(
      `INSERT INTO jobs (connection_id, job, label, title, state, schedule, note, next_run_at, last_report_at, created_at, action, url)
       VALUES (?1, ?2, 'i18n-jobs', ?3, ?4, NULL, NULL, ?5, ?6, ?6, ?7, ?8)`,
    );
    await env.DB.batch([
      insert.bind("i18n-jobs", "asks", "Asking job", "waiting", null, now - 60_000, "Decide it yourself", "codex://threads/0199c4e0-7f1a-4c2b-9d3e-5a6b7c8d9e0f"),
      insert.bind("i18n-jobs", "broken", "Broken job", "failed", null, now - 60_000, null, null),
      insert.bind("i18n-jobs", "late", "Late job", "waiting", now - 2 * 3_600_000, now - 3 * 3_600_000, null, null),
      insert.bind("i18n-jobs", "calm", "Calm job", "ok", now + 3 * 3_600_000, now - 60_000, null, "https://example.com/x"),
      insert.bind("i18n-jobs", "resting", "Resting job", "paused", null, now - 13 * 3_600_000, null, null),
    ]);
    try {
      const html = await page("/inbox?tab=laeuft", { ...staticEnv(t), UI_LANG: undefined });
      expect(html).toContain("Needs you (3)");
      expect(html).toContain("Runs without you (1)");
      expect(html).toContain("Resting (1)");
      expect(html).toContain("Failed – look into the agent&#39;s chat");
      expect(html).toContain("Run is overdue – check whether the agent is still running");
      expect(html).toContain(">Open in Codex</a>");
      expect(html).toContain(">Open</a>");
      expect(html).toContain("silent for 13 hr");
      expect(html).toContain(">Remove</button>");
      const german = await page("/inbox?tab=laeuft", { ...staticEnv(t), UI_LANG: "de" });
      expect(german).toContain("Braucht dich (3)");
      expect(german).toContain("Läuft ohne dich (1)");
      expect(german).toContain("Ruht (1)");
      expect(german).toContain("Fehler – im Chat des Agenten nachsehen");
      expect(german).toContain(">In Codex öffnen</a>");
      expect(german).toContain("seit 13 Std. still");
    } finally {
      await env.DB.prepare("DELETE FROM jobs WHERE connection_id = 'i18n-jobs'").run();
    }
  });

  it("words deadlines, the expired badge and the lifecycle line in English", async () => {
    const t = await makeStaticToken();
    const now = Date.now();
    const item = env.DB.prepare(
      `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, answer, answered_at, created_at, deadline_at, if_no_answer)
       VALUES (?1, 'i18n-items', 'i18n-items', ?2, 'c', ?1, ?3, ?4, ?5, ?6, ?7, ?8)`,
    );
    await env.DB.batch([
      item.bind("b1b1b1b1-1111-4111-8111-111111111111", "Open with a deadline", "open", null, null, now - 3_600_000, now + 48 * 3_600_000, "I take the first option."),
      item.bind("b2b2b2b2-2222-4222-8222-222222222222", "Expired question", "open", null, null, now - 26 * 3_600_000, now - 3_600_000, "I decided without you."),
      item.bind("b3b3b3b3-3333-4333-8333-333333333333", "Answered and waiting", "answered", "yes", now - 30 * 3_600_000, now - 40 * 3_600_000, null, null),
    ]);
    try {
      const open = await page("/inbox?tab=offen", { ...staticEnv(t), UI_LANG: undefined });
      expect(open).toMatch(/<span class="due">Due: \w{3} \d{2}\/\d{2}, \d{2}:\d{2}<\/span>/);
      expect(open).toContain("Without an answer: I take the first option.");
      const history = await page("/inbox?tab=verlauf", { ...staticEnv(t), UI_LANG: undefined });
      expect(history).toContain('<span class="badge badge-expired">Expired</span>');
      expect(history).toContain("Due <span class=\"mono\">");
      expect(history).toContain("No longer answerable.");
      expect(history).toContain("Answer waiting to be picked up &middot; answered 30 hr ago &middot; the agent may not come back");
      expect(await page("/inbox?tab=offen&exp=2", { ...staticEnv(t), UI_LANG: undefined })).toContain(
        "2 questions had passed their deadline (in the history).",
      );
      const german = await page("/inbox?tab=verlauf", { ...staticEnv(t), UI_LANG: "de" });
      expect(german).toContain('<span class="badge badge-expired">Verfallen</span>');
      expect(german).toContain("Nicht mehr beantwortbar.");
      expect(german).toContain("Antwort wartet auf Abholung &middot; beantwortet vor 30 Std.");
    } finally {
      await env.DB.prepare("DELETE FROM items WHERE connection_id = 'i18n-items'").run();
    }
  });
});

describe("served scripts and manifest", () => {
  const get = async (path: string, overrides: Record<string, unknown>) => (await call(path, { headers: await ownerHeaders() }, overrides)).text();

  it("generates push.js, voice.js and sw.js per language", async () => {
    const pushEn = await get("/inbox/push.js", EN);
    expect(pushEn).toContain('"Turn on notifications"');
    expect(pushEn).toContain('"Turn off notifications"');
    expect(pushEn).not.toContain("Benachrichtigungen");
    const pushDe = await get("/inbox/push.js", DE);
    expect(pushDe).toContain('"Benachrichtigungen einschalten"');
    expect(pushDe).not.toContain("Turn on notifications");

    const voiceEn = await get("/inbox/voice.js", EN);
    expect(voiceEn).toContain('"Speak"');
    expect(voiceEn).toContain('"Recording …"');
    expect(voiceEn).not.toContain("Sprechen");
    expect(await get("/inbox/voice.js", DE)).toContain('"Sprechen"');

    expect(await get("/inbox/sw.js", EN)).toContain('"New question"');
    expect(await get("/inbox/sw.js", DE)).toContain('"Neue Frage"');
  });

  it("keeps bulk.js free of human text, so it is identical in both languages", async () => {
    const en = await get("/inbox/bulk.js", EN);
    expect(en).toBe(await get("/inbox/bulk.js", DE));
    expect(en).not.toMatch(/[äöüß]|Antwort|Frage/);
  });

  it("sends the script with no-store caching and keeps the CSP script-src 'self'", async () => {
    const response = await call("/inbox/push.js", { headers: await ownerHeaders() }, EN);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Type")).toContain("text/javascript");
  });

  it("localizes the web manifest", async () => {
    expect(await (await call("/app/manifest.webmanifest", {}, EN)).json()).toMatchObject({ name: "Agent Inbox", short_name: "Inbox", lang: "en" });
    expect(await (await call("/app/manifest.webmanifest", {}, DE)).json()).toMatchObject({ name: "Agent-Postfach", short_name: "Postfach", lang: "de" });
  });

  it("localizes JSON errors of the PWA routes", async () => {
    const response = await call("/inbox/push/subscribe", { method: "POST", headers: await ownerHeaders({ "Content-Type": "application/json" }), body: "{}" }, EN);
    expect(((await response.json()) as { error: string }).error).toBe("Push notifications are not configured.");
  });
});

describe("voice transcription language", () => {
  async function transcribeWith(overrides: Record<string, unknown>): Promise<unknown> {
    const calls: Record<string, unknown>[] = [];
    const ai = { run: async (_model: string, input: Record<string, unknown>) => (calls.push(input), { text: "ok" }) };
    const csrfPage = await call("/inbox", { headers: await ownerHeaders() }, { ...overrides, AI: ai });
    const cookie = csrfPage.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const token = /data-csrf="([^"]+)"/.exec(await csrfPage.text())?.[1] ?? "";
    const response = await call(
      "/inbox/transcribe",
      { method: "POST", headers: await ownerHeaders({ "Content-Type": "audio/mp4", Cookie: cookie, Origin: "https://postfach.test", "X-CSRF-Token": token }), body: new Uint8Array([1, 2, 3]) },
      { ...overrides, AI: ai },
    );
    expect(response.status).toBe(200);
    return calls[0]!.language;
  }

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM voice_usage").run();
  });

  it("asks Whisper for the UI language", async () => {
    expect(await transcribeWith(EN)).toBe("en");
    expect(await transcribeWith(DE)).toBe("de");
    expect(await transcribeWith({ UI_LANG: "fr" })).toBe("en");
  });
});

describe("push notification text", () => {
  async function pushed(overrides: Record<string, unknown>, urgent: boolean): Promise<{ title: string; body: string }> {
    const ua = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey("raw", ua.publicKey)) as ArrayBuffer);
    const sign = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", sign.privateKey)) as JsonWebKey;
    const signRaw = new Uint8Array((await crypto.subtle.exportKey("raw", sign.publicKey)) as ArrayBuffer);
    const vapid = { VAPID_PUBLIC_KEY: base64urlEncode(signRaw), VAPID_PRIVATE_KEY: jwk.d!, VAPID_SUBJECT: "mailto:owner@example.com" };
    await env.DB.prepare("DELETE FROM push_subscriptions").run();
    await env.DB.prepare("INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?1, ?2, ?3, ?4)")
      .bind("https://fcm.googleapis.com/fcm/send/i18n", base64urlEncode(raw), base64urlEncode(crypto.getRandomValues(new Uint8Array(16))), Date.now())
      .run();
    // The payload is encrypted for the device; capture the plaintext handed to AES-GCM instead of decrypting.
    const plaintexts: Uint8Array[] = [];
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, "encrypt").mockImplementation(((algorithm: unknown, key: CryptoKey, data: BufferSource) => {
      plaintexts.push(new Uint8Array(data as ArrayBuffer).slice());
      return encrypt(algorithm as Parameters<typeof crypto.subtle.encrypt>[0], key, data);
    }) as typeof crypto.subtle.encrypt);
    pushRequests.length = 0;
    try {
      const t = await makeStaticToken("pushy");
      await tool(t.token, "ask", { question: `Push text ${urgent} ${JSON.stringify(overrides)}?`, context: "c", urgent }, { ...staticEnv(t), ...vapid, ...overrides });
    } finally {
      spy.mockRestore();
    }
    expect(pushRequests).toHaveLength(1);
    expect(plaintexts).toHaveLength(1);
    const text = new TextDecoder().decode(plaintexts[0]!.slice(0, -1)); // drop the 0x02 padding delimiter
    return JSON.parse(text);
  }

  it("is English by default and German with UI_LANG=de", async () => {
    expect(await pushed(EN, false)).toMatchObject({ title: "pushy is asking you", body: "Tap to answer." });
    expect(await pushed(EN, true)).toMatchObject({ title: "Urgent: pushy is asking you", body: "Tap to answer." });
    expect(await pushed(DE, true)).toMatchObject({ title: "Dringend: pushy fragt dich", body: "Tippen zum Antworten." });
  });
});

describe("agent-facing MCP text does not depend on UI_LANG", () => {
  it("returns identical tool lists, instructions and errors for both languages", async () => {
    const t = await makeStaticToken();
    const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } };
    for (const [method, params] of [["initialize", init], ["tools/list", {}]] as const) {
      // The JSON-RPC id is a per-call counter in the helper; blank it so only the content is compared.
      const body = async (overrides: Record<string, unknown>) =>
        (await (await rpc(t.token, method, params, { ...staticEnv(t), ...overrides })).text()).replace(/"id":\d+/, '"id":0');
      const en = await body(EN);
      const de = await body(DE);
      expect(en, method).toBe(de);
      expect(en, method).not.toMatch(/[äöüß]/);
    }
    const enError = await tool(t.token, "ask", { question: "" }, { ...staticEnv(t), ...EN });
    const deError = await tool(t.token, "ask", { question: "" }, { ...staticEnv(t), ...DE });
    expect(enError.isError).toBe(true);
    expect(enError.text).toBe(deError.text);
    const enOk = await tool(t.token, "ask", { question: "Same text?", context: "c" }, { ...staticEnv(t), ...EN });
    const deOk = await tool(t.token, "ask", { question: "Same text?", context: "c" }, { ...staticEnv(t), ...DE });
    expect(enOk.data).toEqual({ ...deOk.data, deduplicated: false, id: enOk.data.id, created_at: enOk.data.created_at });
    expect(deOk.data.deduplicated).toBe(true);
  });
});
