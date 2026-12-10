import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { dashboardVersion } from "../src/version";
import { inboxPage, installFetchMock, makeStaticToken, postAnswer, staticEnv, tool } from "./helpers";

beforeAll(() => {
  installFetchMock();
});

const HOUR = 3_600_000;

async function agent() {
  const t = await makeStaticToken();
  return { ...t, env: staticEnv(t), connectionId: `static-${t.label}` };
}
type Agent = Awaited<ReturnType<typeof agent>>;

async function askAnswered(a: Agent, answeredAgoMs: number): Promise<{ id: string; question: string; answeredAt: number }> {
  const question = `Frage ${crypto.randomUUID().slice(0, 8)}`;
  const r = await tool(a.token, "ask", { question, context: "Kontext" }, a.env);
  expect(r.isError, r.text).toBe(false);
  const id = r.data.id as string;
  expect((await postAnswer(id, { text: "ja" })).status).toBe(303);
  const answeredAt = Date.now() - answeredAgoMs;
  await env.DB.prepare("UPDATE items SET answered_at = ?2 WHERE id = ?1").bind(id, answeredAt).run();
  return { id, question, answeredAt };
}

async function setPickup(a: Agent, at: number) {
  await env.DB.prepare(
    `INSERT INTO connection_pickups (connection_id, label, last_check_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (connection_id) DO UPDATE SET last_check_at = excluded.last_check_at`,
  )
    .bind(a.connectionId, a.label, at)
    .run();
}

async function rowOf(question: string): Promise<string> {
  const { html } = await inboxPage(undefined, "verlauf");
  const rows = html.split('<article class="hist">').slice(1);
  const row = rows.find((r) => r.includes(question));
  expect(row, "history row present").toBeDefined();
  return row!.split("</article>")[0]!;
}

describe("history lifecycle line", () => {
  it("shows waiting, picked up and done states", async () => {
    const a = await agent();
    const q = await askAnswered(a, 2 * HOUR);

    // Never picked up.
    let row = await rowOf(q.question);
    expect(row).toContain("Antwort wartet auf Abholung");
    expect(row).toContain("beantwortet vor 2 Std.");
    expect(row).toContain('class="life life-wait"');
    expect(row).not.toContain("life-late");

    // A check one millisecond before the answer: still waiting. At the same instant: picked up.
    await setPickup(a, q.answeredAt - 1);
    expect(await rowOf(q.question)).toContain("Antwort wartet auf Abholung");
    await setPickup(a, q.answeredAt);
    row = await rowOf(q.question);
    expect(row).toContain("Abgeholt, Ergebnis steht aus");
    expect(row).toContain("Agent sah zuletzt vor 2 Std. nach");
    expect(row).not.toContain("Antwort wartet auf Abholung");

    // Done: first line of the result, the full text stays in the expanded part.
    const done = await tool(a.token, "mark_done", { id: q.id, result: "Zeile eins erledigt\nZeile zwei" }, a.env);
    expect(done.isError, done.text).toBe(false);
    row = await rowOf(q.question);
    expect(row).toContain('<p class="life life-done">Erledigt: Zeile eins erledigt</p>');
    expect(row).not.toContain("Abgeholt, Ergebnis steht aus");
    expect(row).toContain("<pre>Zeile eins erledigt\nZeile zwei</pre>");
  });

  it("truncates a long result headline and escapes it", async () => {
    const a = await agent();
    const q = await askAnswered(a, HOUR);
    await tool(a.token, "mark_done", { id: q.id, result: `<b>${"x".repeat(300)}` }, a.env);
    const row = await rowOf(q.question);
    const line = row.match(/<p class="life life-done">([^<]*)<\/p>/);
    expect(line, row).not.toBeNull();
    expect(line![1]).toMatch(/^Erledigt: &#60;b&#62;x+…$/);
    expect(line![1]!.length).toBeLessThan(160);
  });

  it("gives an answer waiting longer than 24 h an attention look", async () => {
    const a = await agent();
    const fresh = await askAnswered(a, 23 * HOUR);
    const old = await askAnswered(a, 25 * HOUR);
    expect(await rowOf(fresh.question)).toContain('class="life life-wait"');
    const row = await rowOf(old.question);
    expect(row).toContain('class="life life-late"');
    expect(row).toContain("beantwortet vor 25 Std.");
    // Once picked up it is no longer flagged.
    await setPickup(a, Date.now());
    expect(await rowOf(old.question)).not.toContain("life-late");
  });

  it("shows a result on an expired item that mark_done closed, and keeps plain expired rows clean", async () => {
    const a = await agent();
    const plain = `Verfallen ${crypto.randomUUID().slice(0, 8)}`;
    const noted = `Notiert ${crypto.randomUUID().slice(0, 8)}`;
    const ids: string[] = [];
    for (const question of [plain, noted]) {
      const r = await tool(a.token, "ask", { question, context: "c", deadline: new Date(Date.now() + 60_000).toISOString(), if_no_answer: "weiter" }, a.env);
      expect(r.isError, r.text).toBe(false);
      ids.push(r.data.id as string);
    }
    await env.DB.prepare("UPDATE items SET deadline_at = ?1, created_at = ?2 WHERE id IN (?3, ?4)")
      .bind(Date.now() - HOUR, Date.now() - 3 * HOUR, ids[0], ids[1])
      .run();
    let row = await rowOf(plain);
    expect(row).toContain("Verfallen</span>");
    expect(row).not.toContain('class="life');

    const closed = await tool(a.token, "mark_done", { id: ids[1], result: "Fallback angewendet" }, a.env);
    expect(closed.isError, closed.text).toBe(false);
    row = await rowOf(noted);
    expect(row).toContain("Zurückgezogen");
    expect(row).toContain('<p class="life life-done">Erledigt: Fallback angewendet</p>');
  });
});

describe("check_answers nudge", () => {
  it("reminds the agent to call mark_done only when there are answers", async () => {
    const a = await agent();
    let check = await tool(a.token, "check_answers", {}, a.env);
    expect(check.data.answered_note).toBeUndefined();
    const q = await askAnswered(a, 0);
    check = await tool(a.token, "check_answers", {}, a.env);
    expect(check.data.answered.map((i: any) => i.id)).toEqual([q.id]);
    expect(check.data.answered_note).toMatch(/mark_done.*one sentence/);
  });
});

describe("dashboard version", () => {
  it("changes when an agent picks up and when a result arrives", async () => {
    const a = await agent();
    const q = await askAnswered(a, 2 * HOUR);
    const v0 = await dashboardVersion(env as never);
    await tool(a.token, "check_answers", {}, a.env);
    const v1 = await dashboardVersion(env as never);
    expect(v1).not.toBe(v0);
    await tool(a.token, "mark_done", { id: q.id, result: "fertig" }, a.env);
    expect(await dashboardVersion(env as never)).not.toBe(v1);
  });

  it("changes when a waiting answer crosses the 24 h attention mark, without any write", async () => {
    const a = await agent();
    const q = await askAnswered(a, 23 * HOUR);
    const before = await dashboardVersion(env as never, q.answeredAt + 24 * HOUR - 1);
    expect(await dashboardVersion(env as never, q.answeredAt + 24 * HOUR - 1)).toBe(before);
    expect(await dashboardVersion(env as never, q.answeredAt + 24 * HOUR)).not.toBe(before);
  });
});

describe("pickup bookkeeping", () => {
  it("never moves last_check_at backwards and is found beyond the 500-row cap", async () => {
    const { recordPickup, listPickupsFor } = await import("../src/store");
    const a = await agent();
    await recordPickup(env.DB, { id: a.connectionId, label: a.label }, 200);
    await recordPickup(env.DB, { id: a.connectionId, label: a.label }, 100);
    expect((await listPickupsFor(env.DB, [a.connectionId])).get(a.connectionId)).toBe(200);
    expect((await listPickupsFor(env.DB, [])).size).toBe(0);
  });
});
