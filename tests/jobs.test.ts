import { beforeAll, describe, expect, it } from "vitest";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import type { Env } from "../src/env";
import { listJobs, purgeStaleJobs, reportJob, type Job } from "../src/store";
import { messagesFor } from "../src/i18n";
import { groupJobs, renderJobs } from "../src/ui";
import { dashboardVersion } from "../src/version";
import { LIMITS, validateReportStatus, type JobState } from "../src/validate";
import { ORIGIN, call, cookieHeader, csrfSession, formBody, inboxPage, installFetchMock, ownerHeaders, makeStaticToken, panelOf, rpc, staticConnectionId, staticEnv, tool } from "./helpers";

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

async function insertJob(
  a: Agent,
  job: string,
  fields: {
    title: string;
    state?: string;
    lastReportAt?: number;
    nextRunAt?: number | null;
    schedule?: string | null;
    note?: string | null;
    action?: string | null;
    url?: string | null;
  },
) {
  await env.DB.prepare(
    `INSERT INTO jobs (connection_id, job, label, title, state, schedule, note, next_run_at, last_report_at, created_at, action, url)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10, ?11)`,
  )
    .bind(
      a.ref.id,
      job,
      a.ref.label,
      fields.title,
      fields.state ?? "ok",
      fields.schedule ?? null,
      fields.note ?? null,
      fields.nextRunAt ?? null,
      fields.lastReportAt ?? Date.now(),
      fields.action ?? null,
      fields.url ?? null,
    )
    .run();
}

/** A job row for the pure grouping/rendering functions (no database). */
function job(fields: Partial<Job> & { title: string }): Job {
  return {
    connectionId: "c1",
    label: "agent-1",
    job: fields.title,
    state: "ok" as JobState,
    schedule: null,
    note: null,
    nextRunAt: null,
    lastReportAt: Date.now(),
    createdAt: Date.now(),
    action: null,
    url: null,
    ...fields,
  };
}

/** The pure render functions take a dictionary; the suite asserts the German copy (UI_LANG=de). */
const DE = messagesFor("de");

const THREAD = "0199c4e0-7f1a-4c2b-9d3e-5a6b7c8d9e0f";

/** The "Läuft" panel split at the collapsed "Läuft ohne dich" group. */
function laeuft(html: string): { needsYou: string; quiet: string } {
  const panel = panelOf(html, "laeuft");
  const at = panel.indexOf('<details class="quiet">');
  return at === -1 ? { needsYou: panel, quiet: "" } : { needsYou: panel.slice(0, at), quiet: panel.slice(at) };
}

/** The card of one job in "Braucht dich". */
function card(html: string, title: string): string {
  const { needsYou } = laeuft(html);
  const at = needsYou.indexOf(title);
  expect(at, `card ${title}`).toBeGreaterThan(-1);
  return needsYou.slice(needsYou.lastIndexOf("<article", at), needsYou.indexOf("</article>", at));
}

/** The row of one job in "Läuft ohne dich". */
function row(html: string, title: string): string {
  const { quiet } = laeuft(html);
  const at = quiet.indexOf(title);
  expect(at, `row ${title}`).toBeGreaterThan(-1);
  return quiet.slice(quiet.lastIndexOf('<details class="jrow">', at), quiet.indexOf("\n</details>", at));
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

  it("checks action like the other texts", async () => {
    const a = await agent();
    expect((await report(a, { action: "x".repeat(LIMITS.jobAction + 1) })).text).toMatch(/action is too long/);
    expect((await report(a, { action: "   " })).text).toMatch(/action must not be empty/);
    expect((await report(a, { action: "Bitte\u0007prüfen" })).text).toMatch(/control characters/);
    expect((await report(a, { action: 5 })).text).toMatch(/action must be a string/);
    const ok = await report(a, { action: `  Im Thread antworten  ` });
    expect(ok.data.action).toBe("Im Thread antworten"); // trimmed like the other fields
  });

  it("takes only allow-listed url schemes", () => {
    const base = { job: "j", title: "t", state: "ok" } as const;
    const check = (url: unknown) => validateReportStatus({ ...base, url });
    for (const url of [
      "https://example.com",
      "https://example.com/pr/42?x=1&y=2#top",
      "https://inbox.example.workers.dev/inbox?tab=laeuft",
      `codex://threads/${THREAD}`,
      `codex://threads/${"-".repeat(36)}`, // the id pattern is [0-9a-f-]{36}
      "claude://code/session/abc-123",
      "claude://claude.ai/chat/abc-123",
    ]) {
      const result = check(url);
      expect(result.ok, `${url}: ${result.ok ? "" : result.error}`).toBe(true);
      if (result.ok) expect(result.value.url).toBe(url);
    }
    for (const url of [
      "javascript:alert(1)",
      "javascript:alert(1)//https://example.com",
      "data:text/html,<script>alert(1)</script>",
      "data:text/html;base64,PHNjcmlwdD4=",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "http://example.com",
      "HTTPS://example.com",
      "hTTps://example.com",
      "https://user:pw@example.com/",
      "https://user@example.com/",
      "https://",
      "https:///path",
      "//example.com",
      "/inbox?tab=laeuft",
      "example.com",
      "codex://threads/bad",
      "codex://threads/",
      `codex://threads/${THREAD}/extra`,
      `codex://threads/${THREAD.toUpperCase()}`,
      `codex://evil/${THREAD}`,
      `codex://threads/${THREAD.slice(0, 35)}z`,
      "claude://evil/x",
      "claude://code",
      "claude://code.evil/x",
      "claude://claude.ai.evil/x",
      "claude://claude.ai@evil/x",
      "claude:evil",
      `https://example.com/" onmouseover="x`,
      "https://example.com/<script>",
      "https://exa mple.com",
      "https://example.com/ä", // non-ASCII: percent-encode it
      "https://example.com/a\\b",
      `https://example.com/${"a".repeat(LIMITS.jobUrl)}`,
      "",
      "   ",
      5,
      true,
    ]) {
      const result = check(url);
      expect(result.ok, String(url)).toBe(false);
    }
    // Both fields are optional and independent of each other.
    expect(validateReportStatus(base)).toMatchObject({ ok: true, value: { action: null, url: null } });
    expect(validateReportStatus({ ...base, url: null, action: null })).toMatchObject({ ok: true, value: { action: null, url: null } });
  });
});

describe("action and url (what to do, where)", () => {
  it("stores both, returns them and clears them on the next report without them", async () => {
    const a = await agent();
    const first = await report(a, {
      state: "waiting",
      note: "wartet auf eine Entscheidung",
      action: "Im Codex-Thread entscheiden",
      url: `codex://threads/${THREAD}`,
    });
    expect(first.isError, first.text).toBe(false);
    expect(first.data).toMatchObject({ action: "Im Codex-Thread entscheiden", url: `codex://threads/${THREAD}` });
    const stored = await env.DB.prepare("SELECT action, url FROM jobs WHERE connection_id = ?1 AND job = 'nightly'")
      .bind(a.ref.id)
      .first<{ action: string | null; url: string | null }>();
    expect(stored).toEqual({ action: "Im Codex-Thread entscheiden", url: `codex://threads/${THREAD}` });

    // A report replaces the whole entry: leaving them out means "he is not needed any more".
    const second = await report(a, { state: "ok" });
    expect(second.data).toMatchObject({ action: null, url: null });
    expect(
      await env.DB.prepare("SELECT action, url FROM jobs WHERE connection_id = ?1 AND job = 'nightly'").bind(a.ref.id).first(),
    ).toEqual({ action: null, url: null });
    const { html } = await inboxPage(undefined, "laeuft");
    expect(panelOf(html, "laeuft")).not.toContain(THREAD);
  });

  it("keeps jobs with an action in the bounded list; inside that group only recency counts", async () => {
    const now = Date.now();
    const stmt = env.DB.prepare(
      `INSERT INTO jobs (connection_id, job, label, title, state, schedule, note, next_run_at, last_report_at, created_at, action, url)
       VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, NULL, ?6, ?6, ?7, NULL)`,
    );
    const rows = [
      // The oldest job of all, but it asked him to act: no amount of newer failures may push it out.
      stmt.bind("needs-oldaction", "ask", "needs-oldaction", "alt, braucht dich", "ok", now - 20 * DAY, "Bitte im Thread antworten"),
      // The newest one with an action, and in a harmless state: older failures with an action must not outrank it.
      stmt.bind("needs-newaction", "ask", "needs-newaction", "neu, braucht dich", "ok", now, "Bitte freigeben"),
    ];
    for (let i = 0; i < 520; i++) {
      rows.push(stmt.bind(`needs-${Math.floor(i / 30)}`, `j${i}`, "needs", "gesund", i % 2 === 0 ? "failed" : "ok", now - i - 1, null));
    }
    for (let i = 0; i < 60; i++) {
      rows.push(stmt.bind(`needs-mid-${Math.floor(i / 30)}`, `m${i}`, "needs-mid", "mittel", "failed", now - 10 * DAY - i, "Bitte ansehen"));
    }
    await env.DB.batch(rows);
    const listed = await listJobs(env.DB, now);
    const mine = listed.filter((j) => j.connectionId.startsWith("needs"));
    await env.DB.prepare("DELETE FROM jobs WHERE connection_id LIKE 'needs%'").run(); // before the assertions: a failure must not leave 500+ rows behind
    expect(listed.length).toBe(500);
    const withAction = mine.filter((j) => j.action !== null);
    expect(withAction).toHaveLength(62); // all of them survived the bound
    expect(mine.slice(0, 62).every((j) => j.action !== null)).toBe(true); // ahead of every failure without one
    // Inside the group with an action, recency decides; the state does not.
    expect(withAction.map((j) => j.lastReportAt)).toEqual([...withAction.map((j) => j.lastReportAt)].sort((x, y) => y - x));
    expect(withAction[0]!.title).toBe("neu, braucht dich");
    expect(withAction[withAction.length - 1]!.title).toBe("alt, braucht dich");
  });

  it("moves the page version, so an open inbox picks up a new action or link", async () => {
    const a = await agent();
    const v0 = await dashboardVersion(env as never);
    // The way it really happens: a report. It writes last_report_at along with the two fields.
    expect((await report(a, { job: "vers", title: "Versions-Job" })).isError).toBe(false);
    const v1 = await dashboardVersion(env as never);
    expect(v1).not.toBe(v0);
    expect((await report(a, { job: "vers", title: "Versions-Job", action: "Bitte im Thread antworten" })).isError).toBe(false);
    const v2 = await dashboardVersion(env as never);
    expect(v2).not.toBe(v1);

    // And directly in the database, without a new report: presence, length and the cheap checksum
    // (first and last character) carry a changed sentence or link of the same length too.
    const set = async (column: "action" | "url", value: string | null) =>
      env.DB.prepare(`UPDATE jobs SET ${column} = ?1 WHERE connection_id = ?2 AND job = 'vers'`).bind(value, a.ref.id).run();
    await set("action", "Bitte im Thread antworten!");
    const v3 = await dashboardVersion(env as never);
    expect(v3).not.toBe(v2);
    await set("action", "Bitte im Thread antworten?"); // same length, different last character
    const v4 = await dashboardVersion(env as never);
    expect(v4).not.toBe(v3);
    await set("url", `codex://threads/${THREAD}`);
    const v5 = await dashboardVersion(env as never);
    expect(v5).not.toBe(v4);
    await set("url", `codex://threads/${THREAD.slice(0, 35)}a`); // same length, different last character
    expect(await dashboardVersion(env as never)).not.toBe(v5);
    await set("url", null);
    expect(await dashboardVersion(env as never)).toBe(v4);
  });
});

describe("grouping of the Läuft tab", () => {
  const now = 1_800_000_000_000;

  it("sorts an asked action first, then failures, then overdue runs, and keeps the rest out", () => {
    const jobs = [
      job({ title: "ruhig", lastReportAt: now - 60_000 }),
      job({ title: "spät", state: "waiting", nextRunAt: now - 2 * HOUR, lastReportAt: now - 3 * HOUR }),
      job({ title: "kaputt", state: "failed", lastReportAt: now - 10 * 60_000 }),
      job({ title: "fragt-alt", action: "Bitte entscheiden", lastReportAt: now - 2 * DAY }),
      job({ title: "fragt-neu", state: "running", action: "Bitte freigeben", lastReportAt: now - 60_000 }),
      job({ title: "knapp-spät", state: "waiting", nextRunAt: now - 30 * 60_000, lastReportAt: now - 30_000 }),
      job({ title: "pausiert", state: "paused", lastReportAt: now - 5 * DAY }),
    ];
    const { needsYou, quiet, resting } = groupJobs(jobs, now);
    expect(needsYou.map((v) => v.job.title)).toEqual(["fragt-neu", "fragt-alt", "kaputt", "spät"]);
    expect(quiet.map((v) => v.job.title)).toEqual(["knapp-spät", "ruhig"]);
    expect(resting.map((v) => v.job.title)).toEqual(["pausiert"]);
  });

  it("moves an entry to 'Ruht' by the one rule: paused 12 h, or silent 24 h without a future next run", () => {
    const titles = (jobs: Job[]) => {
      const g = groupJobs(jobs, now);
      return { quiet: g.quiet.map((v) => v.job.title), resting: g.resting.map((v) => v.job.title) };
    };
    const g = titles([
      job({ title: "pause-11h", state: "paused", lastReportAt: now - 11 * HOUR }),
      job({ title: "pause-13h", state: "paused", lastReportAt: now - 13 * HOUR }),
      job({ title: "still-23h", state: "waiting", lastReportAt: now - 23 * HOUR }),
      job({ title: "still-25h", state: "waiting", lastReportAt: now - 25 * HOUR }),
      job({ title: "running-25h", state: "running", lastReportAt: now - 25 * HOUR }),
      job({ title: "geplant-25h", state: "ok", lastReportAt: now - 25 * HOUR, nextRunAt: now + HOUR }),
      job({ title: "pause-geplant-13h", state: "paused", lastReportAt: now - 13 * HOUR, nextRunAt: now + HOUR }),
      job({ title: "pause-alt-geplant", state: "paused", lastReportAt: now - 30 * HOUR, nextRunAt: now + HOUR }),
      job({ title: "verpasst-knapp-25h", state: "waiting", lastReportAt: now - 25 * HOUR, nextRunAt: now - 30 * 60_000 }),
    ]);
    expect(g.quiet.sort()).toEqual(["geplant-25h", "pause-11h", "still-23h"].sort());
    expect(g.resting.sort()).toEqual(["pause-13h", "pause-alt-geplant", "pause-geplant-13h", "running-25h", "still-25h", "verpasst-knapp-25h"].sort());
  });

  it("never rests an entry that needs him, however silent", () => {
    const g = groupJobs(
      [
        job({ title: "fragt", state: "paused", action: "Bitte", lastReportAt: now - 9 * DAY }),
        job({ title: "kaputt", state: "failed", lastReportAt: now - 9 * DAY }),
        job({ title: "spät", state: "waiting", nextRunAt: now - 5 * HOUR, lastReportAt: now - 9 * DAY }),
      ],
      now,
    );
    expect(g.needsYou).toHaveLength(3);
    expect(g.resting).toHaveLength(0);
  });

  it("counts an action as needing him in every state, also in 'ok'", () => {
    for (const state of ["running", "ok", "failed", "waiting", "paused"] as JobState[]) {
      const { needsYou } = groupJobs([job({ title: state, state, action: "Bitte prüfen" })], now);
      expect(needsYou.map((v) => v.job.title), state).toEqual([state]);
    }
  });
});

describe("rendering of the Läuft panel", () => {
  const now = 1_800_000_000_000;

  it("says so when nothing needs him and collapses the rest with a count", () => {
    const html = renderJobs(DE, [job({ title: "A", lastReportAt: now - 60_000 }), job({ title: "B", state: "running", lastReportAt: now - 60_000 })], now, "tok");
    expect(html).toContain("Gerade braucht dich kein Job.");
    expect(html).not.toContain("Braucht dich");
    expect(html).toContain('<details class="quiet">\n<summary>Läuft ohne dich (2)</summary>');
    expect(html).not.toContain("<article");
    expect((html.match(/<details class="jrow">/g) ?? []).length).toBe(2);
  });

  it("renders 'Ruht' as its own collapsed group last, with the hint and a remove form, and keeps the others free of it", () => {
    const html = renderJobs(
      DE,
      [
        job({ title: "Aktiv", lastReportAt: now - 60_000 }),
        job({ title: "Pausiert", state: "paused", lastReportAt: now - 13 * HOUR, note: "Runde fertig" }),
        job({ title: "Vergessen", state: "waiting", lastReportAt: now - 3 * DAY }),
      ],
      now,
      "tok",
    );
    expect(html).toContain('<details class="quiet">\n<summary>Läuft ohne dich (1)</summary>');
    expect(html).toContain('<details class="quiet ruht">\n<summary>Ruht (2)</summary>');
    expect(html.indexOf("Läuft ohne dich")).toBeLessThan(html.indexOf("Ruht ("));
    expect(html.indexOf("Ruht (")).toBeLessThan(html.indexOf("Pausiert"));
    expect(html.slice(html.indexOf("Läuft ohne dich"), html.indexOf("Ruht ("))).not.toContain("Pausiert");
    expect(html).toContain("seit 13 Std. still");
    expect(html).toContain("seit 3 Tagen still");
    expect((html.match(/action="\/inbox\/jobs\/remove"/g) ?? []).length).toBe(3); // active and resting rows, never cards
    expect(html).toContain('<input type="hidden" name="csrf" value="tok"><input type="hidden" name="connection" value="c1"><input type="hidden" name="job" value="Pausiert">');
    expect(html).toContain(">Entfernen</button>");
  });

  it("names the target app of the link and sets rel only on https", () => {
    const cases: [string, string, boolean][] = [
      [`codex://threads/${THREAD}`, "In Codex öffnen", false],
      ["claude://code/session/abc", "In Claude öffnen", false],
      ["claude://claude.ai/chat/abc", "In Claude öffnen", false],
      ["https://github.com/example/repo/pull/30", "Öffnen", true],
    ];
    for (const [url, label, https] of cases) {
      const html = renderJobs(DE, [job({ title: "T", action: "Bitte entscheiden", url })], now, "tok");
      expect(html).toContain(`<a class="open" href="${url}"${https ? ' rel="noopener"' : ""}>${label}</a>`);
      expect(html.includes('rel="noopener"'), url).toBe(https);
      // Only Codex links carry the phone note (ChatGPT on iPhone reaches the thread through Codex remote access, if at all).
      expect(html.includes('class="open-note"'), url).toBe(url.startsWith("codex://"));
    }
    const codex = renderJobs(DE, [job({ title: "T", action: "Bitte entscheiden", url: `codex://threads/${THREAD}` })], now, "tok");
    expect(codex).toContain('<p class="open-note">Am iPhone führt das über die Codex-Fernsteuerung deines Computers in den Thread; ist der nicht erreichbar, bleibt es womöglich bei der Codex-Übersicht.</p>');
  });

  it("escapes the action and the link, and falls back when no action was given", () => {
    const html = renderJobs(
      DE,
      [
        job({
          title: "<b>Titel</b>",
          state: "failed",
          action: `<script>alert('x')</script> & "weiter"`,
          url: "https://example.com/?a=1&b='x'",
          note: "</p><svg onload=alert(1)>",
        }),
        job({ title: "Still", state: "waiting", nextRunAt: now - 2 * HOUR, note: "kein Lauf" }),
      ],
      now,
      "tok",
    );
    expect(html).not.toMatch(/<script|<svg|<b>/);
    expect(html).toContain("&#60;script&#62;alert(&#39;x&#39;)&#60;/script&#62; &#38; &#34;weiter&#34;");
    expect(html).toContain('href="https://example.com/?a=1&#38;b=&#39;x&#39;"');
    expect(html).toContain("Braucht dich (2)");
    expect(html).toContain("Lauf ist überfällig – prüfen, ob der Agent noch läuft"); // no action reported
    expect(html).not.toMatch(/\sstyle=/);
  });

  it("prefers a reported action over the failure fallback", () => {
    const html = renderJobs(DE, [job({ title: "T", state: "failed", action: "Log in Codex ansehen" })], now, "tok");
    expect(html).toContain('<p class="do">Log in Codex ansehen</p>');
    expect(html).not.toContain("im Chat des Agenten nachsehen");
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
        reportJob(env.DB, a.ref, { job: `c-${i}`, title: "t", state: "ok", schedule: null, note: null, nextRunAt: null, action: null, url: null }),
      ),
    );
    expect(results.filter((r) => r.kind === "stored")).toHaveLength(LIMITS.maxJobsPerConnection);
    expect(results.filter((r) => r.kind === "limit")).toHaveLength(6);
  });

  it("rate-limits reports per connection and hour bucket", async () => {
    const a = await agent();
    const input = { job: "busy", title: "t", state: "running" as const, schedule: null, note: null, nextRunAt: null, action: null, url: null };
    const now = Date.now();
    const bucket = Math.floor(now / LIMITS.reportBudgetWindowMs);
    // Seed the counter instead of sending reportBudget real reports: 600 sequential writes overran the 5 s test
    // timeout on a loaded CI runner. The last allowed report and the first refused one still run through reportJob.
    const seed = (b: number, count: number) =>
      env.DB.prepare("INSERT INTO job_report_usage (connection_id, bucket, count) VALUES (?1, ?2, ?3)").bind(a.ref.id, b, count).run();
    await seed(bucket, LIMITS.reportBudget - 1);
    expect((await reportJob(env.DB, a.ref, input, now)).kind).toBe("stored");
    expect((await reportJob(env.DB, a.ref, input, now)).kind).toBe("budget");
    // The MCP path reads the real clock; fill the following bucket too, so an hour turning mid-test cannot let it through.
    await seed(bucket + 1, LIMITS.reportBudget);
    const over = await report(a, { job: "busy" });
    expect(over.isError).toBe(true);
    expect(over.text).toMatch(/Too many status reports/);
    // A fresh hour bucket and other connections are unaffected.
    expect((await reportJob(env.DB, a.ref, input, now + 2 * HOUR)).kind).toBe("stored");
    const b = await agent();
    expect((await reportJob(env.DB, b.ref, input, now)).kind).toBe("stored");
  });
});

describe("retention of jobs", () => {
  const exists = async (a: Agent, job: string) => (await env.DB.prepare("SELECT 1 AS x FROM jobs WHERE connection_id = ?1 AND job = ?2").bind(a.ref.id, job).first()) !== null;

  it("purges jobs without a report for 7 days, keeps fresher ones", async () => {
    const a = await agent();
    await insertJob(a, "old", { title: "alt", lastReportAt: Date.now() - 8 * DAY });
    await insertJob(a, "fresh", { title: "frisch", lastReportAt: Date.now() - 6 * DAY });
    expect(await purgeStaleJobs(env.DB)).toBeGreaterThanOrEqual(1);
    expect(await exists(a, "old")).toBe(false);
    expect(await exists(a, "fresh")).toBe(true);
  });

  it("keeps a silent job whose next run is still ahead, purges one whose next run has passed", async () => {
    const a = await agent();
    await insertJob(a, "monthly", { title: "monatlich", lastReportAt: Date.now() - 20 * DAY, nextRunAt: Date.now() + 10 * DAY });
    await insertJob(a, "missed", { title: "verpasst", lastReportAt: Date.now() - 20 * DAY, nextRunAt: Date.now() - DAY });
    await purgeStaleJobs(env.DB);
    expect(await exists(a, "monthly")).toBe(true);
    expect(await exists(a, "missed")).toBe(false);
  });

  it("purge boundary on next_run_at with a fixed clock: NULL, past and equal go, future stays", async () => {
    const a = await agent();
    const now = 1_800_000_000_000;
    const old = now - 20 * DAY;
    await insertJob(a, "b-null", { title: "n", lastReportAt: old, nextRunAt: null });
    await insertJob(a, "b-past", { title: "p", lastReportAt: old, nextRunAt: now - 1 });
    await insertJob(a, "b-equal", { title: "e", lastReportAt: old, nextRunAt: now });
    await insertJob(a, "b-future", { title: "f", lastReportAt: old, nextRunAt: now + 1 });
    await purgeStaleJobs(env.DB, now);
    expect(await exists(a, "b-null")).toBe(false);
    expect(await exists(a, "b-past")).toBe(false);
    expect(await exists(a, "b-equal")).toBe(false);
    expect(await exists(a, "b-future")).toBe(true);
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

  it("puts failed and overdue jobs into 'Braucht dich' with a what-to-do line, the quiet ones below", async () => {
    const a = await agent();
    const now = Date.now();
    await insertJob(a, "calm", { title: "Zzz-Ruhig", state: "ok", lastReportAt: now - 10 * 60_000, nextRunAt: now + HOUR });
    await insertJob(a, "late", { title: "Yyy-Ueberfaellig", state: "waiting", lastReportAt: now - 3 * HOUR, nextRunAt: now - 2 * HOUR });
    await insertJob(a, "slightly", { title: "Xxx-Knapp", state: "waiting", lastReportAt: now - 3 * HOUR, nextRunAt: now - 30 * 60_000 });
    await insertJob(a, "stale", { title: "Www-Veraltet", state: "ok", lastReportAt: now - 3 * DAY });
    await insertJob(a, "stale-but-planned", { title: "Vvv-Geplant", state: "ok", lastReportAt: now - 3 * DAY, nextRunAt: now + DAY });
    await insertJob(a, "broken", { title: "Uuu-Kaputt", state: "failed", lastReportAt: now - HOUR });
    const { html } = await inboxPage(undefined, "laeuft");
    // Needs him: the overdue one and the failed one, each with the fallback sentence and the flag.
    expect(card(html, "Yyy-Ueberfaellig")).toContain("überfällig");
    expect(card(html, "Yyy-Ueberfaellig")).toContain("Lauf ist überfällig – prüfen, ob der Agent noch läuft");
    expect(card(html, "Uuu-Kaputt")).toContain("job-alert");
    expect(card(html, "Uuu-Kaputt")).toContain("Fehler – im Chat des Agenten nachsehen");
    // Runs without him: compact rows, no attention flags on the merely late or planned ones.
    expect(row(html, "Xxx-Knapp")).not.toContain("überfällig"); // only 30 min late
    expect(row(html, "Www-Veraltet")).toContain("seit 3 Tagen still");
    expect(row(html, "Vvv-Geplant")).not.toContain("Tagen still");
    expect(row(html, "Zzz-Ruhig")).not.toContain("überfällig");
    expect(row(html, "Zzz-Ruhig")).toMatch(/<span class="jn">in (1 Std\.|59 Min\.)<\/span>/); // an hour from now

    expect(row(html, "Www-Veraltet")).toContain('<span class="jn">vor 3 Tagen</span>');
    // Everything that needs him stands above everything that does not.
    const panel = panelOf(html, "laeuft");
    const pos = (t: string) => panel.indexOf(t);
    for (const quiet of ["Zzz-Ruhig", "Xxx-Knapp", "Www-Veraltet", "Vvv-Geplant"]) {
      expect(pos("Uuu-Kaputt"), quiet).toBeLessThan(pos(quiet));
      expect(pos("Yyy-Ueberfaellig"), quiet).toBeLessThan(pos(quiet));
    }
  });

  it("shows a reported action with its link in 'Braucht dich'", async () => {
    const a = await agent();
    const r = await report(a, {
      job: "codex-run",
      title: "Review von PR 42",
      state: "waiting",
      note: "wartet seit 10 Minuten",
      action: "Im Codex-Thread entscheiden, ob der Fix gemergt wird",
      url: `codex://threads/${THREAD}`,
    });
    expect(r.isError, r.text).toBe(false);
    const { html } = await inboxPage(undefined, "laeuft");
    const own = card(html, "Review von PR 42");
    expect(own).toContain('<p class="do">Im Codex-Thread entscheiden, ob der Fix gemergt wird</p>');
    expect(own).toContain(`<a class="open" href="codex://threads/${THREAD}">In Codex öffnen</a>`);
    // The agent's note is kept, but collapsed.
    expect(own).toContain("<details><summary>Details</summary>");
    expect(own).toContain("wartet seit 10 Minuten");
    expect(laeuft(html).quiet).not.toContain("Review von PR 42");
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
    const listed = await listJobs(env.DB, now);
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

describe("Ruht: counter, version, bounded list and removal", () => {
  const clearAll = () => env.DB.prepare("DELETE FROM jobs").run();
  const exists = async (connection: string, job: string) => (await env.DB.prepare("SELECT 1 AS x FROM jobs WHERE connection_id = ?1 AND job = ?2").bind(connection, job).first()) !== null;

  it("counts only 'Braucht dich' and 'Läuft ohne dich' in the tab, not 'Ruht'", async () => {
    await clearAll();
    const a = await agent();
    const now = Date.now();
    await insertJob(a, "fails", { title: "Kaputt-Job", state: "failed", lastReportAt: now - 5 * DAY });
    await insertJob(a, "active", { title: "Aktiv-Job", lastReportAt: now - HOUR });
    await insertJob(a, "paused", { title: "Pause-Job", state: "paused", lastReportAt: now - 13 * HOUR });
    await insertJob(a, "forgotten", { title: "Vergessen-Job", state: "waiting", lastReportAt: now - 3 * DAY });
    const { html } = await inboxPage(undefined, "laeuft");
    expect(html).toMatch(/data-tab="laeuft">Läuft \(2\)</);
    expect(html).toContain("Ruht (2)");
    await clearAll();
  });

  it("moves the page version when an entry starts resting by time alone", async () => {
    await clearAll();
    const a = await agent();
    const now = Date.now();
    const at = (t: number) => dashboardVersion(env as never, t);
    await insertJob(a, "p", { title: "Pause", state: "paused", lastReportAt: now });
    expect(await at(now + 11 * HOUR)).toBe(await at(now + 11 * HOUR + 60_000));
    expect(await at(now + 11 * HOUR)).not.toBe(await at(now + 13 * HOUR));
    await clearAll();
    await insertJob(a, "s", { title: "Still", state: "waiting", lastReportAt: now });
    expect(await at(now + 23 * HOUR)).not.toBe(await at(now + 25 * HOUR));
    await clearAll();
    // A future next run keeps it active, so crossing 24 h changes nothing until that run is itself past.
    await insertJob(a, "f", { title: "Geplant", state: "ok", lastReportAt: now, nextRunAt: now + 40 * HOUR });
    expect(await at(now + 23 * HOUR)).toBe(await at(now + 25 * HOUR));
    await clearAll();
  });

  it("never lets resting entries push an active job out of the bounded list", async () => {
    await clearAll();
    const now = Date.now();
    const stmt = env.DB.prepare(
      `INSERT INTO jobs (connection_id, job, label, title, state, schedule, note, next_run_at, last_report_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, NULL, ?6, ?6)`,
    );
    const rows = [stmt.bind("rest-a", "active", "rest", "aktiv", "ok", now - 20 * HOUR)];
    for (let i = 0; i < 520; i++) rows.push(stmt.bind(`rest-${Math.floor(i / 30)}`, `p${i}`, "rest", "ruht", "paused", now - 13 * HOUR - i));
    await env.DB.batch(rows);
    const listed = await listJobs(env.DB, now);
    await clearAll();
    expect(listed.length).toBe(500);
    expect(listed[0]!.job).toBe("active");
  });

  it("ranks by recency alone inside 'Braucht dich', whether or not the entry is silent", async () => {
    await clearAll();
    const now = Date.now();
    const stmt = env.DB.prepare(
      `INSERT INTO jobs (connection_id, job, label, title, state, schedule, note, next_run_at, last_report_at, created_at, action)
       VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, NULL, ?6, ?6, 'Bitte')`,
    );
    const rows = [stmt.bind("act-a", "newer", "act", "neuer", "paused", now - 13 * HOUR)];
    for (let i = 0; i < 500; i++) rows.push(stmt.bind(`act-${Math.floor(i / 30)}`, `r${i}`, "act", "aktiv", "running", now - 20 * HOUR - i));
    await env.DB.batch(rows);
    const listed = await listJobs(env.DB, now);
    await clearAll();
    expect(listed[0]!.job).toBe("newer");
    expect(listed.length).toBe(500);
  });

  describe("POST /inbox/jobs/remove", () => {
    async function remove(
      fields: Record<string, string>,
      session: Awaited<ReturnType<typeof csrfSession>>,
      options: { origin?: string | null; access?: boolean } = {},
    ) {
      const headers: Record<string, string> = {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookieHeader(session.cookies),
        ...(options.access === false ? {} : await ownerHeaders()),
      };
      if (options.origin !== null) headers.Origin = options.origin ?? ORIGIN;
      return call("/inbox/jobs/remove", { method: "POST", headers, body: formBody(fields) });
    }

    it("removes exactly the named (connection, job) pair and shows the notice", async () => {
      const a = await agent();
      const b = await agent();
      await insertJob(a, "same", { title: "Weg", state: "paused", lastReportAt: Date.now() - 13 * HOUR });
      await insertJob(a, "other", { title: "Bleibt", lastReportAt: Date.now() });
      await insertJob(b, "same", { title: "Fremd", lastReportAt: Date.now() });
      const session = await csrfSession();
      const response = await remove({ csrf: session.csrf, connection: a.ref.id, job: "same" }, session);
      expect(response.status).toBe(303);
      expect(response.headers.get("Location")).toBe("/inbox?tab=laeuft&rm=1");
      expect(await exists(a.ref.id, "same")).toBe(false);
      expect(await exists(a.ref.id, "other")).toBe(true);
      expect(await exists(b.ref.id, "same")).toBe(true);
      expect((await inboxPage(undefined, "laeuft")).html).not.toContain("Weg</span>");
      const again = await remove({ csrf: session.csrf, connection: a.ref.id, job: "same" }, session);
      expect(again.status).toBe(303); // idempotent
      expect(again.headers.get("Location")).toBe("/inbox?tab=laeuft");
      const flash = await call("/inbox?tab=laeuft&rm=1", { headers: await ownerHeaders() });
      expect(await flash.text()).toContain("Eintrag entfernt.");
    });

    it("reappears when the agent reports again", async () => {
      const a = await agent();
      await report(a, { job: "back", title: "Kommt wieder" });
      const session = await csrfSession();
      expect((await remove({ csrf: session.csrf, connection: a.ref.id, job: "back" }, session)).status).toBe(303);
      expect(await exists(a.ref.id, "back")).toBe(false);
      await report(a, { job: "back", title: "Kommt wieder" });
      expect(await exists(a.ref.id, "back")).toBe(true);
    });

    it("rejects without Access, with a foreign or missing Origin, with a wrong token, and with malformed ids", async () => {
      const a = await agent();
      await insertJob(a, "keep", { title: "Bleibt", lastReportAt: Date.now() });
      const session = await csrfSession();
      const ok = { csrf: session.csrf, connection: a.ref.id, job: "keep" };
      expect((await remove(ok, session, { access: false })).status).toBe(401);
      expect((await remove(ok, session, { origin: "https://evil.example" })).status).toBe(403);
      expect((await remove(ok, session, { origin: "null" })).status).toBe(403);
      expect((await remove(ok, session, { origin: null })).status).toBe(403);
      expect((await remove({ ...ok, csrf: "A".repeat(43) }, session)).status).toBe(403);
      expect((await remove({ connection: ok.connection, job: ok.job }, session)).status).toBe(403);
      expect((await remove({ ...ok, connection: "x" }, session)).status).toBe(400);
      expect((await remove({ ...ok, job: "a b" }, session)).status).toBe(400);
      expect((await remove({ csrf: session.csrf, connection: a.ref.id }, session)).status).toBe(400);
      expect(await exists(a.ref.id, "keep")).toBe(true);
      expect((await call("/inbox/jobs/remove", { headers: await ownerHeaders() })).status).toBe(405);
    });
  });
});
