import { ICONS } from "./brand-icons";
import { demoData, type DemoData } from "./demo-fixtures";
import { esc, layout } from "./html";
import { messagesFor, type Lang, type Messages } from "./i18n";
import { BULK_SCRIPT, pushScript } from "./pwa";
import type { Item } from "./store";
import { groupJobs, renderHistoryItem, renderInboxBody, renderOpenItem } from "./ui";

/**
 * The static demo on GitHub Pages: the real inbox page, rendered from src/ui.ts with the fixtures of
 * src/demo-fixtures.ts and written out as plain files. No Worker, no network, no data.
 *
 * This module is DEMO ONLY. src/index.ts does not import it (scripts/build-demo.test.mjs walks the
 * import graph and fails if it ever does), so no deployment can serve demo mode. Demo mode needs two
 * things no Worker code path produces: `renderInboxBody({ demo })` chrome and the `data-pf-demo="1"`
 * root attribute, which only `layout`'s last parameter sets - and `htmlResponse`, the Worker's only
 * way to a page, never passes it.
 *
 * Interaction is local: `demoScript` below intercepts the two forms and moves cards between the
 * panels, using markup that the real renderer produced into <template> elements. push.js is built
 * without its live part (tabs only), bulk.js is served unchanged, voice.js and the service worker
 * are not there at all.
 */

/** Where "Deploy your own" and the README note point. */
const QUICKSTART_URL = "https://github.com/benjuschkinw/agent-inbox#quickstart";

/** English at /, German at /de/. Each directory is self-contained, so every URL in a page is a plain same-directory one. */
const DEMO_LANGS: Lang[] = ["en", "de"];

const dirOf = (lang: Lang): string => (lang === "en" ? "" : `${lang}/`);

/** The icon files the real <head> links. The manifest is dropped: it would describe an app at /inbox. */
const ICON_PATHS = ["/app/favicon.svg", "/app/favicon-32.png", "/app/apple-touch-icon.png"] as const;

/**
 * No CSP on GitHub Pages, so the style nonce is decorative here; a fixed value keeps two builds of
 * the same data byte-identical. Same for the CSRF token: there is no server to check one.
 */
const DEMO_NONCE = "demo";
const DEMO_CSRF = "demo";

/**
 * Absolute paths of the real renderer -> same-directory relative ones, plus the two form actions,
 * which get a marker for demo.js instead of a route. `relativize` refuses to return a page that
 * still holds an absolute or cross-origin asset URL, so a new link in src/ui.ts cannot slip through
 * and 404 on a project page served under /agent-inbox/.
 */
function rewrites(lang: Lang): [string, string][] {
  return [
    [`<link rel="manifest" href="/app/manifest.webmanifest?lang=${lang}">\n`, ""],
    ...ICON_PATHS.map((path): [string, string] => [`href="${path}"`, `href="${path.slice(1)}"`]),
    ['src="/inbox/push.js"', 'src="push.js"'],
    ['src="/inbox/bulk.js"', 'src="bulk.js"'],
    // Query-only links work under any base path, and push.js switches tabs without navigating anyway.
    ['href="/inbox?tab=', 'href="?tab='],
    // `method="dialog"` on a form with no ancestor <dialog> ends the HTML form submission algorithm
    // before any request is made, so a browser with JavaScript off - or one where demo.js failed to
    // load - cannot put a typed answer on the wire. The submit event still fires first, so the
    // demo's own interception is unaffected. The route is gone with the action; demo.js finds the
    // two forms by their marker.
    ['method="post" action="/inbox/answers"', 'method="dialog" data-demo="answers"'],
    ['method="post" action="/inbox/jobs/remove"', 'method="dialog" data-demo="jobs"'],
    // Belt and braces for a browser old enough not to know `dialog` as a method, where the invalid
    // value would fall back to GET and put the typed text in a URL: without the demo's own script
    // there is no enabled submit button to press, and demo.js enables them as it takes over.
    ['<button type="submit"', '<button type="submit" disabled'],
  ];
}

function relativize(html: string, lang: Lang): string {
  let out = html;
  for (const [from, to] of rewrites(lang)) out = out.split(from).join(to);
  // Left over are only same-directory URLs and plain https links the human may follow. A root-absolute
  // one would 404 under /agent-inbox/; an absolute src or action would load or post somewhere else.
  const left = [...out.matchAll(/(href|src|action)="(\/|https?:\/\/)/g)]
    .filter((hit) => !(hit[1] === "href" && hit[2] === "https://"))
    .map((hit) => hit[0]);
  if (left.length > 0) throw new Error(`demo page keeps URLs it must not: ${[...new Set(left)].join(", ")}`);
  // A static page on GitHub Pages must not reach any third party: no remote script, style or font.
  for (const forbidden of ['<script src="http', '<link rel="stylesheet', "@import", "@font-face", "url(http"]) {
    if (out.includes(forbidden)) throw new Error(`demo page pulls something external: ${forbidden}`);
  }
  // Every form must be one the browser cannot submit on its own, or a new form in the renderer would
  // quietly put a typed answer on the wire for a visitor whose JavaScript is off.
  for (const [form] of out.matchAll(/<form[^>]*>/g)) {
    if (!form.includes('method="dialog"') || form.includes("action=")) throw new Error(`demo page keeps a form that can submit itself: ${form}`);
  }
  return out;
}

const template = (id: string, html: string): string => `<template id="${id}">${html}</template>`;

/**
 * What a question looks like after the demo's own "send": the real history card, and the real card of
 * the other question tab. demo.js only moves these nodes, so it holds no markup of its own.
 * The answer text is a placeholder that demo.js replaces with what was actually chosen or typed.
 */
function demoTemplates(m: Messages, data: DemoData, now: number): string {
  const answered = (item: Item): Item => ({ ...item, status: "answered", answeredAt: now, snoozedAt: null, answer: "…" });
  const parts: string[] = [];
  const noPickups = new Map<string, number>(); // nothing has picked this answer up yet
  // All three cards for every question, wherever it starts: a question can be parked and brought
  // back any number of times, so both directions must always have a card waiting.
  for (const item of [...data.inbox.active, ...data.inbox.snoozed]) {
    parts.push(template(`demo-answered-${item.id}`, renderHistoryItem(m, answered(item), now, noPickups)));
    parts.push(template(`demo-later-${item.id}`, renderOpenItem(m, { ...item, snoozedAt: now }, DEMO_CSRF, false, now, true)));
    parts.push(template(`demo-open-${item.id}`, renderOpenItem(m, { ...item, snoozedAt: null }, DEMO_CSRF, false, now, false)));
  }
  return `<div hidden id="demo-templates">\n${parts.join("\n")}\n</div>`;
}

/**
 * A plural message as a lookup table, so demo.js uses the dictionary's own forms without carrying its
 * code. Index 0 is empty on purpose: nothing happened means nothing is said.
 */
const plurals = (upTo: number, text: (n: number) => string): string[] => Array.from({ length: upTo + 1 }, (_, n) => (n === 0 ? "" : text(n)));

/**
 * The only script that exists for the demo alone: it answers, parks, brings back and removes locally.
 * It refuses to run on a page that is not a demo, so even served by mistake it would do nothing.
 */
function demoScript(m: Messages, data: DemoData, counts: Record<string, number>): string {
  const questions = data.inbox.active.length + data.inbox.snoozed.length;
  const texts = {
    labels: { offen: m.tabOpen, spaeter: m.tabLater, laeuft: m.tabRunning, verlauf: m.tabHistory },
    empty: { offen: m.zeroOpen, spaeter: m.emptyLater },
    answered: plurals(questions, m.flashAnswered),
    snoozed: plurals(questions, m.flashSnoozed),
    restored: plurals(questions, m.flashRestored),
    removed: m.flashJobRemoved,
    without: plurals(data.jobs.length, m.groupWithoutYou),
    resting: plurals(data.jobs.length, m.groupResting),
  };
  return `"use strict";
(function () {
  // Demo only: no deployment renders this attribute (src/html.ts), so this script stays inert there.
  if (document.documentElement.dataset.pfDemo !== "1") return;
  const T = ${JSON.stringify(texts)};
  const counts = ${JSON.stringify(counts)};
  const panelOf = (key) => document.querySelector('[role="tabpanel"][data-tab="' + key + '"]');
  const formOf = (key) => { const p = panelOf(key); return p ? p.querySelector('form[data-demo="answers"]') : null; };
  const setCount = (key, n) => {
    counts[key] = n;
    const link = document.getElementById("tab-" + key);
    if (link) link.textContent = T.labels[key] + " (" + n + ")";
  };
  // Where the server puts its summary after a submit: between the tabs and the panels.
  const flash = (text) => {
    if (!text) return;
    let box = document.getElementById("demo-flash");
    if (!box) {
      const first = document.querySelector('[role="tabpanel"]');
      if (!first || !first.parentNode) return;
      box = document.createElement("p");
      box.className = "notice";
      box.id = "demo-flash";
      first.parentNode.insertBefore(box, first);
    }
    box.textContent = text;
  };
  const fromTemplate = (id) => {
    const found = document.getElementById(id);
    const node = found && found.content ? found.content.firstElementChild : null;
    return node ? node.cloneNode(true) : null;
  };
  // An emptied question list says so, and its send bar goes: that is what the server would render.
  const settle = (key) => {
    const form = formOf(key);
    if (!form) return;
    const left = form.querySelectorAll("article.item").length;
    const bar = form.querySelector(".sendbar");
    let note = form.querySelector("p.demo-empty");
    if (left === 0 && !note) {
      note = document.createElement("p");
      note.className = "empty demo-empty";
      note.textContent = T.empty[key];
      form.insertBefore(note, bar);
    } else if (left > 0 && note) {
      note.remove();
    }
    if (bar) bar.hidden = left === 0;
    setCount(key, left);
  };
  const addHistory = (node) => {
    const panel = panelOf("verlauf");
    if (!panel) return;
    const empty = panel.querySelector("p.empty");
    if (empty) empty.remove();
    panel.insertBefore(node, panel.firstChild);
    setCount("verlauf", counts.verlauf + 1);
  };
  // bulk.js reveals and binds "Clear selection" once, at load, so a card that arrives later needs
  // that done again. Its keyboard shortcuts are delegated on document and keep working by themselves.
  const prepare = (card) => {
    for (const button of card.querySelectorAll("button[type=submit][disabled]")) button.disabled = false;
    for (const clear of card.querySelectorAll("button.clear-choice")) {
      clear.hidden = false;
      clear.addEventListener("click", () => {
        for (const radio of card.querySelectorAll("input[type=radio]")) radio.checked = false;
      });
    }
  };
  // A card leaves its list only once its replacement is in place, so a missing template can never
  // make a question disappear.
  const moveTo = (key, card, node) => {
    const form = formOf(key);
    if (!form || !node) return false;
    form.insertBefore(node, form.querySelector(".sendbar"));
    prepare(node);
    card.remove();
    return true;
  };
  // The dashboard counts what the panels hold, so the page stays coherent after a local change.
  // Numbers only: the server would also re-sort the agent rows, which here would just be churn.
  const dashboard = () => {
    const open = Array.from(document.querySelectorAll("#panel-offen article.item"));
    const urgent = open.filter((card) => card.classList.contains("urgent")).length;
    const numbers = document.querySelectorAll(".kpi .num");
    const values = [open.length, urgent, document.querySelectorAll("#panel-spaeter article.item").length];
    for (let i = 0; i < numbers.length && i < values.length; i++) numbers[i].textContent = String(values[i]);
    const dot = document.querySelector(".kpi .kpi-l .dot");
    if (dot) dot.classList.toggle("dot-urgent", urgent > 0);
    for (const row of document.querySelectorAll(".agents li")) {
      const name = row.querySelector(".name");
      const count = row.querySelector("strong");
      if (!name || !count) continue;
      const mine = open.filter((card) => {
        const agent = card.querySelector("strong.agent");
        return agent && agent.textContent.trim() === name.textContent.trim();
      }).length;
      count.textContent = String(mine);
      row.classList.toggle("idle", mine === 0);
    }
  };
  // The chosen option as the human reads it: the label's text without the radio and the "recommended" chip.
  const optionText = (radio) => {
    const label = radio.closest("label");
    if (!label) return "";
    const copy = label.cloneNode(true);
    for (const extra of copy.querySelectorAll("input, .rec")) extra.remove();
    return copy.textContent.trim();
  };
  const send = (form) => {
    let answered = 0;
    let later = 0;
    let back = 0;
    for (const card of Array.from(form.querySelectorAll("article.item"))) {
      const id = card.id.indexOf("item-") === 0 ? card.id.slice(5) : card.id;
      const radio = card.querySelector("input[type=radio]:checked");
      const area = card.querySelector("textarea");
      const typed = area ? area.value.trim() : "";
      const parts = [];
      if (radio) parts.push(optionText(radio));
      if (typed) parts.push(typed);
      const laterBox = card.querySelector('input[name="later-' + id + '"]');
      const backBox = card.querySelector('input[name="back-' + id + '"]');
      if (parts.length > 0) {
        // Same order as the server: an answer wins over "later" on the same question.
        const node = fromTemplate("demo-answered-" + id);
        if (!node) continue; // no card to show it as: leave the question where it is
        const pre = node.querySelector("pre");
        if (pre) pre.textContent = parts.join("\\n\\n");
        addHistory(node);
        card.remove();
        answered++;
      } else if (laterBox && laterBox.checked) {
        if (moveTo("spaeter", card, fromTemplate("demo-later-" + id))) later++;
      } else if (backBox && backBox.checked) {
        if (moveTo("offen", card, fromTemplate("demo-open-" + id))) back++;
      }
    }
    if (answered + later + back === 0) return;
    settle("offen");
    settle("spaeter");
    dashboard();
    flash([T.answered[answered] || "", T.snoozed[later] || "", T.restored[back] || ""].filter(Boolean).join(" "));
  };
  for (const form of document.querySelectorAll('form[data-demo="answers"]')) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      send(form);
    });
  }
  for (const form of document.querySelectorAll('form[data-demo="jobs"]')) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const row = form.closest("details.jrow");
      if (!row) return;
      const group = row.closest("details.quiet");
      // "Ruht" entries are not counted as running, so removing one leaves the tab count alone.
      const resting = !!(group && group.classList.contains("ruht"));
      row.remove();
      if (group) {
        const left = group.querySelectorAll("details.jrow").length;
        const summary = group.querySelector("summary");
        const text = resting ? T.resting[left] : T.without[left];
        if (left === 0) group.remove();
        else if (summary && text) summary.textContent = text;
      }
      if (!resting) setCount("laeuft", Math.max(0, counts.laeuft - 1));
      flash(T.removed);
    });
  }
  // The build ships every submit button switched off, so a page without this script cannot send
  // anything, not even in a browser old enough to fall back to GET for method="dialog". They are
  // handed back only now, with every listener in place, so no button is ever live without one.
  for (const button of document.querySelectorAll("button[type=submit][disabled]")) button.disabled = false;
  // A link may name a tab (?tab=verlauf); the page itself is rendered with "Offen" selected. Clicking
  // the tab link is what push.js listens on - and only if it ran (it sets tabindex), because without
  // it the click would navigate back to this very page.
  const wanted = new URLSearchParams(location.search).get("tab");
  const link = wanted && /^[a-z]{1,10}$/.test(wanted) ? document.getElementById("tab-" + wanted) : null;
  if (link && link.hasAttribute("tabindex") && link.getAttribute("aria-selected") !== "true") link.click();
})();
`;
}

export type DemoFile = { path: string; text: string } | { path: string; bytes: Uint8Array };

/** Every file of the demo site, in both languages. `now` is the instant all fixture times are relative to. */
export function buildDemoFiles(now: number = Date.now()): DemoFile[] {
  const files: DemoFile[] = [];
  for (const lang of DEMO_LANGS) {
    const dir = dirOf(lang);
    const m = messagesFor(lang);
    const data = demoData(lang, now);
    const { inbox, jobs } = data;
    const { body, head } = renderInboxBody({
      m,
      lang,
      now,
      inbox,
      jobs,
      pickups: data.pickups,
      unread: data.unread,
      historyPickups: data.historyPickups,
      connections: data.connections,
      csrf: DEMO_CSRF,
      params: new URLSearchParams(),
      voice: false, // speech-to-text needs the Workers AI binding, so the demo has no voice button
      vapidPublicKey: null, // and no push: there is nothing to subscribe to
      focused: undefined,
      email: "",
      version: "demo",
      demo: { deployHref: QUICKSTART_URL },
    });
    // The same counts the tabs were rendered with, so demo.js counts on from there.
    const groups = groupJobs(jobs, now);
    const counts = {
      offen: inbox.activeTotal,
      spaeter: inbox.snoozedTotal,
      laeuft: groups.needsYou.length + groups.quiet.length,
      verlauf: inbox.history.length,
    };
    // Without JavaScript the tabs and the send button do nothing here (there is no server behind
    // them), so the page says so rather than looking broken. The real app degrades to plain
    // navigation and form posts; only the demo cannot.
    const noscript = `<noscript><p class="meta">${esc(m.demoNeedsScript)}</p></noscript>`;
    const page = layout(
      lang,
      m.appName,
      `${body}\n<script src="demo.js" defer></script>\n${noscript}\n${demoTemplates(m, data, now)}`,
      DEMO_NONCE,
      head,
      ' data-pf-demo="1"',
    );
    files.push({ path: `${dir}index.html`, text: relativize(page, lang) });
    files.push({ path: `${dir}push.js`, text: pushScript(m.js, { live: false }) });
    files.push({ path: `${dir}bulk.js`, text: BULK_SCRIPT });
    files.push({ path: `${dir}demo.js`, text: demoScript(m, data, counts) });
    for (const icon of ICON_PATHS) {
      const found = ICONS[icon];
      if (!found) throw new Error(`demo: icon ${icon} is missing from src/brand-icons.ts`);
      files.push({ path: `${dir}app/${icon.slice("/app/".length)}`, bytes: Uint8Array.from(atob(found.base64), (c) => c.charCodeAt(0)) });
    }
  }
  return files;
}
