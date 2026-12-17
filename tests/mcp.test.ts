import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { call, csrfSession, installFetchMock, makeStaticToken, postAnswer, rpc, staticConnectionId, staticEnv, tool } from "./helpers";
import { version } from "../package.json";
import { LIMITS } from "../src/validate";

beforeAll(() => {
  installFetchMock();
});

async function agent() {
  const t = await makeStaticToken();
  return { ...t, env: staticEnv(t) };
}

const ask = (a: Awaited<ReturnType<typeof agent>>, args: Record<string, unknown> = {}) =>
  tool(a.token, "ask", { question: "Soll ich v2 deployen?", context: "Tests sind gruen.", ...args }, a.env);

describe("MCP protocol subset", () => {
  it("initialize, notification, ping, tools/list", async () => {
    const a = await agent();
    const init = await rpc(
      a.token,
      "initialize",
      { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } },
      a.env,
    );
    expect(init.status).toBe(200);
    expect(init.headers.get("Content-Type")).toBe("application/json");
    const initBody = (await init.json()) as any;
    expect(initBody.result.protocolVersion).toBe("2025-06-18");
    expect(initBody.result.capabilities.tools).toBeDefined();
    expect(initBody.result.serverInfo.version).toBe(version);
    expect(initBody.result.serverInfo.name).toBe("agent-inbox");

    const unknownVersion = (await (await rpc(a.token, "initialize", { protocolVersion: "1999-01-01" }, a.env)).json()) as any;
    expect(unknownVersion.result.protocolVersion).toBe("2025-11-25");

    const notification = await call(
      "/mcp",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${a.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      },
      a.env,
    );
    expect(notification.status).toBe(202);
    expect(await notification.text()).toBe("");

    expect(((await (await rpc(a.token, "ping", undefined, a.env)).json()) as any).result).toEqual({});

    const list = (await (await rpc(a.token, "tools/list", undefined, a.env)).json()) as any;
    const tools = Object.fromEntries(list.result.tools.map((t: any) => [t.name, t]));
    expect(Object.keys(tools).sort()).toEqual(["ask", "check_answers", "clear_status", "mark_done", "report_status", "withdraw"]);
    expect(tools.answer).toBeUndefined();
    for (const t of Object.values<any>(tools)) {
      expect(t.annotations.openWorldHint).toBe(false);
      expect(t.annotations.destructiveHint).toBe(false);
      expect(typeof t.annotations.readOnlyHint).toBe("boolean");
      expect(t.inputSchema.type).toBe("object");
    }
    expect(tools.check_answers.annotations.readOnlyHint).toBe(true);
    expect(tools.ask.annotations.readOnlyHint).toBe(false);
    expect(tools.ask.description).toMatch(/never authorization/);
    const queued = await ask(a);
    for (const instructions of [initBody.result.instructions, tools.ask.description, queued.data.note]) {
      expect(instructions).toContain("original chat");
      expect(instructions).toContain("even if delivery fails");
      expect(instructions).toContain("withdraw");
    }
    expect(tools.check_answers.description).toMatch(/never authorization/);
  });

  it("answers server/discover and unknown methods with method-not-found", async () => {
    const a = await agent();
    for (const method of ["server/discover", "resources/list", "bogus"]) {
      const response = await rpc(a.token, method, {}, a.env);
      const body = (await response.json()) as any;
      expect(body.error.code).toBe(-32601);
    }
  });

  it("GET and DELETE on /mcp are 405 (with a valid token)", async () => {
    const a = await agent();
    for (const method of ["GET", "DELETE"]) {
      const response = await call("/mcp", { method, headers: { Authorization: `Bearer ${a.token}` } }, a.env);
      expect(response.status).toBe(405);
    }
  });

  it("rejects batches, bad JSON, bad content type, oversized bodies", async () => {
    const a = await agent();
    const post = (body: string, headers: Record<string, string> = {}) =>
      call(
        "/mcp",
        { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${a.token}`, ...headers }, body },
        a.env,
      );
    expect((await post(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]))).status).toBe(400);
    expect((await post("{not json")).status).toBe(400);
    expect((await post(JSON.stringify({ id: 1, method: "ping" }))).status).toBe(400);
    expect((await post("{}", { "Content-Type": "text/plain" })).status).toBe(415);
    const big = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "ask", arguments: { question: "x".repeat(LIMITS.maxBodyBytes) } },
    });
    expect((await post(big)).status).toBe(413);
  });

  it("enforces the optional Origin allow-list", async () => {
    const a = await agent();
    const env2 = { ...a.env, MCP_ALLOWED_ORIGINS: "https://trusted.example" };
    const post = (origin?: string) =>
      call(
        "/mcp",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${a.token}`, ...(origin ? { Origin: origin } : {}) },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        },
        env2,
      );
    expect((await post("https://evil.example")).status).toBe(403);
    expect((await post("https://trusted.example")).status).toBe(200);
    expect((await post()).status).toBe(200);
  });
});

describe("ask validation", () => {
  it("rejects bad or oversized input with tool errors", async () => {
    const a = await agent();
    const cases: Record<string, unknown>[] = [
      { question: "", context: "c" },
      { question: "q", context: "" },
      { question: "q".repeat(LIMITS.question + 1), context: "c" },
      { question: "q", context: "c".repeat(LIMITS.context + 1) },
      { question: "q", context: "c", options: ["only-one"] },
      { question: "q", context: "c", options: ["a", "a"] },
      { question: "q", context: "c", options: Array.from({ length: LIMITS.optionCount + 1 }, (_, i) => `o${i}`) },
      { question: "q", context: "c", options: ["a", "b".repeat(LIMITS.optionLength + 1)] },
      { question: "q", context: "c", options: "a,b" },
      { question: "q", context: "c", recommendation: "r".repeat(LIMITS.recommendation + 1) },
      { question: "q", context: "c", extra: 1 },
      { question: 5, context: "c" },
      { question: "bad\u0000char", context: "c" },
      { question: "rtl‮override", context: "c" },
    ];
    for (const args of cases) {
      const outcome = await tool(a.token, "ask", args, a.env);
      expect(outcome.isError, JSON.stringify(args).slice(0, 80)).toBe(true);
    }
    expect((await tool(a.token, "ask", "not-an-object", a.env)).isError).toBe(true);
  });

  it("accepts options and a recommendation; returns an id", async () => {
    const a = await agent();
    const outcome = await ask(a, { options: ["ja", "nein"], recommendation: "ja" });
    expect(outcome.isError).toBe(false);
    expect(outcome.data.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(outcome.data.status).toBe("open");
    expect(outcome.data.deduplicated).toBe(false);
  });

  it("unknown tool is a protocol error", async () => {
    const a = await agent();
    const body = (await (await rpc(a.token, "tools/call", { name: "answer", arguments: {} }, a.env)).json()) as any;
    expect(body.error.code).toBe(-32602);
  });
});

describe("idempotency and limits", () => {
  it("an identical open item returns the same id", async () => {
    const a = await agent();
    const first = await ask(a);
    const second = await ask(a);
    expect(second.data.id).toBe(first.data.id);
    expect(second.data.deduplicated).toBe(true);
    const other = await ask(a, { context: "anderer Kontext" });
    expect(other.data.id).not.toBe(first.data.id);
    const withOptions = await ask(a, { options: ["a", "b"] });
    expect(withOptions.data.id).not.toBe(first.data.id);
  });

  it("is enforced by the database under concurrency", async () => {
    const a = await agent();
    const results = await Promise.all(Array.from({ length: 8 }, () => ask(a)));
    expect(new Set(results.map((r) => r.data.id)).size).toBe(1);
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE connection_id = ?1").bind(staticConnectionId(a.label)).first<{ n: number }>();
    expect(row!.n).toBe(1);
    // The unique index itself rejects a duplicate active row.
    await expect(
      env.DB.prepare(
        "INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, created_at) SELECT ?1, connection_id, label, question, context, fingerprint, 'open', 1 FROM items WHERE connection_id = ?2",
      )
        .bind(crypto.randomUUID(), staticConnectionId(a.label))
        .run(),
    ).rejects.toThrow();
  });

  it("the same text from two connections creates two items", async () => {
    const a = await agent();
    const b = await agent();
    expect((await ask(a)).data.id).not.toBe((await ask(b)).data.id);
  });

  it("a finished item no longer blocks an identical new question", async () => {
    const a = await agent();
    const first = await ask(a);
    await postAnswer(first.data.id, { text: "ja" });
    expect((await tool(a.token, "mark_done", { id: first.data.id, result: "erledigt" }, a.env)).isError).toBe(false);
    const again = await ask(a);
    expect(again.data.id).not.toBe(first.data.id);
    expect(again.data.deduplicated).toBe(false);
  });

  it("an identical question that is already answered returns the answered item", async () => {
    const a = await agent();
    const first = await ask(a);
    await postAnswer(first.data.id, { text: "ja" });
    const again = await ask(a);
    expect(again.data.id).toBe(first.data.id);
    expect(again.data.status).toBe("answered");
  });

  it("bounds the number of pending items per connection, per connection", async () => {
    const a = await agent();
    const b = await agent();
    for (let i = 0; i < LIMITS.maxActivePerConnection; i++) {
      expect((await ask(a, { question: `Frage ${i}` })).isError).toBe(false);
    }
    const over = await ask(a, { question: "eine zu viel" });
    expect(over.isError).toBe(true);
    expect(over.text).toMatch(/Too many pending/);
    // Another connection is unaffected, and an identical re-ask is still idempotent, not a limit error.
    expect((await ask(b)).isError).toBe(false);
    expect((await ask(a, { question: "Frage 0" })).data.deduplicated).toBe(true);
    // Withdrawing frees a slot.
    const first = await ask(a, { question: "Frage 1" });
    await tool(a.token, "withdraw", { id: first.data.id }, a.env);
    expect((await ask(a, { question: "eine zu viel" })).isError).toBe(false);
  });
});

describe("state transitions", () => {
  it("open -> answered -> done, with check_answers read-only", async () => {
    const a = await agent();
    const { data } = await ask(a, { options: ["ja", "nein"] });

    let check = await tool(a.token, "check_answers", {}, a.env);
    expect(check.data.answered).toEqual([]);
    expect(check.data.open.map((o: any) => o.id)).toEqual([data.id]);

    expect((await postAnswer(data.id, { choice: "0", text: "aber vorsichtig" })).status).toBe(303);

    check = await tool(a.token, "check_answers", {}, a.env);
    expect(check.data.answered).toHaveLength(1);
    expect(check.data.answered[0].answer).toBe("ja\n\naber vorsichtig");
    expect(check.data.notice).toMatch(/never authorization/);
    // Never consumes: a second read returns the same.
    const again = await tool(a.token, "check_answers", {}, a.env);
    expect(again.data.answered).toHaveLength(1);

    const done = await tool(a.token, "mark_done", { id: data.id, result: "deployt" }, a.env);
    expect(done.data).toMatchObject({ status: "done", already_done: false });
    expect((await tool(a.token, "check_answers", {}, a.env)).data.answered).toEqual([]);

    // Idempotent for the identical call, an error for a different result.
    expect((await tool(a.token, "mark_done", { id: data.id, result: "deployt" }, a.env)).data.already_done).toBe(true);
    expect((await tool(a.token, "mark_done", { id: data.id, result: "etwas anderes" }, a.env)).isError).toBe(true);
    expect((await tool(a.token, "withdraw", { id: data.id }, a.env)).isError).toBe(true);
  });

  it("mark_done on an open item and withdraw on an answered item fail", async () => {
    const a = await agent();
    const open = (await ask(a)).data.id;
    expect((await tool(a.token, "mark_done", { id: open, result: "x" }, a.env)).isError).toBe(true);
    const answered = (await ask(a, { question: "zweite" })).data.id;
    await postAnswer(answered, { text: "ok" });
    expect((await tool(a.token, "withdraw", { id: answered }, a.env)).isError).toBe(true);
  });

  it("open -> withdrawn, idempotent, and a withdrawn item cannot be answered", async () => {
    const a = await agent();
    const id = (await ask(a)).data.id;
    const first = await tool(a.token, "withdraw", { id }, a.env);
    expect(first.data).toMatchObject({ status: "withdrawn", already_withdrawn: false });
    expect((await tool(a.token, "withdraw", { id }, a.env)).data.already_withdrawn).toBe(true);
    const response = await postAnswer(id, { text: "zu spaet" });
    expect(response.status).toBe(303);
    expect(new URL(response.headers.get("Location")!, "https://x.test").searchParams.get("wd")).toBe("1"); // reported, not applied
    const row = await env.DB.prepare("SELECT status, answer FROM items WHERE id = ?1").bind(id).first<{ status: string; answer: string | null }>();
    expect(row).toEqual({ status: "withdrawn", answer: null });
  });

  it("answers are never overwritten (application and database)", async () => {
    const a = await agent();
    const id = (await ask(a)).data.id;
    const session = await csrfSession();
    expect((await postAnswer(id, { text: "erste Antwort" }, session)).status).toBe(303);
    const second = await postAnswer(id, { text: "zweite Antwort" }, session);
    expect(second.status).toBe(303);
    expect(new URL(second.headers.get("Location")!, "https://x.test").searchParams.get("dup")).toBe("1"); // reported, not applied
    const row = () => env.DB.prepare("SELECT answer, status FROM items WHERE id = ?1").bind(id).first<{ answer: string; status: string }>();
    expect(await row()).toEqual({ answer: "erste Antwort", status: "answered" });
    // Even a buggy direct UPDATE cannot change the stored answer.
    await expect(env.DB.prepare("UPDATE items SET answer = 'ueberschrieben' WHERE id = ?1").bind(id).run()).rejects.toThrow();
    expect((await row())!.answer).toBe("erste Antwort");
  });

  it("concurrent answers: exactly one wins", async () => {
    const a = await agent();
    const id = (await ask(a)).data.id;
    const session = await csrfSession();
    const responses = await Promise.all(["A", "B", "C", "D"].map((t) => postAnswer(id, { text: `Antwort ${t}` }, session)));
    // Every request is accepted; exactly one wrote its answer, the other three were only reported as "dup".
    const flags = responses.map((r) => new URL(r.headers.get("Location")!, "https://x.test").searchParams);
    expect(responses.every((r) => r.status === 303)).toBe(true);
    expect(flags.filter((p) => p.get("ans") === "1")).toHaveLength(1);
    expect(flags.filter((p) => p.get("dup") === "1")).toHaveLength(3);
  });

  it("answer needs an option or text; invalid choices are rejected", async () => {
    const a = await agent();
    const id = (await ask(a, { options: ["ja", "nein"] })).data.id;
    expect((await postAnswer(id, { text: "   " })).status).toBe(400);
    expect((await postAnswer(id, { choice: "7" })).status).toBe(400);
    expect((await postAnswer(id, { choice: "-1" })).status).toBe(400);
    expect((await postAnswer(id, { text: "x".repeat(LIMITS.answer + 1) })).status).toBe(400);
    expect((await postAnswer("not-a-uuid", { text: "x" })).status).toBe(400);
    expect((await postAnswer(crypto.randomUUID(), { text: "x" })).status).toBe(404);
    expect((await postAnswer(id, { choice: "1" })).status).toBe(303);
    expect((await tool(a.token, "check_answers", {}, a.env)).data.answered[0].answer).toBe("nein");
  });
});

describe("isolation between connections", () => {
  it("a connection sees and changes only its own items", async () => {
    const a = await agent();
    const b = await agent();
    const aId = (await ask(a)).data.id;
    const bId = (await ask(b, { question: "Anderes Thema" })).data.id;
    await postAnswer(aId, { text: "Antwort fuer A" });
    await postAnswer(bId, { text: "Antwort fuer B" });

    const aCheck = (await tool(a.token, "check_answers", {}, a.env)).data;
    const bCheck = (await tool(b.token, "check_answers", {}, b.env)).data;
    expect(aCheck.answered.map((x: any) => x.id)).toEqual([aId]);
    expect(bCheck.answered.map((x: any) => x.id)).toEqual([bId]);
    expect(JSON.stringify(aCheck)).not.toContain("Antwort fuer B");

    // Cross-connection writes look exactly like a missing item.
    const crossDone = await tool(b.token, "mark_done", { id: aId, result: "x" }, b.env);
    expect(crossDone).toMatchObject({ isError: true, text: "No such item." });
    const crossWithdraw = await tool(b.token, "withdraw", { id: aId }, b.env);
    expect(crossWithdraw).toMatchObject({ isError: true, text: "No such item." });
    const missing = await tool(b.token, "mark_done", { id: crypto.randomUUID(), result: "x" }, b.env);
    expect(missing.text).toBe("No such item.");
    const row = await env.DB.prepare("SELECT status FROM items WHERE id = ?1").bind(aId).first<{ status: string }>();
    expect(row!.status).toBe("answered");
  });
});
