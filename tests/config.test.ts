import { beforeAll, describe, expect, it } from "vitest";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import type { Env } from "../src/env";
import { parsePublicOrigin } from "../src/config";
import { ORIGIN, call, cookieHeader, csrfSession, formBody, installFetchMock, makeStaticToken, ownerHeaders, postAnswer, staticEnv, tool } from "./helpers";
import { LIMITS } from "../src/validate";

beforeAll(() => {
  installFetchMock();
});

describe("deployment configuration", () => {
  it("fails closed without a valid PUBLIC_ORIGIN", async () => {
    for (const bad of [undefined, "", "not a url", "http://postfach.example.com", "https://postfach.example.com/path", "https://u:p@x.example"]) {
      expect((await call("/inbox", {}, { PUBLIC_ORIGIN: bad })).status, String(bad)).toBe(503);
    }
    expect(parsePublicOrigin("http://localhost:8787")).toBe("http://localhost:8787");
    expect(parsePublicOrigin("https://postfach.example.com/")).toBe("https://postfach.example.com");
  });

  it("refuses other hostnames (421)", async () => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request("https://other.example/inbox"), env as unknown as Env, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(421);
  });

  it("answer form: body limit fits the worst case and oversize gets a clear German error", async () => {
    const session = await csrfSession();
    const unknownId = crypto.randomUUID();
    const answerOf = async (text: string) =>
      call("/inbox/answers", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: ORIGIN,
          Cookie: cookieHeader(session.cookies),
          ...(await ownerHeaders()),
        },
        body: formBody({ csrf: session.csrf, [`text-${unknownId}`]: text }),
      });
    // 4000 UTF-16 units, each 3 UTF-8 bytes (9 bytes percent-encoded): the worst case that must pass the body limit.
    // (Unknown item id: reaching "Frage nicht gefunden" (404) proves the body was accepted and parsed.)
    const euros = await answerOf("€".repeat(LIMITS.answer));
    expect(euros.status).toBe(404);
    const emoji = await answerOf("😀".repeat(LIMITS.answer / 2));
    expect(emoji.status).toBe(404);
    // Too many characters but within the byte limit: specific message, not "Ungültige Anfrage".
    const long = await answerOf("x".repeat(LIMITS.answer + 1));
    expect(long.status).toBe(404); // unknown id is checked first
    // Over the byte limit: 413 with a clear message.
    const huge = await answerOf("€".repeat(LIMITS.maxBulkFormBytes / 9 + 1000));
    expect(huge.status).toBe(413);
    const html = await huge.text();
    expect(html).toContain("zu viel auf einmal");
    expect(html).not.toContain("Ungültige Anfrage");
  });

  it("answer form: too-long text for an existing item names the limit", async () => {
    const t = await makeStaticToken();
    const id = (await tool(t.token, "ask", { question: "q", context: "c" }, staticEnv(t))).data.id as string;
    const response = await postAnswer(id, { text: "x".repeat(LIMITS.answer + 1) });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Die Antwort ist zu lang");
    // A maximal 4000-character answer of 3-byte characters is accepted end to end.
    expect((await postAnswer(id, { text: "€".repeat(LIMITS.answer) })).status).toBe(303);
  });

  it("only GET/POST on the right human paths", async () => {
    const headers = await ownerHeaders();
    expect((await call("/inbox", { method: "POST", headers })).status).toBe(405);
    expect((await call("/inbox/answers", { method: "GET", headers })).status).toBe(405);
    expect((await call("/authorize", { method: "PUT", headers })).status).toBe(405);
    expect((await call("/unknown", { headers })).status).toBe(404);
  });
});
