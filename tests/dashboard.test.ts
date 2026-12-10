import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { fingerprint, PER_AGENT_LIMIT, weeklyQuestionCounts, type Inbox } from "../src/store";
import { agentRows } from "../src/ui";
import { LIMITS } from "../src/validate";
import { dashboardVersion } from "../src/version";
import { sha256Hex } from "../src/util";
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
  postBulk,
  staticEnv,
  tool,
} from "./helpers";

beforeAll(() => {
  installFetchMock();
});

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

/** The other tests of this file leave open items behind, so tab numbers are compared as differences. */
function tabCounts(html: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of html.matchAll(/<a href="\/inbox\?tab=(\w+)"[^>]*>[^<(]+\((\d+)\)<\/a>/g)) out[m[1]!] = Number(m[2]);
  return out;
}

const flags = (response: Response) => new URL(response.headers.get("Location")!, ORIGIN).searchParams;
const status = (id: string) =>
  env.DB.prepare("SELECT status, answer, snoozed_at FROM items WHERE id = ?1").bind(id).first<{ status: string; answer: string | null; snoozed_at: number | null }>();

describe("bulk answers", () => {
  it("answers several items at once, skips untouched ones and reports a summary", async () => {
    const a = await agent();
    const [one, two, three, empty] = [
      await ask(a, { options: ["ja", "nein"] }),
      await ask(a),
      await ask(a),
      await ask(a),
    ];
    const session = await csrfSession();
    const response = await postBulk(
      {
        [`choice-${one}`]: "1",
        [`text-${one}`]: "weil teuer",
        [`text-${two}`]: "  zwei  ",
        [`text-${three}`]: "drei",
        [`text-${empty}`]: "   ", // whitespace only: untouched
        tab: "offen",
      },
      session,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/inbox?tab=offen&ans=3");
    expect((await status(one))!.answer).toBe("nein\n\nweil teuer");
    expect((await status(two))!.answer).toBe("zwei");
    expect((await status(three))!.answer).toBe("drei");
    expect((await status(empty))!.status).toBe("open");

    const page = await call(response.headers.get("Location")!, { headers: await ownerHeaders() });
    expect(await page.text()).toContain("3 Antworten gesendet.");
  });

  it("reports answered and withdrawn items without overwriting them", async () => {
    const a = await agent();
    const [fresh, answered, withdrawn] = [await ask(a), await ask(a), await ask(a)];
    await postAnswer(answered, { text: "erste" });
    await tool(a.token, "withdraw", { id: withdrawn }, a.env);
    const response = await postBulk({
      [`text-${fresh}`]: "neu",
      [`text-${answered}`]: "zweite",
      [`text-${withdrawn}`]: "zu spaet",
    });
    expect(response.headers.get("Location")).toBe("/inbox?tab=offen&ans=1&dup=1&wd=1");
    expect((await status(answered))!.answer).toBe("erste");
    expect(await status(withdrawn)).toMatchObject({ status: "withdrawn", answer: null });
    const page = await (await call(response.headers.get("Location")!, { headers: await ownerHeaders() })).text();
    expect(page).toContain("1 Antwort gesendet. 1 Frage war schon beantwortet. 1 Frage wurde vom Agenten zurückgezogen.");
  });

  it("validates everything first: one bad item changes nothing", async () => {
    const a = await agent();
    const [good, badChoice, tooLong, control] = [await ask(a, { options: ["ja", "nein"] }), await ask(a, { options: ["ja", "nein"] }), await ask(a), await ask(a)];
    const session = await csrfSession();
    for (const bad of [
      { [`choice-${badChoice}`]: "7" },
      { [`choice-${badChoice}`]: "-1" },
      { [`choice-${badChoice}`]: "1.5" },
      { [`text-${tooLong}`]: "x".repeat(LIMITS.answer + 1) },
      { [`text-${control}`]: "a\u0000b" },
    ]) {
      const response = await postBulk({ [`choice-${good}`]: "0", ...bad }, session);
      expect(response.status, JSON.stringify(Object.keys(bad))).toBe(400);
    }
    expect((await status(good))!.status).toBe("open");
    // Unknown item and nothing-to-send.
    expect((await postBulk({ [`text-${crypto.randomUUID()}`]: "x" }, session)).status).toBe(404);
    expect((await postBulk({ [`text-${good}`]: "  " }, session)).status).toBe(400);
    expect((await postBulk({ "text-not-a-uuid": "x" }, session)).status).toBe(400);
  });

  it("bounds the number of answers per request", async () => {
    const session = await csrfSession();
    const ids = Array.from({ length: LIMITS.maxBulkItems + 1 }, () => crypto.randomUUID());
    const response = await postBulk(Object.fromEntries(ids.map((id) => [`text-${id}`, "x"])), session);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(`höchstens ${LIMITS.maxBulkItems}`);
  });

  it("is protected by Origin, token and Access like every other POST", async () => {
    const a = await agent();
    const id = await ask(a);
    const session = await csrfSession();
    expect((await postBulk({ [`text-${id}`]: "x" }, session, { origin: null })).status).toBe(403);
    expect((await postBulk({ [`text-${id}`]: "x" }, session, { origin: "https://evil.example" })).status).toBe(403);
    expect((await postBulk({ [`text-${id}`]: "x", csrf: "A".repeat(43) }, session)).status).toBe(403);
    expect((await postBulk({ [`text-${id}`]: "x" }, session, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect((await call("/inbox/answers", { method: "POST", headers: { Origin: ORIGIN } })).status).toBe(401);
    expect((await call("/inbox/answer", { method: "POST", headers: await ownerHeaders() })).status).toBe(404); // old endpoint is gone
    expect((await status(id))!.status).toBe("open");
  });

  it("renders one form with per-item fields, no pre-selection and the suggestion button only where it can act", async () => {
    const a = await agent();
    const withRec = await ask(a, { question: "Mit Vorschlag", options: ["A", "B"], recommendation: "B" });
    const { html } = await inboxPage();
    const offen = panelOf(html, "offen");
    expect(offen.match(/<form /g)).toHaveLength(1); // one form per question panel
    expect(html).toContain(`name="choice-${withRec}" value="1" data-rec> B <span class="rec">Empfohlen</span>`);
    expect(html).toContain(`name="text-${withRec}"`);
    expect(html).toContain('<button type="submit">Antworten senden</button>');
    expect(offen).toContain('<button type="button" class="secondary take-suggestions" hidden>Alle Vorschläge übernehmen</button>');
    expect(html).toContain('<script src="/inbox/bulk.js" defer></script>');
    expect(html).not.toMatch(/\schecked[\s>]/); // a suggestion is never selected for the user
  });
});

describe("page scripts", () => {
  it("shows the keyboard hint only with the question list, not on other tabs", async () => {
    const a = await agent();
    await ask(a, { options: ["A", "B"] });
    for (const tab of [undefined, "laeuft", "verlauf"]) {
      const { html } = await inboxPage(undefined, tab);
      expect(panelOf(html, "offen")).toContain('class="kb-hint"');
      expect(panelOf(html, "laeuft")).not.toContain('class="kb-hint"');
      expect(panelOf(html, "verlauf")).not.toContain('class="kb-hint"');
    }
  });

  it("reloads over a started answer and puts it back; waits only for a recording", async () => {
    const push = await (await call("/inbox/push.js", { headers: await ownerHeaders() })).text();
    // No silent block and no manual reload: only a running recording holds the refresh, until it ends.
    expect(push).toContain("if (isBusy()) {");
    expect(push).not.toContain("hasInput");
    expect(push).toContain('document.addEventListener("pf-busy", () => {\n    if (pending && !isBusy()) refresh(pending.hash, pending.gotoOffen);');
    // Drafts are keyed by field name (which carries the question id) and restored on load.
    expect(push).toContain("const DRAFT_FIELD = /^(choice|text|later|back)-[A-Za-z0-9-]{1,64}$/;");
    expect(push).toContain("restoreDraft();");
    expect(push).toContain('sessionStorage.setItem(DRAFT_KEY');
    const voice = await (await call("/inbox/voice.js", { headers: await ownerHeaders() })).text();
    expect(voice).toContain('document.dispatchEvent(new Event("pf-busy"))');
    const html = (await inboxPage()).html;
    expect(html).not.toContain("stale-notice");
  });

  it("a notification click lands on the Offen tab; background refreshes keep the tab", async () => {
    const push = await (await call("/inbox/push.js", { headers: await ownerHeaders() })).text();
    expect(push).toContain('const tab = gotoOffen ? "offen" : currentTab() || params.get("tab")');
    expect(push).toMatch(/data\.hash\) \? data\.hash : "", true\)/); // pf-open only
    expect(push).toContain("refresh(location.hash);"); // visibility refresh: current tab
    expect(push.indexOf("if (!saveDraft()) {")).toBeLessThan(push.indexOf("location.replace(")); // draft stored first
    const sw = await (await call("/inbox/sw.js", { headers: await ownerHeaders() })).text();
    expect(sw).toContain('"?tab=offen" + (m ? "&focus=" + m[1] : "")');
    expect(push).toContain('(focus ? "&focus=" + focus : "")');
    // A background refresh keeps an existing focus (validated), or a question beyond the first 50 drops out again.
    expect(push).toContain('const kept = gotoOffen ? null : params.get("focus");');
  });

  it("offers 'Auswahl aufheben' per question with options, hidden until bulk.js runs it", async () => {
    const a = await agent();
    const id = await ask(a, { options: ["A", "B"] });
    const html = (await inboxPage()).html;
    const start = html.indexOf(`id="item-${id}"`);
    const article = html.slice(start, html.indexOf("</article>", start));
    expect(article).toContain('<button type="button" class="secondary clear-choice" hidden>Auswahl aufheben</button>');
    expect(html).toContain('<script src="/inbox/bulk.js" defer></script>');
    const script = await (await call("/inbox/bulk.js", { headers: await ownerHeaders() })).text();
    expect(script).toContain("button.clear-choice");
    expect(script).toContain("radio.checked = false");
    expect(script).not.toMatch(/\.submit\(|requestSubmit/);
  });

  it("bulk.js selects suggestions only for unanswered items and never submits", async () => {
    expect((await call("/inbox/bulk.js")).status).toBe(401);
    const script = await (await call("/inbox/bulk.js", { headers: await ownerHeaders() })).text();
    expect(script).toContain("input[type=radio]:checked");
    expect(script).toContain("input[type=radio][data-rec]");
    expect(script).toContain("all.hidden = false");
    expect(script).not.toMatch(/\.submit\(|requestSubmit/);
  });

  it("voice.js writes into its own item's textarea; push.js keeps pf-open, the draft and the tab", async () => {
    const voice = await (await call("/inbox/voice.js", { headers: await ownerHeaders() })).text();
    expect(voice).toContain('block.closest("article")');
    expect(voice).not.toContain('closest("form")');
    const push = await (await call("/inbox/push.js", { headers: await ownerHeaders() })).text();
    expect(push).toContain('"pf-open"');
    expect(push).toContain("saveDraft()");
    expect(push).toContain('dataset.pfBusy === "1"');
    expect(push).toContain('get("tab")');
    // The service worker still hands the notification click to the open inbox.
    const sw = await (await call("/inbox/sw.js", { headers: await ownerHeaders() })).text();
    expect(sw).toContain('type: "pf-open"');
  });
});

describe("Später (snooze)", () => {
  it("parks an item, keeps it open for the agent, and brings it back", async () => {
    const a = await agent();
    const id = await ask(a);
    const session = await csrfSession(); // creates its own seed item, so take it before counting
    const before = tabCounts((await inboxPage()).html);

    const parked = await postBulk({ [`later-${id}`]: "1", tab: "offen" }, session);
    expect(parked.headers.get("Location")).toBe("/inbox?tab=offen&lat=1");
    expect((await status(id))).toMatchObject({ status: "open" });
    expect((await status(id))!.snoozed_at).toBeGreaterThan(0);

    const after = tabCounts((await inboxPage()).html);
    expect(after.offen).toBe(before.offen! - 1);
    expect(after.spaeter).toBe(before.spaeter! + 1);
    const both = (await inboxPage(undefined, "offen")).html;
    expect(panelOf(both, "offen")).not.toContain(`id="item-${id}"`);
    const later = panelOf(both, "spaeter");
    expect(later).toContain(`id="item-${id}"`);
    expect(later).toContain(`name="back-${id}"`);
    expect(later).not.toContain(`name="later-${id}"`);

    // Agents still see it as open and learn that it is parked.
    const check = await tool(a.token, "check_answers", {}, a.env);
    expect(check.data.open).toEqual([expect.objectContaining({ id, snoozed: true })]);

    const back = await postBulk({ [`back-${id}`]: "1", tab: "spaeter" }, session);
    expect(back.headers.get("Location")).toBe("/inbox?tab=spaeter&bk=1");
    expect((await status(id))!.snoozed_at).toBeNull();
    expect(tabCounts((await inboxPage()).html).offen).toBe(before.offen);
    expect((await tool(a.token, "check_answers", {}, a.env)).data.open[0]).not.toHaveProperty("snoozed");
  });

  it("answering a parked item works; an answer wins over the checkbox; repeating is harmless", async () => {
    const a = await agent();
    const [parked, both] = [await ask(a), await ask(a)];
    await postBulk({ [`later-${parked}`]: "1", [`later-${both}`]: "1" });
    expect((await postBulk({ [`later-${parked}`]: "1" })).headers.get("Location")).toBe("/inbox?tab=offen"); // already parked: nothing to do
    const response = await postBulk({ [`text-${parked}`]: "doch jetzt", [`text-${both}`]: "auch", [`back-${both}`]: "1", tab: "spaeter" });
    expect(response.headers.get("Location")).toBe("/inbox?tab=spaeter&ans=2");
    expect(await status(parked)).toMatchObject({ status: "answered", answer: "doch jetzt" });
    expect(await status(both)).toMatchObject({ status: "answered", answer: "auch" });
    const check = await tool(a.token, "check_answers", {}, a.env);
    expect(check.data.answered.map((x: any) => x.answer).sort()).toEqual(["auch", "doch jetzt"]);
  });

  it("does not snooze a withdrawn item and reports it", async () => {
    const a = await agent();
    const id = await ask(a);
    await tool(a.token, "withdraw", { id }, a.env);
    const response = await postBulk({ [`later-${id}`]: "1" });
    expect(flags(response).get("wd")).toBe("1");
    expect((await status(id))!.snoozed_at).toBeNull();
  });

  it("falls back to the first tab for an unknown ?tab", async () => {
    const { html } = await inboxPage(undefined, "bogus");
    expect(html).toMatch(/id="tab-offen" aria-controls="panel-offen" aria-selected="true"/);
    expect(html).toMatch(/<section role="tabpanel" id="panel-offen"[^>]*>/);
    expect(html).toMatch(/<section role="tabpanel" id="panel-spaeter"[^>]* hidden>/);
  });
});

describe("urgent, tag and structured context", () => {
  it("validates the new ask fields", async () => {
    const a = await agent();
    const bad = async (args: Record<string, unknown>) => (await tool(a.token, "ask", { question: "q", context: "c", ...args }, a.env)).isError;
    expect(await bad({ urgent: "yes" })).toBe(true);
    expect(await bad({ urgent: 1 })).toBe(true);
    expect(await bad({ tag: "x".repeat(LIMITS.tag + 1) })).toBe(true);
    expect(await bad({ tag: "" })).toBe(true);
    expect(await bad({ tag: "a\u0000b" })).toBe(true);
    expect(await bad({ why: "x".repeat(LIMITS.why + 1) })).toBe(true);
    expect(await bad({ recommendation: "r", recommendation_reason: "x".repeat(LIMITS.recommendationReason + 1) })).toBe(true);
    expect(await bad({ recommendation_reason: "ohne Empfehlung" })).toBe(true);
    expect(await bad({ nonsense: 1 })).toBe(true);
    expect(await bad({ urgent: true, tag: "x".repeat(LIMITS.tag), why: "x".repeat(LIMITS.why), recommendation: "r", recommendation_reason: "x".repeat(LIMITS.recommendationReason) })).toBe(false);
  });

  it("an ask without the new fields keeps its old fingerprint; any new field makes a different item", async () => {
    const base = { question: "Q", context: "C", options: ["a", "b"], recommendation: "a" };
    const none = { urgent: false, tag: null, why: null, recommendationReason: null, deadlineAt: null, ifNoAnswer: null };
    expect(await fingerprint({ ...base, ...none })).toBe(await sha256Hex(JSON.stringify(["Q", "C", ["a", "b"], "a"])));

    const a = await agent();
    const first = await tool(a.token, "ask", { question: "Q", context: "C" }, a.env);
    const legacy = await sha256Hex(JSON.stringify(["Q", "C", null, null]));
    const row = await env.DB.prepare("SELECT fingerprint FROM items WHERE id = ?1").bind(first.data.id).first<{ fingerprint: string }>();
    expect(row!.fingerprint).toBe(legacy);
    expect((await tool(a.token, "ask", { question: "Q", context: "C" }, a.env)).data).toMatchObject({ id: first.data.id, deduplicated: true });
    for (const extra of [{ urgent: true }, { tag: "T" }, { why: "W" }]) {
      const other = await tool(a.token, "ask", { question: "Q", context: "C", ...extra }, a.env);
      expect(other.data.deduplicated, JSON.stringify(extra)).toBe(false);
      expect(other.data.id).not.toBe(first.data.id);
    }
    // urgent: false is the same as omitting it.
    expect((await tool(a.token, "ask", { question: "Q", context: "C", urgent: false }, a.env)).data.id).toBe(first.data.id);
    // Re-asking an identical extended question is idempotent.
    const ext = { question: "Q2", context: "C", recommendation: "r", recommendation_reason: "weil", why: "w", tag: "t", urgent: true };
    const e1 = await tool(a.token, "ask", ext, a.env);
    expect((await tool(a.token, "ask", ext, a.env)).data).toMatchObject({ id: e1.data.id, deduplicated: true });
    expect((await tool(a.token, "ask", { ...ext, recommendation_reason: "anders" }, a.env)).data.deduplicated).toBe(false);
  });

  it("sorts urgent questions first and labels them", async () => {
    const a = await agent();
    const calm = await ask(a, { question: "Ruhige Frage" });
    const urgent = await ask(a, { question: "Eilige Frage", urgent: true, tag: "Nordwerk · Erstgespräch" });
    const { html } = await inboxPage();
    expect(html.indexOf(`id="item-${urgent}"`)).toBeGreaterThan(-1);
    expect(html.indexOf(`id="item-${urgent}"`)).toBeLessThan(html.indexOf(`id="item-${calm}"`));
    const article = html.slice(html.indexOf(`id="item-${urgent}"`), html.indexOf("</article>", html.indexOf(`id="item-${urgent}"`)));
    expect(article).toContain('<span class="urgent-flag">Dringend</span>');
    expect(article).toContain('<span class="tag">Nordwerk · Erstgespräch</span>');
    // Urgent is first among everything open, whatever other tests left behind.
    expect(html.indexOf('class="item urgent"')).toBeLessThan(html.indexOf('class="item"'));
  });

  it("renders the structured question: what happened, why, suggestion with reason, marked option", async () => {
    const a = await agent();
    const id = await ask(a, {
      question: "Soll ich senden?",
      context: "Mail ist fertig.",
      why: "Ich darf nicht ohne dich senden.",
      options: ["Senden", "Warten"],
      recommendation: "Senden",
      recommendation_reason: "Der Kunde wartet seit gestern.",
    });
    const html = (await inboxPage()).html;
    const start = html.indexOf(`id="item-${id}"`);
    const article = html.slice(start, html.indexOf("</article>", start));
    const order = [
      "<h3>Soll ich senden?</h3>",
      "<h4>Was passiert ist</h4>",
      "Mail ist fertig.",
      "<h4>Warum ich frage</h4>",
      "Ich darf nicht ohne dich senden.",
      "So würde ich antworten",
      "Der Kunde wartet seit gestern.",
      "Antwort wählen",
      '<span class="rec">Empfohlen</span>',
      "Eigene Antwort oder Ergänzung zur gewählten Option",
    ].map((part) => article.indexOf(part));
    expect(order.every((i) => i > -1), JSON.stringify(order)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);

    // Without why and recommendation neither section is rendered.
    const bare = await ask(a, { question: "Schlicht" });
    const bareHtml = (await inboxPage()).html;
    const bs = bareHtml.indexOf(`id="item-${bare}"`);
    const bareArticle = bareHtml.slice(bs, bareHtml.indexOf("</article>", bs));
    expect(bareArticle).not.toContain("Warum ich frage");
    expect(bareArticle).not.toContain("So würde ich antworten");
    expect(bareArticle).toContain("Deine Antwort");
  });

  it("escapes tag, why and recommendation_reason", async () => {
    const a = await agent();
    await ask(a, {
      tag: `<img src=x onerror=alert(1)>`,
      why: `<script>alert('w')</script>`,
      recommendation: "r",
      recommendation_reason: `</div><iframe src=//evil.example></iframe>`,
    });
    const html = (await inboxPage()).html.replace(/<script src="\/inbox\/[a-z]+\.js" defer><\/script>/g, "");
    for (const raw of ["<img", "<script", "<iframe"]) expect(html.toLowerCase().includes(raw), raw).toBe(false);
    expect(html).toContain("&#60;img src=x onerror=alert(1)&#62;");
    expect(html).toContain("&#60;script&#62;alert(&#39;w&#39;)&#60;/script&#62;");
    expect(html).toContain("&#60;/div&#62;&#60;iframe src=//evil.example&#62;");
  });
});

describe("dashboard header", () => {
  const headerOf = (html: string) => html.slice(html.indexOf('<div class="dash">'), html.indexOf('<div class="tabs"'));

  it("counts open questions per agent without snoozed ones and shows the last pickup", async () => {
    const a = await agent();
    const b = await agent();
    await ask(a);
    await ask(a);
    const a3 = await ask(a);
    await ask(b);
    await postBulk({ [`later-${a3}`]: "1" });

    let head = headerOf((await inboxPage()).html);
    expect(head).toMatch(/<span class="num">\d+<\/span><span class="kpi-l">Offen<\/span>/);
    expect(head).toContain(`<strong>2</strong><span class="name" title="${a.label}">${a.label}</span><span class="meta">hat noch nie nach Antworten gesehen</span>`);
    expect(head).toContain(`<strong>1</strong><span class="name" title="${b.label}">${b.label}</span><span class="meta">hat noch nie nach Antworten gesehen</span>`);

    expect((await tool(a.token, "check_answers", {}, a.env)).isError).toBe(false);
    const row = await env.DB.prepare("SELECT label, last_check_at FROM connection_pickups WHERE connection_id = ?1")
      .bind(`static-${a.label}`)
      .first<{ label: string; last_check_at: number }>();
    expect(row!.label).toBe(a.label);
    expect(Math.abs(row!.last_check_at - Date.now())).toBeLessThan(60_000);

    head = headerOf((await inboxPage()).html);
    expect(head).toMatch(new RegExp(`<strong>2</strong><span class="name" title="${a.label}">${a.label}</span><span class="meta">sah zuletzt vor (wenigen Sekunden|\\d+ Min\\.) nach Antworten</span>`));
    expect(head).toContain(`<strong>1</strong><span class="name" title="${b.label}">${b.label}</span><span class="meta">hat noch nie nach Antworten gesehen</span>`); // b never checked

    // Upsert: still one row per connection, and a later call moves the time.
    await env.DB.prepare("UPDATE connection_pickups SET last_check_at = ?2 WHERE connection_id = ?1").bind(`static-${a.label}`, Date.now() - 3 * 3_600_000).run();
    await tool(a.token, "check_answers", {}, a.env);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n, MAX(last_check_at) AS t FROM connection_pickups WHERE connection_id = ?1").bind(`static-${a.label}`).first<{ n: number; t: number }>();
    expect(rows!.n).toBe(1);
    expect(Date.now() - rows!.t).toBeLessThan(60_000);
  });

  it("shows the zero-state text and the open count in the KPI strip", async () => {
    // Other tests leave items behind, so render the dashboard text directly from a clean D1 state via the page of a fresh scope.
    await env.DB.prepare("DELETE FROM items").run();
    const empty = headerOf((await inboxPage()).html);
    expect(empty).toContain("Gerade wartet keine Frage auf dich.");
    const a = await agent();
    await ask(a);
    expect(headerOf((await inboxPage()).html)).toContain('<span class="num">1</span><span class="kpi-l">Offen</span>');
    await ask(a);
    expect(headerOf((await inboxPage()).html)).toContain('<span class="num">2</span><span class="kpi-l">Offen</span>');
  });

  it("counts urgent questions from the database, not from the bounded list", async () => {
    await env.DB.prepare("DELETE FROM items").run();
    const a = await agent();
    await ask(a, { urgent: true });
    await ask(a, { urgent: true });
    await ask(a);
    const head = headerOf((await inboxPage()).html);
    expect(head).toContain('<span class="num">2</span><span class="kpi-l"><span class="dot dot-urgent" aria-hidden="true"></span>Dringend</span>');
  });

  it("lists connected agents without open questions as idle rows with 0", async () => {
    const quiet = await makeStaticToken();
    const response = await call("/inbox", { headers: await ownerHeaders() }, staticEnv(quiet));
    const head = headerOf(await response.text());
    // A static status-only token that never picked up answers would only duplicate the real agent: no idle row.
    expect(head).not.toContain(quiet.label);
    // Once it has picked up answers (or asks), it is a real agent and shows up again.
    await tool(quiet.token, "check_answers", {}, staticEnv(quiet));
    const after = headerOf(await (await call("/inbox", { headers: await ownerHeaders() }, staticEnv(quiet))).text());
    expect(after).toContain(`<li class="idle"><strong>0</strong><span class="name" title="${quiet.label}">${quiet.label}</span><span class="meta">sah zuletzt`);
  });

  it("keeps one pickup row per connection however often it checks", async () => {
    const a = await agent();
    await tool(a.token, "check_answers", {}, a.env);
    await tool(a.token, "check_answers", {}, a.env);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM connection_pickups WHERE label = ?1").bind(a.label).first<{ n: number }>();
    expect(n!.n).toBe(1);
  });
});

describe("bounded lists", () => {
  const insert = (conn: string, n: number, snoozed: boolean, createdAt: number) => {
    const stmt = env.DB.prepare(
      `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, created_at, snoozed_at)
       VALUES (?1, ?2, ?2, ?3, 'c', ?4, 'open', ?5, ?6)`,
    );
    return env.DB.batch(
      Array.from({ length: n }, (_, i) =>
        stmt.bind(crypto.randomUUID(), conn, `${conn}-${snoozed ? "s" : "a"}${i}`, `${conn}-fp-${snoozed ? "s" : "a"}${i}`, createdAt + i, snoozed ? createdAt : null),
      ),
    );
  };
  const openCount = async (snoozed: boolean) =>
    (await env.DB.prepare(`SELECT COUNT(*) AS n FROM items WHERE status = 'open' AND snoozed_at IS ${snoozed ? "NOT NULL" : "NULL"}`).first<{ n: number }>())!.n;

  it("many old snoozed items cannot hide the active ones, and the counts stay true", async () => {
    await insert("many-snoozed", LIMITS.inboxList + 20, true, 1_000);
    const a = await agent();
    const id = await ask(a, { question: "Neue aktive Frage" });
    const { html } = await inboxPage();
    expect(html).toContain(`id="item-${id}"`);
    const counts = tabCounts(html);
    expect(counts.spaeter).toBe(await openCount(true));
    expect(counts.spaeter).toBeGreaterThan(LIMITS.inboxList);
    expect(counts.offen).toBe(await openCount(false));
    expect(html).toContain(`<span class="num">${counts.offen}</span>`);
    await env.DB.prepare("DELETE FROM items WHERE connection_id = 'many-snoozed'").run();
  });

  it("renders at most the server's bulk limit per form and says how many are left", async () => {
    await insert("many-active", LIMITS.maxBulkItems + 5, false, 2_000);
    const total = await openCount(false);
    expect(total).toBeGreaterThan(LIMITS.maxBulkItems);
    const { html } = await inboxPage();
    expect(html.match(/<article class="item/g)).toHaveLength(LIMITS.maxBulkItems);
    expect(html).toContain(`Weitere ${total - LIMITS.maxBulkItems} Fragen nach dem Senden.`);
    // Per-agent header counts are the true ones, not those of the rendered slice.
    expect(html).toContain('<strong>55</strong><span class="name" title="many-active">many-active</span>');
    await env.DB.prepare("DELETE FROM items WHERE connection_id = 'many-active'").run();
  });

  it("a focused newer question is shown first even beyond the page limit; invalid or parked focus is ignored", async () => {
    await insert("focus-old", LIMITS.maxBulkItems + 5, false, 3_000);
    const a = await agent();
    const target = await ask(a, { question: "Neue Frage hinter dem Limit" });
    const parked = await ask(a, { question: "Geparkte Frage" });
    await postBulk({ [`later-${parked}`]: "1" });
    const plain = (await inboxPage()).html;
    expect(panelOf(plain, "offen")).not.toContain(`id="item-${target}"`);

    const res = await call(`/inbox?tab=offen&focus=${target}`, { headers: await ownerHeaders() });
    const html = panelOf(await res.text(), "offen");
    expect(html.match(/<article class="item/g)).toHaveLength(LIMITS.maxBulkItems);
    expect(html.indexOf('<article class="item')).toBe(html.indexOf(`<article class="item" id="item-${target}"`));
    expect(html).toContain(`Weitere ${(await openCount(false)) - LIMITS.maxBulkItems} Fragen nach dem Senden.`);

    for (const focus of [parked, "not-an-id", "<script>", crypto.randomUUID()]) {
      const other = panelOf(await (await call(`/inbox?tab=offen&focus=${encodeURIComponent(focus)}`, { headers: await ownerHeaders() })).text(), "offen");
      expect(other.match(/<article class="item/g), focus).toHaveLength(LIMITS.maxBulkItems);
      expect(other).not.toContain(`id="item-${target}"`);
      expect(other).not.toContain(`id="item-${parked}"`);
    }
    await env.DB.prepare("DELETE FROM items WHERE connection_id = 'focus-old'").run();
  });

  it("totals are independent of the bounded per-agent list (more than 200 agents)", async () => {
    const stmt = env.DB.prepare(
      `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, created_at)
       VALUES (?1, ?2, ?2, 'q', 'c', ?3, 'open', 4000)`,
    );
    await env.DB.batch(Array.from({ length: 205 }, (_, i) => stmt.bind(crypto.randomUUID(), `agents-${i}`, `fp-agents-${i}`)));
    const { html } = await inboxPage();
    const total = await openCount(false);
    expect(total).toBeGreaterThan(200);
    expect(tabCounts(html).offen).toBe(total);
    expect(html).toContain(`<span class="num">${total}</span>`);
    await env.DB.prepare("DELETE FROM items WHERE connection_id LIKE 'agents-%'").run();
  });
});

describe("weeklyQuestionCounts", () => {
  const WEEK = 604_800_000;
  it("buckets items into 8 weekly slots (oldest first) and ignores anything past the cutoff", async () => {
    const conn = `wk-${crypto.randomUUID().slice(0, 8)}`;
    const now = 100 * WEEK;
    const stmt = env.DB.prepare(
      `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, created_at)
       VALUES (?1, ?2, ?2, 'q', 'c', ?3, 'open', ?4)`,
    );
    const at = [now - 1_000, now - 2_000, now - WEEK - 1_000, now - 7 * WEEK - 1_000, now - 8 * WEEK + 1_000, now - 8 * WEEK, now - 9 * WEEK];
    await env.DB.batch(at.map((t, i) => stmt.bind(crypto.randomUUID(), conn, `${conn}-fp-${i}`, t)));
    const series = (await weeklyQuestionCounts(env.DB, now)).get(conn)!;
    // newest week: 2; one week back: 1; 7 weeks back (index 0): 2 (now-7w-1s and now-8w+1s); exactly 8w old and older: dropped.
    expect(series).toEqual([2, 0, 0, 0, 0, 0, 1, 2]);
    expect((await weeklyQuestionCounts(env.DB, now)).get("no-such-connection")).toBeUndefined();
    await env.DB.prepare("DELETE FROM items WHERE connection_id = ?1").bind(conn).run();
  });
});

describe("agentRows", () => {
  const inbox = (perAgent: { connectionId: string; label: string; count: number }[]) =>
    ({ active: [], activeTotal: 0, urgentTotal: 0, snoozed: [], snoozedTotal: 0, perAgent, history: [] }) as Inbox;
  it("appends idle connections after the ones with open questions", () => {
    const rows = agentRows(inbox([{ connectionId: "a", label: "alpha", count: 2 }]), [
      { id: "a", label: "alpha" },
      { id: "z", label: "zeta" },
      { id: "b", label: "beta" },
    ]);
    expect(rows.map((r) => `${r.label}:${r.count}`)).toEqual(["alpha:2", "beta:0", "zeta:0"]);
  });
  it("omits idle static connections that never picked up, keeps OAuth and picked-up ones", () => {
    const rows = agentRows(
      inbox([{ connectionId: "a", label: "alpha", count: 1 }]),
      [
        { id: "a", label: "alpha" },
        { id: "static-status", label: "status", static: true },
        { id: "static-reader", label: "reader", static: true },
        { id: "oauth-new", label: "newcomer" },
      ],
      new Map([["static-reader", 1]]),
    );
    expect(rows.map((r) => r.label)).toEqual(["alpha", "newcomer", "reader"]);
    // A static connection with open questions is never hidden.
    const asking = agentRows(inbox([{ connectionId: "static-q", label: "q", count: 2 }]), [{ id: "static-q", label: "q", static: true }], new Map());
    expect(asking.map((r) => r.label)).toEqual(["q"]);
  });
  it("adds no idle rows when the bounded breakdown is full", () => {
    const full = Array.from({ length: PER_AGENT_LIMIT }, (_, i) => ({ connectionId: `c${i}`, label: `l${i}`, count: 1 }));
    const rows = agentRows(inbox(full), [{ id: "beyond", label: "beyond" }]);
    expect(rows).toHaveLength(PER_AGENT_LIMIT);
    expect(rows.some((r) => r.connectionId === "beyond")).toBe(false);
  });
});

describe("dashboard version (snappy refresh)", () => {
  const versionOf = async (extra: Record<string, unknown> = {}) => {
    const response = await call("/inbox/version", { headers: await ownerHeaders() }, extra);
    expect(response.status).toBe(200);
    return ((await response.json()) as { v: string }).v;
  };
  const embedded = (html: string) => /<meta name="pf-version" content="([0-9a-f]{16})">/.exec(html)?.[1];

  it("is Access protected, GET only and never cached", async () => {
    expect((await call("/inbox/version")).status).toBe(401);
    const ok = await call("/inbox/version", { headers: await ownerHeaders() });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toBe("no-store");
    expect(ok.headers.get("Content-Type")).toContain("application/json");
    expect(await ok.json()).toEqual({ v: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect((await call("/inbox/version", { method: "POST", headers: await ownerHeaders() })).status).toBe(405);
  });

  it("is embedded in the page and equals the endpoint value while nothing changed", async () => {
    const page = embedded((await inboxPage()).html);
    expect(page).toBeDefined();
    expect(await versionOf()).toBe(page);
    expect(await versionOf()).toBe(page);
  });

  it("changes when a question, a job, a pickup or an answer changes, and not otherwise", async () => {
    const a = await agent();
    const v0 = await versionOf(a.env);
    expect(await versionOf(a.env)).toBe(v0);

    const id = await ask(a);
    const v1 = await versionOf(a.env);
    expect(v1).not.toBe(v0);

    await postBulk({ [`later-${id}`]: "1" });
    const v2 = await versionOf(a.env);
    expect(v2).not.toBe(v1);
    await postBulk({ [`back-${id}`]: "1" });
    const v2b = await versionOf(a.env);
    expect(v2b).not.toBe(v2);

    const report = await tool(a.token, "report_status", { job: "j1", title: "Job", state: "running" }, a.env);
    expect(report.isError, report.text).toBe(false);
    const v3 = await versionOf(a.env);
    expect(v3).not.toBe(v2b);
    await new Promise((r) => setTimeout(r, 5));
    await tool(a.token, "report_status", { job: "j1", title: "Job", state: "failed", note: "kaputt" }, a.env);
    const v4 = await versionOf(a.env);
    expect(v4).not.toBe(v3);

    // A first pickup flips "noch nie abgeholt"; a later pickup is only a relative time label.
    await tool(a.token, "check_answers", {}, a.env);
    const v5 = await versionOf(a.env);
    expect(v5).not.toBe(v4);
    await new Promise((r) => setTimeout(r, 5));
    await tool(a.token, "check_answers", {}, a.env);
    expect(await versionOf(a.env)).toBe(v5);

    expect((await postAnswer(id, { text: "ok" })).status).toBe(303);
    expect(await versionOf(a.env)).not.toBe(v5);
  });

  it("moves when a job crosses the overdue or resting threshold with no new report", async () => {
    const a = await agent();
    await tool(a.token, "report_status", { job: "quiet", title: "Quiet", state: "running" }, a.env);
    const now = Date.now();
    const at = (t: number) => dashboardVersion(env as never, t);
    expect(await at(now + 60_000)).toBe(await at(now + 120_000)); // time alone changes nothing
    expect(await at(now + 60_000)).not.toBe(await at(now + 3 * 24 * 3_600_000)); // starts resting (silent for 24 h)
    await tool(a.token, "report_status", { job: "due", title: "Due", state: "waiting", next_run_at: new Date(now + 1000).toISOString() }, a.env);
    expect(await at(now + 60_000)).not.toBe(await at(now + 2 * 3_600_000)); // overdue flag appears
  });

  it("push.js checks the version and reloads only on a difference, keeping the draft and busy guards", async () => {
    const push = await (await call("/inbox/push.js", { headers: await ownerHeaders() })).text();
    expect(push).toContain('document.querySelector(\'meta[name="pf-version"]\')');
    expect(push).toContain('fetch("/inbox/version"');
    expect(push).toContain("data.v !== knownVersion");
    expect(push).toContain("setInterval(checkVersion, 15000)");
    expect(push).toContain('document.visibilityState !== "visible"'); // paused while hidden
    expect(push).toContain("Date.now() - loadedAt >= 600000"); // old page: reload anyway
    expect(push).not.toContain("loadedAt >= 30000");
    expect(push).toMatch(/catch \(e\) \{\n\s+\/\* offline or signed out/); // network error: nothing
    // The reload path is unchanged: busy guard first, draft stored before location.replace.
    expect(push).toContain("if (!isBusy()) refresh(pending.hash, pending.gotoOffen);"); // a waiting refresh is retried
    expect(push).toContain("if (isBusy()) {");
    expect(push.indexOf("if (!saveDraft()) {")).toBeLessThan(push.indexOf("location.replace("));
    expect(push).toContain('"pf-open"');
  });
});

describe("unread answers per agent", () => {
  const headerOf = (html: string) => html.slice(html.indexOf('<div class="dash">'), html.indexOf('<div class="tabs"'));

  const page = async (a: Agent) => (await (await call("/inbox", { headers: await ownerHeaders() }, a.env)).text());

  it("says how many answers an agent has not read yet and when it last looked", async () => {
    const a = await agent();
    const id = await ask(a);
    const id2 = await ask(a);
    await postBulk({ [`text-${id}`]: "ja", [`text-${id2}`]: "nein" });
    let head = headerOf(await page(a));
    expect(head).toContain(`${a.label}</span><span class="meta"><span class="unread">2 Antworten noch nicht gelesen</span> &middot; hat noch nie nachgesehen</span>`);
    expect(head).toContain('id="agents-hint" hidden>Agenten holen Antworten nur ab, wenn sie selbst nachsehen');
    expect(head).toContain('aria-describedby="agents-hint"');
    const v1 = await dashboardVersion(env as never);

    await tool(a.token, "check_answers", {}, a.env);
    head = headerOf(await page(a));
    expect(head).toMatch(new RegExp(`${a.label}</span><span class="meta">sah zuletzt vor (wenigen Sekunden|\\d+ Min\\.) nach Antworten</span>`));
    expect(await dashboardVersion(env as never)).not.toBe(v1); // reading changes the row, so the open page refreshes

    // Answered after the last check: unread again, now with the time of the last look.
    const id3 = await ask(a);
    await env.DB.prepare("UPDATE items SET answered_at = ?2 WHERE id IN (?1, ?3)").bind(id, Date.now() - 4 * 3_600_000, id2).run();
    await env.DB.prepare("UPDATE connection_pickups SET last_check_at = ?2 WHERE connection_id = ?1").bind(`static-${a.label}`, Date.now() - 3 * 3_600_000).run();
    const v2 = await dashboardVersion(env as never);
    await postBulk({ [`text-${id3}`]: "doch" });
    expect(await dashboardVersion(env as never)).not.toBe(v2); // an answer arrives
    head = headerOf(await page(a));
    expect(head).toContain(`<span class="unread">1 Antwort noch nicht gelesen</span> &middot; sah zuletzt vor 3 Std. nach</span>`);
  });

  it("renders the same wording on the connections page", async () => {
    const a = await agent();
    const id = await ask(a);
    await postBulk({ [`text-${id}`]: "ja" });
    const html = await (await call("/inbox/connections", { headers: await ownerHeaders() }, a.env)).text();
    expect(html).toContain("1 Antwort noch nicht gelesen");
  });
});

describe("all tab panels in one page", () => {
  it("renders every panel with ARIA tab semantics; only the active one is visible", async () => {
    const a = await agent();
    await ask(a, { options: ["A", "B"], recommendation: "B" });
    const parked = await ask(a);
    await postBulk({ [`later-${parked}`]: "1" });
    for (const active of ["offen", "spaeter", "laeuft", "verlauf"]) {
      const { html } = await inboxPage(undefined, active);
      expect(html).toContain('<div class="tabs" role="tablist" aria-label="Bereiche">');
      for (const key of ["offen", "spaeter", "laeuft", "verlauf"]) {
        const on = key === active;
        expect(html, key).toMatch(new RegExp(`<a href="/inbox\\?tab=${key}" role="tab" id="tab-${key}" aria-controls="panel-${key}" aria-selected="${on}" data-tab="${key}">`));
        expect(html, key).toMatch(new RegExp(`<section role="tabpanel" id="panel-${key}" aria-labelledby="tab-${key}" data-tab="${key}"${on ? "" : " hidden"}>`));
      }
      expect(html.match(/role="tabpanel"[^>]*? hidden>/g)).toHaveLength(3);
      expect(html).toContain(`<a href="/inbox?tab=${active}" data-pf-refresh>Aktualisieren</a>`);
    }
  });

  it("has no duplicate element ids and one panel-scoped form per question tab", async () => {
    const a = await agent();
    const open = await ask(a, { options: ["A", "B"], recommendation: "B" });
    const parked = await ask(a, { options: ["C", "D"], recommendation: "D" });
    await postBulk({ [`later-${parked}`]: "1" });
    const { html } = await inboxPage();
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(8);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(panelOf(html, "offen")).toContain(`id="item-${open}"`);
    expect(panelOf(html, "spaeter")).toContain(`id="item-${parked}"`);
    expect(panelOf(html, "offen")).not.toContain(`id="item-${parked}"`);
    expect(html.match(/<form method="post" action="\/inbox\/answers">/g)!.length).toBeGreaterThanOrEqual(2);
    expect(panelOf(html, "offen")).toContain('<input type="hidden" name="tab" value="offen">');
    expect(panelOf(html, "spaeter")).toContain('<input type="hidden" name="tab" value="spaeter">');
    expect(html.match(/id="push-controls"/g) ?? []).toHaveLength(0 + (html.includes('id="push-controls"') ? 1 : 0));
    expect(html.match(/<script src="\/inbox\/bulk\.js"/g)).toHaveLength(1);
  });

  it("keeps the empty-state text of each panel", async () => {
    await env.DB.prepare("DELETE FROM items").run();
    await env.DB.prepare("DELETE FROM jobs").run();
    const { html } = await inboxPage();
    expect(panelOf(html, "offen")).toContain("Gerade wartet keine Frage auf dich.");
    expect(panelOf(html, "spaeter")).toContain("Nichts auf Später.");
    expect(panelOf(html, "laeuft")).toContain("Gerade braucht dich kein Job.");
    expect(panelOf(html, "laeuft")).toContain("Es meldet auch kein Agent laufende Arbeit");
    expect(panelOf(html, "verlauf")).toContain("Noch nichts beantwortet.");
    expect(html).not.toContain("bulk.js");
  });

  it("limits the question forms per panel", async () => {
    await env.DB.prepare("DELETE FROM items").run();
    const stmt = env.DB.prepare(
      `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, created_at, snoozed_at)
       VALUES (?1, 'lim', 'lim', 'q', 'c', ?2, 'open', 5000, ?3)`,
    );
    const n = LIMITS.maxBulkItems + 3;
    await env.DB.batch([
      ...Array.from({ length: n }, (_, i) => stmt.bind(crypto.randomUUID(), `fp-o-${i}`, null)),
      ...Array.from({ length: n }, (_, i) => stmt.bind(crypto.randomUUID(), `fp-s-${i}`, 6000)),
    ]);
    const { html } = await inboxPage();
    for (const key of ["offen", "spaeter"]) {
      const panel = panelOf(html, key);
      expect(panel.match(/<article class="item/g)).toHaveLength(LIMITS.maxBulkItems);
      expect(panel).toContain("Weitere 3 Fragen nach dem Senden.");
    }
    await env.DB.prepare("DELETE FROM items WHERE connection_id = 'lim'").run();
  });
});
