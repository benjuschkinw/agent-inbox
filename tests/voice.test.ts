import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { MAX_VOICE_PER_DAY } from "../src/pwa";
import { ORIGIN, call, cookieHeader, csrfSession, inboxPage, installFetchMock, ownerHeaders } from "./helpers";

beforeAll(() => {
  installFetchMock();
});

type Session = Awaited<ReturnType<typeof csrfSession>>;
type AiEnv = Record<string, unknown>;

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM voice_usage").run();
});

const today = () => new Date().toISOString().slice(0, 10);
async function usage(): Promise<number> {
  return (await env.DB.prepare("SELECT count FROM voice_usage WHERE day = ?1").bind(today()).first<{ count: number }>())?.count ?? 0;
}

const AUDIO =new Uint8Array([1, 2, 3, 4, 5]);

function mockAi(result: unknown = { text: " Hallo Welt " }) {
  const calls: { model: string; input: Record<string, unknown> }[] = [];
  const ai = {
    run: async (model: string, input: Record<string, unknown>) => {
      calls.push({ model, input });
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { ai, calls };
}

async function post(
  s: Session,
  env: AiEnv,
  overrides: { access?: boolean; origin?: string | null; csrf?: string | null; type?: string; body?: BodyInit } = {},
) {
  const headers: Record<string, string> = {
    "Content-Type": overrides.type ?? "audio/mp4",
    Cookie: cookieHeader(s.cookies),
    ...(overrides.access === false ? {} : await ownerHeaders()),
  };
  if (overrides.origin !== null) headers.Origin = overrides.origin ?? ORIGIN;
  if (overrides.csrf !== null) headers["X-CSRF-Token"] = overrides.csrf ?? s.csrf;
  return call("/inbox/transcribe", { method: "POST", headers, body: overrides.body ?? AUDIO }, env);
}

describe("POST /inbox/transcribe", () => {
  it("returns the trimmed transcript and asks Whisper for German with base64 audio", async () => {
    const s = await csrfSession();
    const { ai, calls } = mockAi();
    const response = await post(s, { AI: ai });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Hallo Welt" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe("@cf/openai/whisper-large-v3-turbo");
    expect(calls[0]!.input).toEqual({ audio: btoa(String.fromCharCode(...AUDIO)), language: "de" });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("accepts audio/webm with codec parameters", async () => {
    const s = await csrfSession();
    expect((await post(s, { AI: mockAi().ai }, { type: "audio/webm;codecs=opus" })).status).toBe(200);
  });

  it("rejects without Access (401) and never calls the model", async () => {
    const s = await csrfSession();
    const { ai, calls } = mockAi();
    expect((await post(s, { AI: ai }, { access: false })).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("rejects a bad Origin and a missing or wrong token (403)", async () => {
    const s = await csrfSession();
    const { ai, calls } = mockAi();
    expect((await post(s, { AI: ai }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(s, { AI: ai }, { origin: null })).status).toBe(403);
    expect((await post(s, { AI: ai }, { csrf: null })).status).toBe(403);
    expect((await post(s, { AI: ai }, { csrf: "x".repeat(43) })).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("rejects non-audio content types (415)", async () => {
    const s = await csrfSession();
    expect((await post(s, { AI: mockAi().ai }, { type: "application/json" })).status).toBe(415);
    expect((await post(s, { AI: mockAi().ai }, { type: "text/plain" })).status).toBe(415);
  });

  it("rejects oversize audio (413), also when streamed without Content-Length", async () => {
    const s = await csrfSession();
    const { ai, calls } = mockAi();
    const big = new Uint8Array(3 * 1024 * 1024 + 1);
    expect((await post(s, { AI: ai }, { body: big })).status).toBe(413);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    expect((await post(s, { AI: ai }, { body: stream })).status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("answers 503 when the AI binding is missing", async () => {
    const s = await csrfSession();
    const response = await post(s, { AI: undefined });
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toMatch(/nicht eingerichtet/);
  });

  it("answers 502 with a German error when the model fails, without leaking details", async () => {
    const s = await csrfSession();
    const response = await post(s, { AI: mockAi(new Error("secret internals")).ai });
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("secret internals");
  });

  it("rejects other methods and empty bodies", async () => {
    const s = await csrfSession();
    expect((await call("/inbox/transcribe", { headers: await ownerHeaders() }, { AI: mockAi().ai })).status).toBe(405);
    expect((await post(s, { AI: mockAi().ai }, { body: new Uint8Array(0) })).status).toBe(400);
  });
});

describe("voice button on the inbox page", () => {
  it("renders a hidden button per open item and the same-origin script when AI is bound", async () => {
    await csrfSession(); // makes sure an open item exists
    const response = await call("/inbox", { headers: await ownerHeaders() }, { AI: mockAi().ai });
    const html = await response.text();
    expect(html).toMatch(/<div class="voice" data-csrf="[^"]+"><button type="button" class="secondary" hidden>Sprechen<\/button>/);
    expect(html).toContain('<script src="/inbox/voice.js" defer></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
  });

  it("renders no voice UI without the AI binding", async () => {
    await csrfSession();
    const response = await call("/inbox", { headers: await ownerHeaders() }, { AI: undefined });
    const html = await response.text();
    expect(html).not.toContain('class="voice"');
    expect(html).not.toContain("voice.js");
  });

  it("allows the microphone only on the inbox page", async () => {
    const inbox = await inboxPage();
    expect(inbox.response.headers.get("Permissions-Policy")).toContain("microphone=(self)");
    const others = [
      await call("/inbox"), // 401 page
      await call("/nope"),
      await call("/inbox/voice.js", { headers: await ownerHeaders() }),
      await call("/inbox/push.js", { headers: await ownerHeaders() }),
      await call("/app/manifest.webmanifest"),
    ];
    for (const response of others) expect(response.headers.get("Permissions-Policy")).toContain("microphone=()");
  });

  it("serves voice.js behind Access, and push.js treats a running recording as dirty", async () => {
    expect((await call("/inbox/voice.js")).status).toBe(401);
    const voice = await call("/inbox/voice.js", { headers: await ownerHeaders() });
    expect(voice.status).toBe(200);
    expect(voice.headers.get("Content-Type")).toContain("text/javascript");
    const script = await voice.text();
    expect(script).toContain("/inbox/transcribe");
    expect(script).toContain("MAX_MS = 90000");
    expect(script).not.toMatch(/\.submit\(|requestSubmit/); // never auto-submits
    const push = await (await call("/inbox/push.js", { headers: await ownerHeaders() })).text();
    expect(push).toContain('dataset.pfBusy === "1"');
  });

  it("keeps the CSP minimal (no media-src, no unsafe-inline)", async () => {
    const csp = (await inboxPage()).response.headers.get("Content-Security-Policy")!;
    expect(csp).not.toContain("media-src");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain("connect-src 'self'");
  });
});

describe("daily budget", () => {
  it("counts each accepted request once and not rejected ones", async () => {
    const s = await csrfSession();
    const { ai } = mockAi();
    expect((await post(s, { AI: ai }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(s, { AI: ai }, { type: "text/plain" })).status).toBe(415);
    expect((await post(s, { AI: ai }, { body: new Uint8Array(3 * 1024 * 1024 + 1) })).status).toBe(413);
    expect((await post(s, { AI: undefined })).status).toBe(503);
    expect(await usage()).toBe(0);
    expect((await post(s, { AI: ai })).status).toBe(200);
    expect(await usage()).toBe(1);
    expect((await post(s, { AI: ai })).status).toBe(200);
    expect(await usage()).toBe(2);
  });

  it("answers 429 without calling the model once the day's budget is used up", async () => {
    const s = await csrfSession();
    await env.DB.prepare("INSERT INTO voice_usage(day, count) VALUES(?1, ?2)").bind(today(), MAX_VOICE_PER_DAY).run();
    const { ai, calls } = mockAi();
    const response = await post(s, { AI: ai });
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "Tageslimit für Spracheingabe erreicht." });
    expect(calls).toHaveLength(0);
    expect(await usage()).toBe(MAX_VOICE_PER_DAY);
  });

  it("prunes rows older than 30 days", async () => {
    const s = await csrfSession();
    await env.DB.prepare("INSERT INTO voice_usage(day, count) VALUES('2000-01-01', 5)").run();
    expect((await post(s, { AI: mockAi().ai })).status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 FROM voice_usage WHERE day = '2000-01-01'").first()).toBeNull();
  });
});

describe("voice.js recorder lock", () => {
  it("takes the shared lock before the permission prompt can be awaited", async () => {
    const script = await (await call("/inbox/voice.js", { headers: await ownerHeaders() })).text();
    const click = script.slice(script.indexOf('button.addEventListener("click"'));
    expect(click.indexOf("lock();")).toBeGreaterThan(-1);
    expect(click.indexOf("lock();")).toBeLessThan(click.indexOf("await start()"));
    // getUserMedia is only reachable through start(), which only runs after the lock.
    expect(script.match(/getUserMedia\(/g)).toHaveLength(1);
    expect(script.indexOf("getUserMedia({")).toBeGreaterThan(script.indexOf("async function start()"));
    // Every failure path releases the lock; cleanup uses per-recorder closure state, no shared `active`.
    expect(script.match(/unlock\(\);/g)!.length).toBeGreaterThanOrEqual(3);
    // A stalled upload/response must end in an error (and thus unlock), not hang forever.
    expect(script).toContain("signal: controller.signal");
    expect(script).toContain("controller.abort()");
    // recorder.start() can throw synchronously; that path must release the lock and the microphone too.
    const startTry = script.slice(script.indexOf("recorder.start();"));
    expect(startTry.slice(0, 600)).toMatch(/catch \(error\) \{[\s\S]*releaseStream\(\);[\s\S]*unlock\(\);/);
    expect(script).not.toMatch(/\bactive\b/);
  });
});
