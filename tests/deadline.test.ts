import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import type { Env } from "../src/env";
import { messagesFor } from "../src/i18n";
import { reminderText } from "../src/push";
import { answerItem, claimReminderDay, dueReminder, isExpired, listInbox, setSnoozed, type Item } from "../src/store";
import { berlinDayKey, berlinHour, dayLabel, formatDeadline, formatTime } from "../src/time";
import { LIMITS, validateAsk } from "../src/validate";
import { dashboardVersion } from "../src/version";
import {
  ORIGIN,
  call,
  csrfSession,
  inboxPage,
  installFetchMock,
  makeStaticToken,
  ownerHeaders,
  panelOf,
  postAnswer,
  shiftTime,
  staticEnv,
  tool,
} from "./helpers";

beforeAll(() => {
  installFetchMock();
});

/** The suite asserts the German copy (UI_LANG=de in vitest.config.ts); the pure helpers take the dictionary. */
const DE = messagesFor("de");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function agent() {
  const t = await makeStaticToken();
  return { ...t, env: staticEnv(t) };
}
type Agent = Awaited<ReturnType<typeof agent>>;

async function ask(a: Agent, args: Record<string, unknown> = {}) {
  const result = await tool(a.token, "ask", { question: `Frage ${crypto.randomUUID().slice(0, 6)}`, context: "Kontext", ...args }, a.env);
  expect(result.isError, result.text).toBe(false);
  return result.data.id as string;
}

const ids = (items: Item[]) => items.map((item) => item.id);
const article = (html: string, id: string) => {
  const start = html.indexOf(`id="item-${id}"`);
  expect(start, `item ${id} not rendered`).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</article>", start));
};
function tabCounts(html: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of html.matchAll(/<a href="\/inbox\?tab=(\w+)"[^>]*>[^<(]+\((\d+)\)<\/a>/g)) out[m[1]!] = Number(m[2]);
  return out;
}

// ---------------------------------------------------------------- validation

describe("ask deadline and if_no_answer validation", () => {
  const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
  const check = (args: Record<string, unknown>) => validateAsk({ question: "q", context: "c", ...args }, NOW);
  const errorOf = (args: Record<string, unknown>): string => {
    const result = check(args);
    expect(result.ok, JSON.stringify(args)).toBe(false);
    return result.ok ? "" : result.error;
  };

  it("refuses a deadline in the past, including the current instant", () => {
    expect(errorOf({ deadline: new Date(NOW - 1000).toISOString() })).toMatch(/deadline must be in the future/);
    expect(errorOf({ deadline: new Date(NOW).toISOString() })).toMatch(/deadline must be in the future/);
    expect(errorOf({ deadline: "2020-01-01T10:00:00+01:00" })).toMatch(/deadline must be in the future/);
  });

  it("refuses a deadline more than 60 days ahead and accepts one just inside", () => {
    expect(errorOf({ deadline: new Date(NOW + 61 * DAY).toISOString() })).toMatch(/at most 60 days ahead/);
    expect(errorOf({ deadline: new Date(NOW + LIMITS.deadlineMaxAheadMs + 1000).toISOString() })).toMatch(/at most 60 days ahead/);
    const inside = check({ deadline: new Date(NOW + LIMITS.deadlineMaxAheadMs - 1000).toISOString() });
    expect(inside.ok).toBe(true);
  });

  it("insists on an ISO 8601 date-time with offset or Z", () => {
    for (const bad of [
      "2026-12-11T14:00:00", // no offset
      "2026-12-11T14:00:00 +01:00",
      "2026-12-11 14:00:00+01:00",
      "11.12.2026 14:00",
      "morgen 14 Uhr",
      "2027-02-30T10:00:00Z", // no such day
      "2027-13-01T10:00:00Z",
      "2027-01-01T25:00:00Z",
      "",
    ]) {
      expect(errorOf({ deadline: bad }), bad).toMatch(/ISO 8601 date-time with offset or Z/);
    }
    expect(errorOf({ deadline: 1797000000000 })).toMatch(/deadline must be an ISO 8601 string/);
  });

  it("accepts an offset and a Z deadline and stores the instant", () => {
    const withOffset = check({ deadline: "2026-12-11T14:00:00+01:00" });
    expect(withOffset.ok && withOffset.value.deadlineAt).toBe(Date.UTC(2026, 11, 11, 13, 0, 0));
    const withZ = check({ deadline: " 2026-12-11T13:00:00Z " });
    expect(withZ.ok && withZ.value.deadlineAt).toBe(Date.UTC(2026, 11, 11, 13, 0, 0));
    const none = check({});
    expect(none.ok && none.value.deadlineAt).toBeNull();
    expect(none.ok && none.value.ifNoAnswer).toBeNull();
  });

  it("takes if_no_answer only together with a deadline, and bounds its length", () => {
    expect(errorOf({ if_no_answer: "Ich nehme Variante A." })).toMatch(/if_no_answer requires a deadline/);
    expect(errorOf({ deadline: "2026-12-11T14:00:00+01:00", if_no_answer: "x".repeat(LIMITS.ifNoAnswer + 1) })).toMatch(/too long/);
    expect(errorOf({ deadline: "2026-12-11T14:00:00+01:00", if_no_answer: "" })).toMatch(/must not be empty/);
    expect(errorOf({ deadline: "2026-12-11T14:00:00+01:00", if_no_answer: "a\u0000b" })).toMatch(/control characters/);
    const good = check({ deadline: "2026-12-11T14:00:00+01:00", if_no_answer: "  Ich nehme Variante A.  " });
    expect(good.ok && good.value.ifNoAnswer).toBe("Ich nehme Variante A.");
  });

  it("rejects the fields through the ask tool and echoes an accepted deadline", async () => {
    const a = await agent();
    const past = await tool(a.token, "ask", { question: "q", context: "c", deadline: "2020-01-01T10:00:00Z" }, a.env);
    expect(past.isError).toBe(true);
    expect(past.text).toMatch(/deadline must be in the future/);
    const at = Date.now() + 3 * HOUR;
    const created = await tool(
      a.token,
      "ask",
      { question: "Mit Frist", context: "c", deadline: new Date(at).toISOString(), if_no_answer: "Ich warte nicht länger." },
      a.env,
    );
    expect(created.isError).toBe(false);
    expect(Date.parse(created.data.deadline)).toBe(at);
    const row = await env.DB.prepare("SELECT deadline_at, if_no_answer FROM items WHERE id = ?1").bind(created.data.id).first<{
      deadline_at: number;
      if_no_answer: string;
    }>();
    expect(row).toEqual({ deadline_at: at, if_no_answer: "Ich warte nicht länger." });
  });
});

// ---------------------------------------------------------------- Berlin time

describe("Berlin time helpers", () => {
  it("formats a deadline as weekday, date and time", () => {
    expect(formatDeadline(DE, Date.UTC(2026, 11, 11, 13, 0))).toBe("Fr., 11.12., 14:00 Uhr");
    expect(formatDeadline(DE, Date.UTC(2026, 6, 11, 12, 0))).toBe("Sa., 11.07., 14:00 Uhr");
    // The existing full format is unchanged.
    expect(formatTime(DE, Date.UTC(2026, 11, 11, 13, 0))).toBe("11.12.2026, 14:00 Uhr");
  });

  it("reads the Berlin hour in winter and in summer", () => {
    expect(berlinHour(Date.UTC(2026, 11, 11, 7, 0))).toBe(8); // CET
    expect(berlinHour(Date.UTC(2026, 11, 11, 6, 0))).toBe(7);
    expect(berlinHour(Date.UTC(2026, 6, 11, 6, 0))).toBe(8); // CEST
    expect(berlinHour(Date.UTC(2026, 6, 11, 7, 0))).toBe(9);
    expect(berlinHour(Date.UTC(2026, 11, 11, 23, 0))).toBe(0);
  });

  it("keys the Berlin calendar day, also across the UTC date boundary", () => {
    expect(berlinDayKey(Date.UTC(2026, 11, 11, 7, 0))).toBe("2026-12-11");
    expect(berlinDayKey(Date.UTC(2026, 11, 10, 23, 30))).toBe("2026-12-11"); // 00:30 Berlin
    expect(berlinDayKey(Date.UTC(2026, 6, 11, 22, 30))).toBe("2026-07-12"); // 00:30 Berlin (CEST)
  });

  it("names a past day by weekday inside a week and by date before that", () => {
    const now = Date.UTC(2026, 11, 10, 8, 0);
    expect(dayLabel(DE, Date.UTC(2026, 11, 7, 10, 0), now)).toBe("Mo.");
    expect(dayLabel(DE, Date.UTC(2026, 11, 9, 23, 30), now)).toBe("Do."); // 00:30 Berlin, next day
    expect(dayLabel(DE, Date.UTC(2026, 11, 1, 10, 0), now)).toBe("01.12.");
  });
});

// ---------------------------------------------------------------- expiry

describe("expiry is derived, not stored", () => {
  it("moves an open question out of the inbox lists into the history when its deadline passes", async () => {
    const a = await agent();
    const id = await ask(a, { deadline: new Date(Date.now() + HOUR).toISOString(), if_no_answer: "Ich nehme Variante A." });
    const now = Date.now();

    const before = await listInbox(env.DB, now);
    expect(ids(before.active)).toContain(id);
    expect(ids(before.history)).not.toContain(id);

    const after = await listInbox(env.DB, now + 2 * HOUR);
    expect(ids(after.active)).not.toContain(id);
    expect(ids(after.history)).toContain(id);
    expect(after.activeTotal).toBe(before.activeTotal - 1);
    expect((await env.DB.prepare("SELECT status FROM items WHERE id = ?1").bind(id).first<{ status: string }>())!.status).toBe("open");
  });

  it("treats a parked question the same way and keeps answered ones out of it", async () => {
    const a = await agent();
    const parked = await ask(a, { deadline: new Date(Date.now() + HOUR).toISOString() });
    expect(await setSnoozed(env.DB, parked, true)).toBe(true);
    const answered = await ask(a, { deadline: new Date(Date.now() + HOUR).toISOString() });
    expect((await answerItem(env.DB, answered, "ja")).ok).toBe(true);

    const later = await listInbox(env.DB, Date.now() + 2 * HOUR);
    expect(ids(later.snoozed)).not.toContain(parked);
    expect(ids(later.history)).toContain(parked);
    // The answered one is history because it is answered, not because of its deadline.
    const answeredItem = later.history.find((item) => item.id === answered)!;
    expect(isExpired(answeredItem, Date.now() + 2 * HOUR)).toBe(false);
    expect(answeredItem.status).toBe("answered");
  });

  it("the human can no longer answer or park an expired question", async () => {
    const a = await agent();
    const id = await ask(a, { deadline: new Date(Date.now() + HOUR).toISOString() });
    const past = Date.now() + 2 * HOUR;
    const refused = await answerItem(env.DB, id, "zu spät", past);
    expect(refused).toEqual({ ok: false, status: "open", expired: true });
    expect(await setSnoozed(env.DB, id, true, past)).toBe(false);
    const row = await env.DB.prepare("SELECT status, answer, snoozed_at FROM items WHERE id = ?1").bind(id).first<{
      status: string;
      answer: string | null;
      snoozed_at: number | null;
    }>();
    expect(row).toEqual({ status: "open", answer: null, snoozed_at: null });
  });

  it("check_answers lists expired questions separately, withdraw still works, mark_done explains itself", async () => {
    const a = await agent();
    const open = await ask(a, { question: "Ohne Frist", context: "c" });
    const expiring = await ask(a, {
      question: "Mit Frist",
      context: "c",
      deadline: new Date(Date.now() + HOUR).toISOString(),
      if_no_answer: "Ich nehme Variante A.",
    });
    const restore = shiftTime(2 * HOUR);
    try {
      const check = await tool(a.token, "check_answers", {}, a.env);
      expect(check.data.open.map((o: { id: string }) => o.id)).toEqual([open]);
      expect(check.data.expired).toHaveLength(1);
      expect(check.data.expired[0]).toMatchObject({ id: expiring, status: "expired", if_no_answer: "Ich nehme Variante A." });
      expect(typeof check.data.expired[0].deadline).toBe("string");
      expect(check.data.expired_note).toMatch(/withdraw/);

      const withdrawn = await tool(a.token, "withdraw", { id: expiring }, a.env);
      expect(withdrawn.isError).toBe(false);
      expect(withdrawn.data).toMatchObject({ status: "withdrawn" });
      const after = await tool(a.token, "check_answers", {}, a.env);
      expect(after.data.expired).toEqual([]);
      expect(after.data).not.toHaveProperty("expired_note");
    } finally {
      restore();
    }
  });

  it("mark_done on an expired question keeps the note and closes it, repeatably", async () => {
    const a = await agent();
    const id = await ask(a, { question: "Mit Frist", context: "c", deadline: new Date(Date.now() + HOUR).toISOString() });
    const restore = shiftTime(2 * HOUR);
    try {
      const done = await tool(a.token, "mark_done", { id, result: "Variante A genommen." }, a.env);
      expect(done.isError, done.text).toBe(false);
      expect(done.data).toMatchObject({ id, status: "withdrawn", expired: true, already_done: false });
      expect(done.data.note).toMatch(/deadline passed without an answer/);
      const row = await env.DB.prepare("SELECT status, answer, result, withdrawn_at FROM items WHERE id = ?1").bind(id).first<{
        status: string;
        answer: string | null;
        result: string | null;
        withdrawn_at: number | null;
      }>();
      expect(row).toMatchObject({ status: "withdrawn", answer: null, result: "Variante A genommen." });
      expect(row!.withdrawn_at).not.toBeNull();

      // Repeating the identical call is harmless; a different note is refused.
      const again = await tool(a.token, "mark_done", { id, result: "Variante A genommen." }, a.env);
      expect(again.isError).toBe(false);
      expect(again.data).toMatchObject({ status: "withdrawn", already_done: true });
      const other = await tool(a.token, "mark_done", { id, result: "etwas anderes" }, a.env);
      expect(other.isError).toBe(true);
      expect(other.text).toMatch(/item is withdrawn/);

      // The human sees what the agent did with it.
      const { html } = await inboxPage(await ownerHeaders(), "verlauf");
      expect(panelOf(html, "verlauf")).toContain("Variante A genommen.");
    } finally {
      restore();
    }
  });

  it("an identical re-ask after the deadline returns the expired item and says so", async () => {
    const a = await agent();
    const args = { question: "Noch mal dasselbe", context: "c", deadline: new Date(Date.now() + HOUR).toISOString() };
    const first = await tool(a.token, "ask", args, a.env);
    expect(first.isError).toBe(false);
    const restore = shiftTime(2 * HOUR);
    try {
      const again = await tool(a.token, "ask", { ...args, deadline: new Date(Date.now() + HOUR).toISOString() }, a.env);
      expect(again.data).toMatchObject({ id: first.data.id, deduplicated: true, status: "expired" });
      expect(again.data.note).toMatch(/deadline has passed/);
      // The stored deadline stays the one of the queued question.
      expect(again.data.deadline).toBe(first.data.deadline);
    } finally {
      restore();
    }
  });
});

// ---------------------------------------------------------------- UI

describe("inbox shows deadlines", () => {
  it("renders the deadline and the fallback on an open card, with emphasis inside 24 hours", async () => {
    const a = await agent();
    const soon = await ask(a, { deadline: new Date(Date.now() + 2 * HOUR).toISOString(), if_no_answer: "Ich nehme Variante A." });
    const far = await ask(a, { deadline: new Date(Date.now() + 5 * DAY).toISOString() });
    const { html } = await inboxPage();
    const offen = panelOf(html, "offen");

    const soonCard = article(offen, soon);
    expect(soonCard).toMatch(/<span class="due due-soon">Frist: \w{2}\., \d{2}\.\d{2}\., \d{2}:\d{2} Uhr<\/span>/);
    expect(soonCard).toContain('<p class="noans">Ohne Antwort: Ich nehme Variante A.</p>');

    const farCard = article(offen, far);
    expect(farCard).toContain('<span class="due">Frist: ');
    expect(farCard).not.toContain("due-soon");
    expect(farCard).not.toContain("Ohne Antwort");
  });

  it("escapes the fallback sentence", async () => {
    const a = await agent();
    const id = await ask(a, { deadline: new Date(Date.now() + 2 * HOUR).toISOString(), if_no_answer: '<script>alert("x")</script>' });
    const { html } = await inboxPage();
    expect(html).not.toContain("<script>alert");
    expect(article(panelOf(html, "offen"), id)).toContain("&#60;script&#62;");
  });

  it("shows an expired question in the history as 'Verfallen' with its deadline, and counts it there", async () => {
    const a = await agent();
    const id = await ask(a, { deadline: new Date(Date.now() + HOUR).toISOString(), if_no_answer: "Ich nehme Variante A." });
    const before = tabCounts((await inboxPage()).html);

    const restore = shiftTime(2 * HOUR);
    try {
      const { html } = await inboxPage(await ownerHeaders());
      expect(panelOf(html, "offen")).not.toContain(`id="item-${id}"`);
      const verlauf = panelOf(html, "verlauf");
      expect(verlauf).toContain('<span class="badge badge-expired">Verfallen</span>');
      expect(verlauf).toMatch(/&middot; Frist <span class="mono">\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} Uhr<\/span>/);
      expect(verlauf).toContain('<p class="meta">Nicht mehr beantwortbar.</p>');
      expect(verlauf).toContain("Ohne Antwort: Ich nehme Variante A.");
      // The tab counters follow the lists, which no longer hold the expired questions (other tests
      // of this file left items with short deadlines, so the counts move by more than one).
      const after = tabCounts(html);
      const inbox = await listInbox(env.DB, Date.now());
      expect(after.offen).toBe(inbox.activeTotal);
      expect(after.verlauf).toBe(inbox.history.length);
      expect(after.offen).toBeLessThan(before.offen!);
      expect(after.verlauf).toBeGreaterThan(before.verlauf!);
    } finally {
      restore();
    }
  });

  it("refuses an answer that is submitted after the deadline passed", async () => {
    const a = await agent();
    const id = await ask(a, { deadline: new Date(Date.now() + HOUR).toISOString() });
    const session = await csrfSession();
    const restore = shiftTime(2 * HOUR);
    try {
      const response = await postAnswer(id, { text: "zu spät" }, session);
      expect(response.status).toBe(303);
      const params = new URL(response.headers.get("Location")!, ORIGIN).searchParams;
      expect(params.get("exp")).toBe("1");
      expect(params.get("ans")).toBeNull();
      const row = await env.DB.prepare("SELECT status, answer FROM items WHERE id = ?1").bind(id).first<{ status: string; answer: string | null }>();
      expect(row).toEqual({ status: "open", answer: null });
      // The flash text names it.
      const { html } = await call(`/inbox?${params}`, { headers: await ownerHeaders() }).then(async (r) => ({ html: await r.text() }));
      expect(html).toContain("Frist abgelaufen");
    } finally {
      restore();
    }
  });
});

// ---------------------------------------------------------------- version fingerprint

describe("version fingerprint", () => {
  it("changes when a deadline passes and when one moves inside the next 24 hours", async () => {
    // The deadlines of the earlier tests would cross the same thresholds, which is exactly what the
    // control below must rule out: start from an empty table (nothing after this block needs those rows).
    await env.DB.prepare("DELETE FROM items").run();
    const a = await agent();
    const at = (t: number) => dashboardVersion(env as never, t);
    const now = Date.now();
    // Control: without a deadline in play the fingerprint does not depend on these instants, so a
    // difference below can only come from the deadline aggregates.
    expect(await at(now)).toBe(await at(now + 2 * HOUR));
    expect(await at(now)).toBe(await at(now + 7 * HOUR));

    await ask(a, { deadline: new Date(now + HOUR).toISOString() });
    expect(await at(now + 2 * HOUR)).not.toBe(await at(now));

    // The 24-hour emphasis on its own: this question expires in neither of the two instants, so
    // only the "due soon" aggregate can move the fingerprint.
    await env.DB.prepare("DELETE FROM items").run();
    await ask(a, { deadline: new Date(now + 30 * HOUR).toISOString() });
    expect(await at(now + 7 * HOUR)).not.toBe(await at(now));
  });

  it("the page embeds the fingerprint and /inbox/version answers with the current one", async () => {
    const { html } = await inboxPage();
    const stamped = /<meta name="pf-version" content="([a-f0-9]{16})">/.exec(html)?.[1];
    expect(stamped).toBeDefined();
    const live = (await (await call("/inbox/version", { headers: await ownerHeaders() })).json()) as { v: string };
    expect(live.v).toBe(stamped);
  });
});

// ---------------------------------------------------------------- daily reminder

describe("daily reminder", () => {
  // This block counts all waiting questions, so it starts from an empty table (storage is per test file).
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM items").run();
  });

  const NOW = Date.UTC(2026, 11, 11, 7, 0, 0); // 08:00 Berlin, winter
  async function insertOpen(options: { ageMs: number; snoozed?: boolean; deadlineAt?: number } = { ageMs: 2 * DAY }): Promise<string> {
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, created_at, snoozed_at, deadline_at)
       VALUES (?1, 'static-x', 'x', ?2, 'c', ?1, 'open', ?3, ?4, ?5)`,
    )
      .bind(id, `q-${id}`, NOW - options.ageMs, options.snoozed ? NOW - HOUR : null, options.deadlineAt ?? null)
      .run();
    return id;
  }

  it("fires only when a question has waited longer than 20 hours", async () => {
    expect(await dueReminder(env.DB, NOW)).toBeNull();
    await insertOpen({ ageMs: 19 * HOUR });
    expect(await dueReminder(env.DB, NOW)).toBeNull();
    await insertOpen({ ageMs: 21 * HOUR });
    expect(await dueReminder(env.DB, NOW)).toEqual({ count: 2, oldestAt: NOW - 21 * HOUR });
  });

  it("ignores parked and expired questions, in the count and as the trigger", async () => {
    await insertOpen({ ageMs: 3 * DAY, snoozed: true });
    await insertOpen({ ageMs: 4 * DAY, deadlineAt: NOW - HOUR });
    expect(await dueReminder(env.DB, NOW)).toBeNull();
    const waiting = await insertOpen({ ageMs: 25 * HOUR, deadlineAt: NOW + DAY });
    expect(await dueReminder(env.DB, NOW)).toEqual({ count: 1, oldestAt: NOW - 25 * HOUR });
    await env.DB.prepare("UPDATE items SET status = 'withdrawn', withdrawn_at = ?2 WHERE id = ?1").bind(waiting, NOW).run();
    expect(await dueReminder(env.DB, NOW)).toBeNull();
  });

  it("claims the Berlin day exactly once and prunes old claims", async () => {
    expect(await claimReminderDay(env.DB, berlinDayKey(NOW), NOW)).toBe(true);
    expect(await claimReminderDay(env.DB, berlinDayKey(NOW), NOW + 60_000)).toBe(false);
    expect(await claimReminderDay(env.DB, berlinDayKey(NOW + DAY), NOW + DAY)).toBe(true);
    const days = (await env.DB.prepare("SELECT day FROM reminder_log ORDER BY day").all<{ day: string }>()).results.map((r) => r.day);
    expect(days).toEqual(["2026-12-11", "2026-12-12"]);
    // A claim ten days later leaves only itself and the ones from the last week.
    expect(await claimReminderDay(env.DB, berlinDayKey(NOW + 10 * DAY), NOW + 10 * DAY)).toBe(true);
    const left = (await env.DB.prepare("SELECT day FROM reminder_log ORDER BY day").all<{ day: string }>()).results.map((r) => r.day);
    expect(left).toEqual(["2026-12-21"]);
  });

  it("says how many wait and since when, in German", () => {
    expect(reminderText(DE, 3, Date.UTC(2026, 11, 7, 10, 0), NOW)).toEqual({
      title: "3 Fragen warten auf dich",
      body: "Älteste seit Mo. · Tippen zum Antworten.",
    });
    expect(reminderText(DE, 1, Date.UTC(2026, 11, 10, 10, 0), NOW)).toEqual({
      title: "1 Frage wartet auf dich",
      body: "Seit Do. · Tippen zum Antworten.",
    });
    expect(reminderText(DE, 12, Date.UTC(2026, 10, 30, 10, 0), NOW).body).toBe("Älteste seit 30.11. · Tippen zum Antworten.");
  });

  async function runCron(cron: string, scheduledTime: number): Promise<void> {
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ cron, scheduledTime }), env as unknown as Env, ctx);
    await waitOnExecutionContext(ctx);
  }

  it("runs retention on every other schedule and never on a reminder cron", async () => {
    const stale = async () => {
      const id = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, withdrawn_at, created_at)
         VALUES (?1, 'static-x', 'x', 'alt', 'c', ?1, 'withdrawn', ?2, ?2)`,
      )
        .bind(id, Date.now() - 200 * DAY)
        .run();
      return id;
    };
    const exists = async (id: string) => (await env.DB.prepare("SELECT 1 AS x FROM items WHERE id = ?1").bind(id).first()) !== null;

    const keptByReminder = await stale();
    await runCron("0 6 * * *", NOW);
    await runCron("0 7 * * *", NOW);
    expect(await exists(keptByReminder)).toBe(true);

    await runCron("17 3 * * *", NOW);
    expect(await exists(keptByReminder)).toBe(false);

    // An unknown schedule keeps the cleanup rather than dropping it silently.
    const other = await stale();
    await runCron("5 5 * * *", NOW);
    expect(await exists(other)).toBe(false);
  });
});
