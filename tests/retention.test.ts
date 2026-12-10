import { beforeAll, describe, expect, it } from "vitest";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import type { Env } from "../src/env";
import { createItem, purgeOldItems, withdrawItem } from "../src/store";
import { LIMITS } from "../src/validate";
import { installFetchMock, makeStaticToken, staticConnectionId, staticEnv, tool } from "./helpers";

beforeAll(() => {
  installFetchMock();
});

const DAY = 24 * 60 * 60 * 1000;

async function conn() {
  const t = await makeStaticToken();
  return { ...t, ref: { id: staticConnectionId(t.label), label: t.label }, env: staticEnv(t) };
}

const input = (n: number) => ({
  question: `Frage ${n}`,
  context: "c",
  options: null,
  recommendation: null,
  urgent: false,
  tag: null,
  why: null,
  recommendationReason: null,
  deadlineAt: null,
  ifNoAnswer: null,
});

describe("creation budget", () => {
  it("caps new items per rolling window even when each one is withdrawn again", async () => {
    const c = await conn();
    const now = Date.now();
    // The ask/withdraw loop keeps the active cap happy but burns budget.
    for (let i = 0; i < LIMITS.askBudget; i++) {
      const created = await createItem(env.DB, c.ref, input(i), now);
      expect(created.kind).toBe("created");
      if (created.kind === "created") await withdrawItem(env.DB, c.ref.id, created.item.id, now);
    }
    const over = await tool(c.token, "ask", { question: "noch eine", context: "c" }, c.env);
    expect(over.isError).toBe(true);
    expect(over.text).toMatch(/Too many new questions/);
    expect((await createItem(env.DB, c.ref, input(9999), now)).kind).toBe("budget");
    // The budget is per connection.
    const other = await conn();
    expect((await tool(other.token, "ask", { question: "x", context: "c" }, other.env)).isError).toBe(false);
    // Rows older than the window no longer count.
    const later = now + LIMITS.askBudgetWindowMs + 1000;
    expect((await createItem(env.DB, c.ref, input(10_000), later)).kind).toBe("created");
  });

  it("an identical re-ask returns the existing item and does not use budget", async () => {
    const c = await conn();
    const now = Date.now();
    const first = await createItem(env.DB, c.ref, input(1), now);
    const again = await createItem(env.DB, c.ref, input(1), now);
    expect(first.kind).toBe("created");
    expect(again.kind).toBe("duplicate");
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE connection_id = ?1").bind(c.ref.id).first<{ n: number }>();
    expect(row!.n).toBe(1);
  });

  it("the budget is enforced atomically under concurrency", async () => {
    const c = await conn();
    const now = Date.now();
    // Pre-fill up to budget - 3 (older rows still inside the window), then race 8 distinct asks.
    for (let i = 0; i < LIMITS.askBudget - 3; i++) {
      await env.DB.prepare(
        "INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, created_at, withdrawn_at) VALUES (?1, ?2, ?3, ?4, 'c', ?5, 'withdrawn', ?6, ?6)",
      )
        .bind(crypto.randomUUID(), c.ref.id, c.ref.label, `old ${i}`, `fp-${i}`, now - 1000)
        .run();
    }
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => createItem(env.DB, c.ref, input(i), now)));
    expect(results.filter((r) => r.kind === "created")).toHaveLength(3);
    expect(results.filter((r) => r.kind === "budget")).toHaveLength(5);
  });
});

describe("retention", () => {
  async function insert(c: { ref: { id: string; label: string } }, status: string, ageDays: number) {
    const ts = Date.now() - ageDays * DAY;
    const id = crypto.randomUUID();
    const answered = status === "answered" || status === "done";
    await env.DB.prepare(
      `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, answer, result, created_at, answered_at, done_at, withdrawn_at)
       VALUES (?1, ?2, ?3, ?4, 'c', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
    )
      .bind(
        id,
        c.ref.id,
        c.ref.label,
        `q-${id}`,
        `fp-${id}`,
        status,
        answered ? "a" : null,
        status === "done" ? "r" : null,
        ts,
        answered ? ts : null,
        status === "done" ? ts : null,
        status === "withdrawn" ? ts : null,
      )
      .run();
    return id;
  }
  const exists = async (id: string) => (await env.DB.prepare("SELECT 1 AS x FROM items WHERE id = ?1").bind(id).first()) !== null;

  it("purges done and withdrawn items older than the retention period, keeps everything else", async () => {
    const c = await conn();
    const oldDone = await insert(c, "done", 91);
    const oldWithdrawn = await insert(c, "withdrawn", 120);
    const recentDone = await insert(c, "done", 30);
    const recentWithdrawn = await insert(c, "withdrawn", 89);
    const oldOpen = await insert(c, "open", 400);
    const oldAnswered = await insert(c, "answered", 400);

    const deleted = await purgeOldItems(env.DB);
    expect(deleted).toBeGreaterThanOrEqual(2);
    expect(await exists(oldDone)).toBe(false);
    expect(await exists(oldWithdrawn)).toBe(false);
    for (const id of [recentDone, recentWithdrawn, oldOpen, oldAnswered]) expect(await exists(id)).toBe(true);
  });

  it("runs from the Cron Trigger handler", async () => {
    const c = await conn();
    const old = await insert(c, "done", 200);
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ cron: "17 3 * * *" }), env as unknown as Env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await exists(old)).toBe(false);
  });

  it("purges in batches", async () => {
    const c = await conn();
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await insert(c, "withdrawn", 100 + i));
    const deleted = await purgeOldItems(env.DB, Date.now(), 2, 10);
    expect(deleted).toBeGreaterThanOrEqual(5);
    for (const id of ids) expect(await exists(id)).toBe(false);
  });
});
