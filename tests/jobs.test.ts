import { beforeAll, describe, expect, it } from "vitest";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import type { Env } from "../src/env";
import { listJobs, purgeStaleJobs, reportJob } from "../src/store";
import { LIMITS } from "../src/validate";
import { inboxPage, installFetchMock, makeStaticToken, panelOf, rpc, staticConnectionId, staticEnv, tool } from "./helpers";

beforeAll(() => {
  installFetchMock();
});

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

async function agent() {
  const t = await makeStaticToken();
  return { ...t, ref: { id: staticConnectionId(t.label), label: t.label }, env: staticEnv(t) };
}
type Agent = Awaited<ReturnType<typeof agent>>;

const report = (a: Agent, args: Record<string, unknown> = {}) =>
  tool(a.token, "report_status", { job: "nightly", title: "Nightly-Backup", state: "ok", ...args }, a.env);

async function insertJob(a: Agent, job: string, fields: { title: string; state?: string; lastReportAt?: number; nextRunAt?: number | null; schedule?: string | null; note?: string | null }) {
  await env.DB.prepare(
    `INSERT INTO jobs (connection_id, job, label, title, state, schedule, note, next_run_at, last_report_at, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`,
  )
    .bind(a.ref.id, job, a.ref.label, fields.title, fields.state ?? "ok", fields.schedule ?? null, fields.note ?? null, fields.nextRunAt ?? null, fields.lastReportAt ?? Date.now())
    .run();
}

describe("tools and instructions", () => {
  it("lists the new tools and ships short initialize instructions", async () => {
    const a = await agent();
    const list = (await (await rpc(a.token, "tools/list", undefined, a.env)).json()) as any;
    const names = list.result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual(["ask", "check_answers", "clear_status", "mark_done", "report_status", "withdraw"]);
    const init = (await (await rpc(a.token, "initialize", { protocolVersion: "2025-06-18" }, a.env)).json()) as any;
    expect(init.result.instructions).toMatch(/report_status/);
    expect(init.result.instructions).toMatch(/blocked on a concrete decision about work the human started/);
    expect(init.result.instructions).toMatch(/Never use ask for status updates/);
    expect(init.result.instructions).toMatch(/One decision per ask/);
  });
});

describe("report_status validation", () => {
  it("rejects bad job keys, states, dates and unknown arguments", async () => {
    const a = await agent();
    for (const job of ["", "a b", "x".repeat(65), "ü", "a/b", 5, undefined]) {
      const r = await report(a, { job });
      expect(r.isError, String(job)).toBe(true);
      expect(r.text).toMatch(/job must be/);
    }
    expect((await report(a, { state: "done" })).text).toMatch(/state must be one of/);
    expect((await report(a, { state: undefined })).isError).toBe(true);
    expect((await report(a, { title: "  " })).text).toMatch(/title must not be empty/);
    expect((await report(a, { title: "x".repeat(LIMITS.jobTitle + 1) })).text).toMatch(/too long/);
    expect((await report(a, { note: "x".repeat(LIMITS.jobNote + 1) })).text).toMatch(/note is too long/);
    expect((await report(a, { schedule: "\u0007bell" })).text).toMatch(/control characters/);
    for (const next_run_at of ["morgen", "2026-12-09", "2026-13-01T00:00:00Z", "2026-02-30T10:00:00Z", "2026-12-09T25:00:00Z", "2026-12-09T07:00:00", 12345, "1999-01-01T00:00:00Z"]) {
      const r = await report(a, { next_run_at });
      expect(r.isError, String(next_run_at)).toBe(true);
      expect(r.text).toMatch(/next_run_at/);
    }
    expect((await report(a, { bogus: 1 })).text).toMatch(/unknown argument/);
    expect((await tool(a.token, "clear_status", { job: "a b" }, a.env)).isError).toBe(true);
  });
});

describe("report_status upsert", () => {
  it("creates, then replaces the whole entry and keeps created_at", async () => {
    const a = await agent();
    const first = await report(a, { schedule: "täglich 7:00", note: "erster Lauf", next_run_at: "2026-12-09T07:00:00+01:00" });
    expect(first.isError).toBe(false);
    expect(first.data).toMatchObject({ job: "nightly", state: "ok", schedule: "täglich 7:00", note: "erster Lauf", next_run_at: "2026-12-09T06:00:00.000Z", created: true });
    const row1 = await env.DB.prepare("SELECT created_at, last_report_at FROM jobs WHERE connection_id = ?1").bind(a.ref.id).first<{ created_at: number; last_report_at: number }>();

    const second = await report(a, { state: "failed", title: "Nightly-Backup v2" });
    expect(second.data).toMatchObject({ state: "failed", title: "Nightly-Backup v2", schedule: null, note: null, next_run_at: null, created: false });
    const rows = await env.DB.prepare("SELECT created_at, last_report_at FROM jobs WHERE connection_id = ?1").bind(a.ref.id).all<{ created_at: number; last_report_at: number }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]!.created_at).toBe(row1!.created_at);
    expect(rows.results[0]!.last_report_at).toBeGreaterThanOrEqual(row1!.last_report_at);
  });

  it("accepts every state", async () => {
    const a = await agent();
    for (const state of ["running", "ok", "failed", "waiting", "paused"]) {
      expect((await report(a, { state })).data.state).toBe(state);
    }
  });
});

describe("connection isolation", () => {
  it("one connection neither overwrites, sees nor clears another's job with the same key", async () => {
    const a = await agent();
    const b = await agent();
    await report(a, { title: "Job von A" });
    await report(b, { title: "Job von B" });
    const rows = await env.DB.prepare("SELECT connection_id, title FROM jobs WHERE job = 'nightly' AND connection_id IN (?1, ?2)").bind(a.ref.id, b.ref.id).all<{ connection_id: string; title: string }>();
    expect(Object.fromEntries(rows.results.map((r) => [r.connection_id, r.title]))).toEqual({ [a.ref.id]: "Job von A", [b.ref.id]: "Job von B" });

    // B clears its own key only.
    const cleared = await tool(b.token, "clear_status", { job: "nightly" }, b.env);
    expect(cleared.data).toEqual({ job: "nightly", removed: true });
    expect(await env.DB.prepare("SELECT title FROM jobs WHERE connection_id = ?1 AND job = 'nightly'").bind(a.ref.id).first()).toMatchObject({ title: "Job von A" });
    // B has nothing left to clear; A's job stays.
    expect((await tool(b.token, "clear_status", { job: "nightly" }, b.env)).data.removed).toBe(false);
    expect(await env.DB.prepare("SELECT 1 AS x FROM jobs WHERE connection_id = ?1").bind(a.ref.id).first()).not.toBeNull();
  });
});

describe("clear_status", () => {
  it("deletes the job and is idempotent", async () => {
    const a = await agent();
    await report(a);
    expect((await tool(a.token, "clear_status", { job: "nightly" }, a.env)).data).toEqual({ job: "nightly", removed: true });
    expect((await tool(a.token, "clear_status", { job: "nightly" }, a.env)).data).toEqual({ job: "nightly", removed: false });
    expect(await env.DB.prepare("SELECT 1 AS x FROM jobs WHERE connection_id = ?1").bind(a.ref.id).first()).toBeNull();
  });
});

describe("caps and budget", () => {
  it("caps distinct jobs per connection but still allows updates and other connections", async () => {
    const a = await agent();
    for (let i = 0; i < LIMITS.maxJobsPerConnection; i++) {
      expect((await report(a, { job: `job-${i}` })).isError, `job-${i}`).toBe(false);
    }
    const over = await report(a, { job: "one-too-many" });
    expect(over.isError).toBe(true);
    expect(over.text).toMatch(/Too many jobs/);
    expect((await report(a, { job: "job-0", state: "running" })).data.state).toBe("running"); // update is fine
    expect((await tool(a.token, "clear_status", { job: "job-1" }, a.env)).data.removed).toBe(true);
    expect((await report(a, { job: "one-too-many" })).isError).toBe(false); // slot freed
    const b = await agent();
    expect((await report(b)).isError).toBe(false);
  });

  it("the cap holds under concurrency", async () => {
    const a = await agent();
    const results = await Promise.all(
      Array.from({ length: LIMITS.maxJobsPerConnection + 6 }, (_, i) =>
        reportJob(env.DB, a.ref, { job: `c-${i}`, title: "t", state: "ok", schedule: null, note: null, nextRunAt: null }),
      ),
    );
    expect(results.filter((r) => r.kind === "stored")).toHaveLength(LIMITS.maxJobsPerConnection);
    expect(results.filter((r) => r.kind === "limit")).toHaveLength(6);
  });

  it("rate-limits reports per connection and hour bucket", async () => {
    const a = await agent();
    const input = { job: "busy", title: "t", state: "running" as const, schedule: null, note: null, nextRunAt: null };
    const now = Date.now();
    for (let i = 0; i < LIMITS.reportBudget; i++) {
      expect((await reportJob(env.DB, a.ref, input, now)).kind).toBe("stored");
    }
    expect((await reportJob(env.DB, a.ref, input, now)).kind).toBe("budget");
    const over = await report(a, { job: "busy" }); // same hour bucket (fails only if the hour turns mid-test)
    expect(over.isError).toBe(true);
    expect(over.text).toMatch(/Too many status reports/);
    // Next hour bucket and other connections are unaffected.
    expect((await reportJob(env.DB, a.ref, input, now + HOUR)).kind).toBe("stored");
    const b = await agent();
    expect((await reportJob(env.DB, b.ref, input, now)).kind).toBe("stored");
  });
});

describe("retention of jobs", () => {
  const exists = async (a: Agent, job: string) => (await env.DB.prepare("SELECT 1 AS x FROM jobs WHERE connection_id = ?1 AND job = ?2").bind(a.ref.id, job).first()) !== null;

  it("purges jobs without a report for 30 days, keeps fresher ones", async () => {
    const a = await agent();
    await insertJob(a, "old", { title: "alt", lastReportAt: Date.now() - 31 * DAY });
    await insertJob(a, "fresh", { title: "frisch", lastReportAt: Date.now() - 29 * DAY });
    expect(await purgeStaleJobs(env.DB)).toBeGreaterThanOrEqual(1);
    expect(await exists(a, "old")).toBe(false);
    expect(await exists(a, "fresh")).toBe(true);
  });

  it("runs from the Cron Trigger handler", async () => {
    const a = await agent();
    await insertJob(a, "old", { title: "alt", lastReportAt: Date.now() - 60 * DAY });
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ cron: "17 3 * * *" }), env as unknown as Env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await exists(a, "old")).toBe(false);
  });
});

describe("inbox 'Läuft gerade'", () => {
  it("escapes title, note, schedule and label of agent-controlled jobs", async () => {
    const a = await agent();
    const r = await report(a, {
      title: `<script>alert('t')</script> <img src=x onerror=alert(1)>`,
      note: `</p><svg onload=alert(2)>`,
      schedule: `"><iframe src=//evil.example></iframe>`,
      state: "failed",
    });
    expect(r.isError).toBe(false);
    const { html } = await inboxPage(undefined, "laeuft");
    const own = html.replace('<script src="/inbox/voice.js" defer></script>', "").replace(/<script src="\/inbox\/push\.js" defer><\/script>/, "");
    for (const raw of ["<script", "<img", "<svg", "<iframe"]) expect(own.toLowerCase().includes(raw), raw).toBe(false);
    expect(html).toContain("&#60;script&#62;alert(&#39;t&#39;)&#60;/script&#62;");
    expect(html).toContain("&#60;svg onload=alert(2)&#62;");
    expect(html).toContain("&#60;iframe src=//evil.example&#62;");
  });

  it("shows the empty state only without jobs and renders state badges in German", async () => {
    const a = await agent();
    const now = Date.now();
    await insertJob(a, "j1", { title: "Job-Laeuft-1", state: "running" });
    await insertJob(a, "j2", { title: "Job-Ok-2", state: "ok", schedule: "täglich 7:00", note: "alles gut", nextRunAt: now + 3 * HOUR });
    await insertJob(a, "j3", { title: "Job-Fehler-3", state: "failed" });
    await insertJob(a, "j4", { title: "Job-Wartet-4", state: "waiting" });
    await insertJob(a, "j5", { title: "Job-Pausiert-5", state: "paused", lastReportAt: now - 5 * HOUR });
    const { html } = await inboxPage(undefined, "laeuft");
    expect(html).toMatch(/aria-selected="true" data-tab="laeuft">Läuft \(\d+\)</);
    for (const [cls, text] of [["running", "läuft"], ["ok", "erfolgreich"], ["failed", "Fehler"], ["waiting", "wartet"], ["paused", "pausiert"]] as const) {
      expect(html).toContain(`<span class="state state-${cls}">${text}</span>`);
    }
    expect(html).toContain("täglich 7:00");
    expect(html).toContain("alles gut");
    expect(html).toContain("Nächster Lauf:");
    expect(html).toContain("gemeldet vor 5 Std.");
    // No inline script/style attributes introduced.
    expect(html).not.toMatch(/\sstyle=/);
  });

  it("flags overdue and stale jobs and sorts failed/overdue first within a group", async () => {
    const a = await agent();
    const now = Date.now();
    await insertJob(a, "calm", { title: "Zzz-Ruhig", state: "ok", lastReportAt: now - 10 * 60_000, nextRunAt: now + HOUR });
    await insertJob(a, "late", { title: "Yyy-Ueberfaellig", state: "waiting", lastReportAt: now - 3 * HOUR, nextRunAt: now - 2 * HOUR });
    await insertJob(a, "slightly", { title: "Xxx-Knapp", state: "waiting", lastReportAt: now - 3 * HOUR, nextRunAt: now - 30 * 60_000 });
    await insertJob(a, "stale", { title: "Www-Veraltet", state: "ok", lastReportAt: now - 3 * DAY });
    await insertJob(a, "stale-but-planned", { title: "Vvv-Geplant", state: "ok", lastReportAt: now - 3 * DAY, nextRunAt: now + DAY });
    await insertJob(a, "broken", { title: "Uuu-Kaputt", state: "failed", lastReportAt: now - HOUR });
    const { html } = await inboxPage(undefined, "laeuft");
    const article = (title: string) => {
      const start = html.indexOf(title);
      expect(start, title).toBeGreaterThan(-1);
      return html.slice(html.lastIndexOf("<article", start), html.indexOf("</article>", start));
    };
    expect(article("Yyy-Ueberfaellig")).toContain("überfällig");
    expect(article("Xxx-Knapp")).not.toContain("überfällig"); // only 30 min late
    expect(article("Www-Veraltet")).toContain("seit 3 Tagen still");
    expect(article("Vvv-Geplant")).not.toContain("Tagen still");
    expect(article("Zzz-Ruhig")).not.toContain("überfällig");
    expect(article("Uuu-Kaputt")).toContain("job-alert");
    // Within the group: failed and overdue (by recency of report) before the others.
    const pos = (t: string) => html.indexOf(t);
    expect(pos("Uuu-Kaputt")).toBeLessThan(pos("Zzz-Ruhig"));
    expect(pos("Yyy-Ueberfaellig")).toBeLessThan(pos("Zzz-Ruhig"));
    expect(pos("Yyy-Ueberfaellig")).toBeLessThan(pos("Xxx-Knapp"));
  });

  it("shows jobs only on their own tab, next to the open-question tab with its bulk form", async () => {
    const a = await agent();
    await tool(a.token, "ask", { question: "Frage-Reihenfolge?", context: "c" }, a.env);
    await report(a, { title: "Job-Reihenfolge" });
    const offen = (await inboxPage()).html;
    expect(offen).toContain('action="/inbox/answers"');
    expect(offen).toContain("Aktualisieren");
    expect(panelOf(offen, "offen")).not.toContain("Job-Reihenfolge");
    expect(panelOf(offen, "laeuft")).toContain("Job-Reihenfolge"); // all panels are in the page
    const navStart = offen.indexOf('<div class="tabs"');
    const nav = offen.slice(navStart, offen.indexOf("</div>", navStart));
    const order = ["Offen (", "Später (", "Läuft (", "Verlauf ("].map((label) => nav.indexOf(label));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    const laeuft = (await inboxPage(undefined, "laeuft")).html;
    expect(panelOf(laeuft, "laeuft")).toContain("Job-Reihenfolge");
    expect(panelOf(laeuft, "laeuft")).not.toContain("Frage-Reihenfolge?");
  });
});

describe("bounded job list", () => {
  it("never pushes failed or overdue jobs out behind many healthy ones", async () => {
    const now = Date.now();
    const stmt = env.DB.prepare(
      `INSERT INTO jobs (connection_id, job, label, title, state, schedule, note, next_run_at, last_report_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, ?6, ?7, ?7)`,
    );
    const rows = [
      stmt.bind("bounded-old", "broken", "bounded-old", "kaputt", "failed", null, now - 20 * DAY),
      stmt.bind("bounded-old", "late", "bounded-old", "verspätet", "ok", now - 5 * HOUR, now - 20 * DAY),
    ];
    for (let i = 0; i < 520; i++) {
      rows.push(stmt.bind(`bounded-${Math.floor(i / 30)}`, `j${i}`, "bounded", "gesund", "ok", null, now - i));
    }
    await env.DB.batch(rows);
    const listed = await listJobs(env.DB, now - HOUR);
    expect(listed.length).toBe(500);
    // Other tests may leave their own jobs behind; what matters is that the two oldest ones
    // needing attention are listed although 500+ healthy jobs were reported after them.
    const mine = listed.filter((j) => j.connectionId === "bounded-old").map((j) => j.job).sort();
    expect(mine).toEqual(["broken", "late"]);
    await env.DB.prepare("DELETE FROM jobs WHERE connection_id LIKE 'bounded-%'").run();
  });
});

describe("time display", () => {
  it("shows the next run in German local time, winter and summer", async () => {
    const a = await agent();
    await report(a, { job: "winter", next_run_at: "2027-01-15T11:00:00Z" });
    await report(a, { job: "summer", next_run_at: "2027-07-01T10:00:00Z" });
    const { html } = await inboxPage(undefined, "laeuft");
    expect(html).toContain("Nächster Lauf: 15.01.2027, 12:00 Uhr"); // CET = UTC+1
    expect(html).toContain("Nächster Lauf: 01.07.2027, 12:00 Uhr"); // CEST = UTC+2
    expect(html).not.toContain(" UTC");
  });
});
