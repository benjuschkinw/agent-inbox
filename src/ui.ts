import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env";
import { verifyAccess, type AccessResult } from "./access";
import { parseVapid, staticLabels } from "./config";
import { checkCsrf, csrfCookieHeaders, issueCsrf } from "./csrf";
import { errorPage, esc, htmlResponse, redirect, securityHeaders } from "./html";
import { PUBLIC_PWA_PATHS, PWA_PATHS, handlePublicPwa, handlePwa } from "./pwa";
import {
  answerItem,
  createConnection,
  deleteConnection,
  disconnectConnection,
  getConnection,
  getItemsForHuman,
  labelExists,
  listConnections,
  listInbox,
  listJobs,
  listPickups,
  setSnoozed,
  type AgentCount,
  type Item,
  type Job,
  type Status,
} from "./store";
import { isOAuthConnectionId, isValidLabel, newOAuthConnectionId, readBoundedText, slugifyLabel, staticConnectionId } from "./util";
import { LIMITS, isItemId, validateAnswerText, type JobState } from "./validate";

/**
 * Human-facing routes (server-rendered German UI; the only client script is push.js and voice.js on the inbox page):
 *   GET  /inbox          dashboard header + tabs (?tab=offen|spaeter|laeuft|verlauf): open questions, snoozed, running jobs (report_status), history
 *   POST /inbox/answers  bulk form: answer, snooze ("Später") or bring back several questions at once
 *   /inbox/manifest.webmanifest, sw.js, push.js, voice.js, bulk.js, icon-N.png, POST /inbox/push/(un)subscribe, POST /inbox/transcribe  (src/pwa.ts)
 *   GET/POST /authorize  OAuth consent (client approval + connection label)
 * Every route requires a verified Cloudflare Access identity. Agent bearer tokens are never read here.
 */

const STATUS_LABEL: Record<Status, string> = {
  open: "Offen",
  answered: "Beantwortet",
  done: "Erledigt",
  withdrawn: "Zurückgezogen",
};

// The owner reads the inbox in Germany: show local time (CET/CEST handled by the time zone).
const BERLIN_TIME = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatTime(ms: number | null): string {
  return ms === null ? "" : `${BERLIN_TIME.format(new Date(ms))} Uhr`;
}

function accessDenied(access: Extract<AccessResult, { ok: false }>): Response {
  console.warn(`human access denied: ${access.reason}`);
  const message =
    access.status === 503
      ? "Der Zugang ist nicht konfiguriert."
      : access.status === 403
        ? "Dieses Konto ist nicht berechtigt."
        : "Anmeldung über Cloudflare Access erforderlich.";
  return errorPage(access.status, message, null);
}

type FormResult = { ok: true; form: FormData } | { ok: false; reason: "invalid" | "too_large" };

async function readForm(request: Request, maxBytes: number): Promise<FormResult> {
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return { ok: false, reason: "invalid" };
  const body = await readBoundedText(request, maxBytes);
  if (!body.ok) return { ok: false, reason: body.status === 413 ? "too_large" : "invalid" };
  const form = new FormData();
  for (const [key, value] of new URLSearchParams(body.text)) form.append(key, value);
  return { ok: true, form };
}

function formString(form: FormData, key: string): string | null {
  const value = form.get(key);
  return typeof value === "string" ? value : null;
}

export async function handleHuman(request: Request, env: Env): Promise<Response> {
  const response = await routeHuman(request, env);
  // The consent page is opened by OAuth connectors, possibly as a popup that relies on window.opener;
  // "same-origin" would sever it. Everywhere else the strict COOP from securityHeaders stays.
  if (new URL(request.url).pathname === "/authorize") response.headers.set("Cross-Origin-Opener-Policy", "unsafe-none");
  return response;
}

async function routeHuman(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/") {
    if (request.method !== "GET" && request.method !== "HEAD") return errorPage(405, "Methode nicht erlaubt.", null);
    return redirect("/inbox", undefined, 302);
  }
  if (PUBLIC_PWA_PATHS.has(path)) return handlePublicPwa(request, path);
  if (path !== "/inbox" && path !== "/inbox/answers" && path !== "/inbox/connections" && path !== "/inbox/connections/disconnect" && path !== "/authorize" && !PWA_PATHS.has(path)) {
    return errorPage(404, "Nicht gefunden.", null);
  }

  const access = await verifyAccess(request, env);
  if (!access.ok) return accessDenied(access);

  if (PWA_PATHS.has(path)) return handlePwa(request, env, path);
  if (path === "/inbox") {
    return request.method === "GET" ? renderInbox(request, env, access.email, url) : errorPage(405, "Methode nicht erlaubt.");
  }
  if (path === "/inbox/answers") {
    return request.method === "POST" ? postAnswers(request, env) : errorPage(405, "Methode nicht erlaubt.");
  }
  if (path === "/inbox/connections") {
    return request.method === "GET" ? renderConnections(request, env, url) : errorPage(405, "Methode nicht erlaubt.");
  }
  if (path === "/inbox/connections/disconnect") {
    return request.method === "POST" ? postDisconnect(request, env) : errorPage(405, "Methode nicht erlaubt.");
  }
  if (request.method === "GET") return getAuthorize(request, env);
  if (request.method === "POST") return postAuthorize(request, env);
  return errorPage(405, "Methode nicht erlaubt.", null);
}

// ---------------------------------------------------------------- inbox

/**
 * Agent-written text as readable blocks: each line is its own paragraph (agents put one point per
 * line), lines starting with "- ", "* " or "• " become a list. Everything is escaped; no markup passes.
 */
export function agentText(text: string): string {
  const parts: string[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length > 0) parts.push(`<ul>${bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>`);
    bullets = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    // Fixed-prefix test plus slice: linear, no backtracking on long agent text.
    if (/^[-*\u2022\u2013]\s/.test(line)) {
      bullets.push(line.slice(1).trim());
      continue;
    }
    flush();
    if (line) parts.push(`<p>${esc(line)}</p>`);
  }
  flush();
  return `<div class="text">${parts.join("")}</div>`;
}

function renderOpenItem(item: Item, csrf: string, voice: boolean, now: number, snoozed: boolean): string {
  const options = item.options ?? [];
  const optionHtml =
    options.length > 0
      ? `<fieldset><legend>Antwort wählen</legend>${options
          .map((option, index) => {
            const suggested = item.recommendation === option;
            return `<label><input type="radio" name="choice-${esc(item.id)}" value="${index}"${suggested ? " data-rec" : ""}> ${esc(option)}${
              suggested ? ' <span class="rec">Vorschlag</span>' : ""
            }</label>`;
          })
          .join("")}<button type="button" class="secondary clear-choice" hidden>Auswahl aufheben</button></fieldset>`
      : "";
  const labels =
    item.urgent || item.tag
      ? `<p class="labels">${item.urgent ? '<span class="urgent-flag">dringend</span>' : ""}${item.tag ? `<span class="tag">${esc(item.tag)}</span>` : ""}</p>\n`
      : "";
  const whyHtml = item.why ? `<h4>Warum ich frage</h4>\n${agentText(item.why)}\n` : "";
  const suggestHtml = item.recommendation
    ? `<div class="suggest"><strong>So würde ich antworten</strong><p>${esc(item.recommendation)}</p>${
        item.recommendationReason ? `<p class="meta">${esc(item.recommendationReason)}</p>` : ""
      }</div>\n`
    : "";
  // Hidden until voice.js confirms the browser can record; the transcript only fills this item's textarea.
  const voiceHtml = voice
    ? `<div class="voice" data-csrf="${esc(csrf)}"><button type="button" class="secondary" hidden>Sprechen</button> <span class="meta voice-status" role="status"></span></div>`
    : "";
  const parkHtml = snoozed
    ? `<label><input type="checkbox" name="back-${esc(item.id)}" value="1"> Zurückholen</label>`
    : `<label><input type="checkbox" name="later-${esc(item.id)}" value="1"> Später</label>`;
  return `<article class="item${item.urgent ? " urgent" : ""}" id="item-${esc(item.id)}">
${labels}<p class="meta"><strong>${esc(item.label)}</strong> fragt &middot; <span title="${esc(formatTime(item.createdAt))}">${esc(ago(now - item.createdAt))}</span></p>
<h3>${esc(item.question)}</h3>
<h4>Was passiert ist</h4>
${agentText(item.context)}
${whyHtml}${suggestHtml}${optionHtml}
<label>${options.length > 0 ? "Eigene Antwort oder Ergänzung zur gewählten Option" : "Deine Antwort"}
<textarea name="text-${esc(item.id)}" rows="4" maxlength="${LIMITS.answer}"></textarea></label>
${voiceHtml}
${parkHtml}
</article>`;
}

function renderHistoryItem(item: Item): string {
  return `<article>
<p class="meta"><span class="badge">${STATUS_LABEL[item.status]}</span><strong>${esc(item.label)}</strong> &middot; ${esc(
    formatTime(item.doneAt ?? item.withdrawnAt ?? item.answeredAt ?? item.createdAt),
  )}</p>
<h3>${esc(item.question)}</h3>
${item.answer !== null ? `<p class="meta">Deine Antwort</p><pre>${esc(item.answer)}</pre>` : ""}
${item.result !== null ? `<p class="meta">Was der Agent daraus gemacht hat</p><pre>${esc(item.result)}</pre>` : ""}
</article>`;
}

const JOB_STATE_LABEL: Record<JobState, string> = {
  running: "läuft",
  ok: "erfolgreich",
  failed: "Fehler",
  waiting: "wartet",
  paused: "pausiert",
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** next_run_at more than this far in the past counts as overdue. */
const OVERDUE_AFTER_MS = HOUR;
/** No report for this long (and no next_run_at) counts as stale. */
const STALE_AFTER_MS = 2 * DAY;

/** German "vor X" for a past duration. */
function ago(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "vor wenigen Sekunden";
  if (minutes < 60) return `vor ${minutes} Min.`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `vor ${hours} Std.`;
  const days = Math.floor(hours / 24);
  return `vor ${days} Tagen`;
}

interface JobView {
  job: Job;
  overdue: boolean;
  stale: boolean;
  failed: boolean;
}

function viewJob(job: Job, now: number): JobView {
  return {
    job,
    failed: job.state === "failed",
    overdue: job.nextRunAt !== null && job.nextRunAt < now - OVERDUE_AFTER_MS,
    // A paused job is expected to stay quiet; flagging it as stale would only be noise.
    stale: job.state !== "paused" && job.nextRunAt === null && job.lastReportAt < now - STALE_AFTER_MS,
  };
}

function renderJob(view: JobView, now: number): string {
  const { job } = view;
  const attention = view.failed || view.overdue;
  const flags = [
    view.overdue ? '<span class="flag">überfällig</span>' : "",
    view.stale ? `<span class="flag">seit ${Math.floor((now - job.lastReportAt) / DAY)} Tagen still</span>` : "",
  ].join("");
  return `<article class="job job-${job.state}${attention ? " job-alert" : ""}">
<h3><span class="state state-${job.state}">${JOB_STATE_LABEL[job.state]}</span>${esc(job.title)}</h3>
<p class="meta">${flags}gemeldet ${esc(ago(now - job.lastReportAt))}${job.schedule ? ` &middot; ${esc(job.schedule)}` : ""}</p>
${job.nextRunAt !== null ? `<p class="meta">Nächster Lauf: ${esc(formatTime(job.nextRunAt))}</p>` : ""}
${job.note ? `<p>${esc(job.note)}</p>` : ""}
</article>`;
}

/** Groups jobs by agent label; failed/overdue first within and between groups, then by label. */
function renderJobs(jobs: Job[], now: number): string {
  if (jobs.length === 0) {
    return "<p class=\"empty\">Gerade meldet kein Agent laufende Arbeit. Agenten tragen sich hier selbst ein.</p>";
  }
  const groups = new Map<string, JobView[]>();
  for (const job of jobs) {
    const key = `${job.label}\u0000${job.connectionId}`;
    const list = groups.get(key) ?? [];
    list.push(viewJob(job, now));
    groups.set(key, list);
  }
  const needsAttention = (v: JobView) => (v.failed || v.overdue ? 0 : 1);
  const ordered = [...groups.values()].map((views) =>
    views.sort((a, b) => needsAttention(a) - needsAttention(b) || b.job.lastReportAt - a.job.lastReportAt),
  );
  ordered.sort(
    (a, b) => needsAttention(a[0]!) - needsAttention(b[0]!) || a[0]!.job.label.localeCompare(b[0]!.job.label) || a[0]!.job.connectionId.localeCompare(b[0]!.job.connectionId),
  );
  return ordered
    .map((views) => `<h3 class="meta-heading">${esc(views[0]!.job.label)}</h3>\n${views.map((v) => renderJob(v, now)).join("\n")}`)
    .join("\n");
}

// Manifest and icons are public (/app/*, outside the Access paths) so they load without cookies.
const PWA_HEAD = `<link rel="manifest" href="/app/manifest.webmanifest">
<link rel="apple-touch-icon" href="/app/icon-180.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Postfach">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
`;

const TABS = [
  ["offen", "Offen"],
  ["spaeter", "Später"],
  ["laeuft", "Läuft"],
  ["verlauf", "Verlauf"],
] as const;
type Tab = (typeof TABS)[number][0];

function parseTab(value: string | null): Tab {
  return TABS.find(([key]) => key === value)?.[0] ?? "offen";
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Summary after a bulk submit. Only small integers from the query string are used, never free text. */
function renderFlash(params: URLSearchParams): string {
  const count = (key: string): number => {
    const value = params.get(key);
    return value !== null && /^\d{1,3}$/.test(value) ? Number(value) : 0;
  };
  const [ans, lat, bk, dup, wd] = [count("ans"), count("lat"), count("bk"), count("dup"), count("wd")];
  const parts = [
    ans > 0 ? `${plural(ans, "Antwort", "Antworten")} gesendet.` : "",
    lat > 0 ? `${plural(lat, "Frage", "Fragen")} auf Später gelegt.` : "",
    bk > 0 ? `${plural(bk, "Frage", "Fragen")} zurückgeholt.` : "",
    dup > 0 ? `${plural(dup, "Frage war", "Fragen waren")} schon beantwortet.` : "",
    wd > 0 ? `${plural(wd, "Frage wurde", "Fragen wurden")} vom Agenten zurückgezogen.` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `<p class="notice">${esc(parts.join(" "))}</p>` : "";
}

/** Big number of open (not snoozed) questions, the count per agent and when each agent last read its answers. */
function renderDashboard(total: number, perAgent: AgentCount[], pickups: Map<string, number>, now: number): string {
  const big =
    total === 0
      ? '<p class="big">Gerade wartet keine Frage auf dich.</p>'
      : `<p class="big"><span class="num">${total}</span> offene ${total === 1 ? "Frage" : "Fragen"}</p>`;
  const rows = perAgent.map(({ connectionId, label, count }) => {
    const picked = pickups.get(connectionId);
    return `<li><strong>${count}</strong> ${esc(label)}<span class="meta"> &middot; ${picked === undefined ? "noch nie abgeholt" : `zuletzt abgeholt ${esc(ago(now - picked))}`}</span></li>`;
  });
  return `<div class="dash">\n${big}\n${rows.length > 0 ? `<ul class="agents">${rows.join("")}</ul>` : ""}\n</div>`;
}

async function renderInbox(request: Request, env: Env, email: string, url: URL): Promise<Response> {
  const [inbox, jobs, pickups] = await Promise.all([
    listInbox(env.DB),
    listJobs(env.DB, Date.now() - OVERDUE_AFTER_MS),
    listPickups(env.DB),
  ]);
  const { history } = inbox;
  const now = Date.now();
  const csrf = issueCsrf(request);
  const tab = parseTab(url.searchParams.get("tab"));
  const counts: Record<Tab, number> = { offen: inbox.activeTotal, spaeter: inbox.snoozedTotal, laeuft: jobs.length, verlauf: history.length };
  const nav = `<nav class="tabs" aria-label="Bereiche">${TABS.map(
    ([key, label]) => `<a href="/inbox?tab=${key}"${key === tab ? ' aria-current="page"' : ""}>${label} (${counts[key]})</a>`,
  ).join("")}</nav>`;

  const vapid = parseVapid(env);
  const pushBox = vapid
    ? `<div id="push-controls" data-vapid="${esc(vapid.publicKey)}" data-csrf="${esc(csrf.token)}">
<button type="button" id="push-toggle" class="secondary" hidden>Benachrichtigungen einschalten</button>
<p class="meta" id="push-status" role="status"></p>
</div>
<script src="/inbox/push.js" defer></script>`
    : '<p class="meta">Benachrichtigungen sind auf dem Server nicht eingerichtet.</p>';

  const voice = !!env.AI;
  let content: string;
  let scripts = "";
  if (tab === "offen" || tab === "spaeter") {
    const all = tab === "offen" ? inbox.active : inbox.snoozed;
    // The form renders at most the number of questions the server accepts in one submit (single source: LIMITS.maxBulkItems).
    // A tapped notification passes ?focus=<id>: that question is shown first even when it would fall beyond the limit.
    const focusId = url.searchParams.get("focus");
    const focus = tab === "offen" && isItemId(focusId) ? (await getItemsForHuman(env.DB, [focusId])).get(focusId) : undefined;
    const focused = focus && focus.status === "open" && focus.snoozedAt === null ? focus : undefined;
    const items = (focused ? [focused, ...all.filter((item) => item.id !== focused.id)] : all).slice(0, LIMITS.maxBulkItems);
    const hidden = counts[tab] - items.length;
    if (items.length === 0) {
      content = `<p class="empty">${tab === "offen" ? "Gerade wartet keine Frage auf dich." : "Nichts auf Später."}</p>`;
    } else {
      const hasOptions = items.some((item) => (item.options ?? []).length > 0);
      const hasSuggestion = items.some((item) => item.recommendation !== null && (item.options ?? []).includes(item.recommendation));
      content = `<form method="post" action="/inbox/answers">
<input type="hidden" name="csrf" value="${esc(csrf.token)}">
<input type="hidden" name="tab" value="${tab}">
${items.map((item) => renderOpenItem(item, csrf.token, voice, now, tab === "spaeter")).join("\n")}
${hidden > 0 ? `<p class="notice">${esc(`Weitere ${plural(hidden, "Frage", "Fragen")} nach dem Senden.`)}</p>` : ""}
<div class="sendbar">
<button type="submit">Antworten senden</button>${hasSuggestion ? '\n<button type="button" id="take-suggestions" class="secondary" hidden>Alle Vorschläge übernehmen</button>' : ""}
</div>
</form>`;
      if (hasOptions) scripts += '\n<script src="/inbox/bulk.js" defer></script>';
      if (voice) scripts += '\n<script src="/inbox/voice.js" defer></script>';
    }
  } else if (tab === "laeuft") {
    content = renderJobs(jobs, now);
  } else {
    content = history.length === 0 ? '<p class="empty">Noch nichts beantwortet.</p>' : history.map(renderHistoryItem).join("\n");
  }

  const body = `<h1>Postfach</h1>
${renderDashboard(inbox.activeTotal, inbox.perAgent, pickups, now)}
${nav}
${renderFlash(url.searchParams)}
${content}
<footer>
${pushBox}
<p class="meta">Angemeldet als ${esc(email)} · <a href="/inbox?tab=${tab}">Aktualisieren</a> · <a href="/inbox/connections">Verbindungen</a></p>
</footer>${scripts}`;
  return htmlResponse("Postfach", body, { extraHeaders: csrfCookieHeaders(csrf.setCookie), pwa: true, head: PWA_HEAD });
}

const ITEM_FIELD = /^(choice|text|later|back)-([0-9a-f-]{36})$/;

interface BulkEntry {
  id: string;
  choice: string;
  text: string;
  later: boolean;
  back: boolean;
}

/** Collects the per-item fields of the bulk form, in order of appearance. Items without any input are dropped. */
function collectEntries(form: FormData): BulkEntry[] {
  const entries = new Map<string, BulkEntry>();
  for (const key of form.keys()) {
    const match = ITEM_FIELD.exec(key);
    if (!match || !isItemId(match[2])) continue;
    const id = match[2];
    if (entries.has(id)) continue;
    entries.set(id, {
      id,
      choice: formString(form, `choice-${id}`) ?? "",
      text: formString(form, `text-${id}`) ?? "",
      later: formString(form, `later-${id}`) !== null,
      back: formString(form, `back-${id}`) !== null,
    });
  }
  return [...entries.values()].filter((e) => e.choice !== "" || e.text.trim() !== "" || e.later || e.back);
}

/**
 * Bulk form: every filled-in question is answered (or parked under "Später" / brought back); untouched ones are skipped.
 * Everything is validated before anything is written, so a mistake changes nothing. Each answer is then applied by a
 * conditional UPDATE (open -> answered): answers are immutable, and a question that was answered or withdrawn in the
 * meantime is only reported.
 */
async function postAnswers(request: Request, env: Env): Promise<Response> {
  const parsed = await readForm(request, LIMITS.maxBulkFormBytes);
  if (!parsed.ok) {
    return parsed.reason === "too_large"
      ? errorPage(413, "Das ist zu viel auf einmal. Bitte weniger Fragen gleichzeitig beantworten.")
      : errorPage(400, "Ungültige Anfrage.");
  }
  const form = parsed.form;
  if (checkCsrf(request, env, formString(form, "csrf"))) return errorPage(403, "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte Seite neu laden.");

  const entries = collectEntries(form);
  if (entries.length === 0) return errorPage(400, "Bitte eine Option wählen, eine Antwort eintragen oder eine Frage auf Später legen.");
  if (entries.length > LIMITS.maxBulkItems) return errorPage(400, `Bitte höchstens ${LIMITS.maxBulkItems} Fragen auf einmal senden.`);
  const items = await getItemsForHuman(env.DB, entries.map((e) => e.id));

  const plan: { item: Item; answer: string | null; later: boolean; back: boolean }[] = [];
  for (const entry of entries) {
    const item = items.get(entry.id);
    if (!item) return errorPage(404, "Frage nicht gefunden.");
    const textCheck = validateAnswerText(entry.text);
    if (!textCheck.ok) {
      return errorPage(
        400,
        entry.text.length > LIMITS.answer
          ? `Die Antwort ist zu lang (Frage: ${item.question}). Bitte höchstens ${LIMITS.answer} Zeichen verwenden.`
          : `Die Antwort enthält ungültige Steuerzeichen (Frage: ${item.question}).`,
      );
    }
    let choice: string | null = null;
    if (entry.choice !== "") {
      // The option text comes from the stored item, never from the form.
      const index = /^\d{1,2}$/.test(entry.choice) ? Number(entry.choice) : -1;
      choice = item.options?.[index] ?? null;
      if (choice === null) return errorPage(400, `Ungültige Auswahl (Frage: ${item.question}).`);
    }
    const answer = [choice, textCheck.value].filter((part): part is string => !!part).join("\n\n");
    plan.push({ item, answer: answer === "" ? null : answer, later: entry.later, back: entry.back });
  }

  const tally = { ans: 0, lat: 0, bk: 0, dup: 0, wd: 0 };
  for (const { item, answer, later, back } of plan) {
    if (answer !== null) {
      const outcome = await answerItem(env.DB, item.id, answer);
      if (outcome.ok) tally.ans++;
      else if (outcome.status === "withdrawn") tally.wd++;
      else tally.dup++;
    } else if (later && item.snoozedAt === null) {
      if (await setSnoozed(env.DB, item.id, true)) tally.lat++;
      else if (item.status === "withdrawn") tally.wd++;
      else tally.dup++;
    } else if (back && item.snoozedAt !== null) {
      if (await setSnoozed(env.DB, item.id, false)) tally.bk++;
      else if (item.status === "withdrawn") tally.wd++;
      else tally.dup++;
    }
  }
  const query = new URLSearchParams({ tab: parseTab(formString(form, "tab")) });
  for (const [key, value] of Object.entries(tally)) if (value > 0) query.set(key, String(value));
  return redirect(`/inbox?${query}`);
}

// ---------------------------------------------------------------- connections (list, disconnect)

async function renderConnections(request: Request, env: Env, url: URL): Promise<Response> {
  const [oauth, pickups] = await Promise.all([listConnections(env.DB), listPickups(env.DB)]);
  const statics = [...staticLabels(env.STATIC_TOKEN_HASHES)].sort();
  const csrf = issueCsrf(request);
  const now = Date.now();
  const last = (id: string): string => {
    const picked = pickups.get(id);
    return picked === undefined ? "noch nie abgeholt" : `zuletzt abgeholt ${esc(ago(now - picked))}`;
  };
  const oauthRows = oauth.map(
    (c) => `<article>
<h3>${esc(c.label)}</h3>
<p class="meta">OAuth &middot; verbunden ${esc(formatTime(c.createdAt))} &middot; ${last(c.id)}</p>
<form method="post" action="/inbox/connections/disconnect">
<input type="hidden" name="csrf" value="${esc(csrf.token)}">
<input type="hidden" name="id" value="${esc(c.id)}">
<label><input type="checkbox" name="confirm" value="yes" required> Ja, „${esc(c.label)}“ trennen: Zugang widerrufen, offene Fragen zurückziehen, Status-Meldungen löschen.</label>
<div class="sendbar"><button type="submit" class="secondary">Trennen</button></div>
</form>
</article>`,
  );
  const staticRows = statics.map(
    (label) => `<article>
<h3>${esc(label)}</h3>
<p class="meta">Statischer Token &middot; ${last(staticConnectionId(label))}</p>
<p class="meta">Wird nur über STATIC_TOKEN_HASHES entfernt (Eintrag löschen, Secret neu setzen).</p>
</article>`,
  );
  const flash =
    url.searchParams.get("disconnected") === "1"
      ? `<p class="notice">Verbindung getrennt.${/^\d{1,3}$/.test(url.searchParams.get("wd") ?? "") && url.searchParams.get("wd") !== "0" ? ` ${esc(plural(Number(url.searchParams.get("wd")), "offene Frage wurde", "offene Fragen wurden"))} zurückgezogen.` : ""}</p>`
      : "";
  const body = `<h1>Verbindungen</h1>
${flash}
${oauthRows.length + staticRows.length === 0 ? '<p class="empty">Keine Verbindungen.</p>' : [...oauthRows, ...staticRows].join("\n")}
<footer><p class="meta"><a href="/inbox">Zurück zum Postfach</a></p></footer>`;
  return htmlResponse("Verbindungen", body, { extraHeaders: csrfCookieHeaders(csrf.setCookie) });
}

async function postDisconnect(request: Request, env: Env): Promise<Response> {
  const parsed = await readForm(request, 2048);
  if (!parsed.ok) return errorPage(parsed.reason === "too_large" ? 413 : 400, "Ungültige Anfrage.", "/inbox/connections");
  const form = parsed.form;
  if (checkCsrf(request, env, formString(form, "csrf"))) {
    return errorPage(403, "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte Seite neu laden.", "/inbox/connections");
  }
  const id = formString(form, "id");
  if (!isOAuthConnectionId(id)) return errorPage(400, "Ungültige Verbindung.", "/inbox/connections");
  if (formString(form, "confirm") !== "yes") return errorPage(400, "Bitte das Trennen ausdrücklich bestätigen.", "/inbox/connections");
  if (!(await getConnection(env.DB, id))) return errorPage(404, "Verbindung nicht gefunden.", "/inbox/connections");

  // Revoke every grant first; on a partial failure the row stays and a retry only finds the grants still left.
  try {
    let cursor: string | undefined;
    do {
      const page = await env.OAUTH_PROVIDER.listUserGrants(id, cursor ? { cursor } : undefined);
      for (const grant of page.items) await env.OAUTH_PROVIDER.revokeGrant(grant.id, id);
      cursor = page.cursor;
    } while (cursor);
  } catch (error) {
    console.error("disconnect: revoking grants failed", error instanceof Error ? error.name : "error");
    return errorPage(502, "Trennen unvollständig: Zugänge konnten nicht alle widerrufen werden. Bitte erneut versuchen.", "/inbox/connections");
  }
  const { withdrawn } = await disconnectConnection(env.DB, id);
  return redirect(`/inbox/connections?disconnected=1&wd=${withdrawn}`);
}

// ---------------------------------------------------------------- OAuth consent

function authorizationFailure(error: unknown): Response {
  // Redirect back only when the library validated client and exact redirect URI.
  if (error instanceof AuthorizationError && error.redirectTo) {
    return redirect(error.redirectTo, undefined, 302);
  }
  if (error instanceof AuthorizationError) {
    return errorPage(400, "Die Autorisierungsanfrage ist ungültig, abgelaufen oder wurde bereits verwendet. Bitte im Client erneut verbinden.", null);
  }
  if (error instanceof CimdFetchError) {
    return errorPage(400, "Die Client-Metadaten konnten nicht abgerufen oder geprüft werden.", null);
  }
  throw error;
}

function freeLabel(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base.slice(0, 36)}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return base;
}

async function getAuthorize(request: Request, env: Env): Promise<Response> {
  try {
    const oauth = env.OAUTH_PROVIDER;
    const authRequest = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(authRequest); // first: a failed lookup leaves nothing in KV
    const consent = await oauth.beginConsent(authRequest);
    const csrf = issueCsrf(request);
    const connections = await listConnections(env.DB);
    const taken = new Set([...connections.map((c) => c.label), ...staticLabels(env.STATIC_TOKEN_HASHES)]);
    const suggested = freeLabel(slugifyLabel(details.clientName), taken);

    const origin = details.clientDomain
      ? `Veröffentlicht von <strong>${esc(details.clientDomain)}</strong>.`
      : "Diese App hat sich selbst registriert; ihr Name ist nicht verifiziert.";
    const loopback = details.redirectIsLoopback
      ? '<p class="warn"><strong>Der Zugriff geht an eine App auf diesem Computer.</strong> Nur fortfahren, wenn du die Anmeldung gerade selbst dort gestartet hast.</p>'
      : "";
    const attach =
      connections.length > 0
        ? `<label><input type="radio" name="mode" value="attach"> Bestehende Verbindung übernehmen &ndash; sieht deren Fragen und Antworten</label>
<select name="attach">${connections.map((c) => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join("")}</select>
<p class="warn">Nur wählen, wenn dieser Client genau diese Verbindung fortsetzen soll. Der Name des Clients ist nicht verifiziert und beweist nicht, dass er zu dieser Verbindung gehört.</p>`
        : "";
    const body = `<h1>Verbindung zulassen?</h1>
<p><strong>${esc(details.clientName)}</strong> möchte Fragen in deinem Postfach stellen und Antworten lesen.</p>
<p>${origin} Der Zugriff wird an <strong>${esc(details.redirectHost)}</strong> gesendet.</p>
${loopback}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${esc(consent.handle)}">
<input type="hidden" name="csrf" value="${esc(csrf.token)}">
<fieldset><legend>Verbindung</legend>
<label><input type="radio" name="mode" value="new" checked> Neue, getrennte Verbindung anlegen</label>
<label>Name der neuen Verbindung (Label)
<input type="text" name="label" value="${esc(suggested)}" maxlength="40" pattern="[a-z0-9][a-z0-9._\\-]{0,39}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
<p class="meta">Kleinbuchstaben, Ziffern, Punkt, Unterstrich, Bindestrich. Muss neu sein: Das Label darf keiner bestehenden Verbindung und keinem Token gehören.</p>
${attach}
</fieldset>
<button type="submit" name="decision" value="approve">Zulassen</button>
<button type="submit" name="decision" value="deny" class="secondary" formnovalidate>Ablehnen</button>
</form>`;

    const extra = csrfCookieHeaders(csrf.setCookie);
    for (const [name, value] of consent.headers) {
      if (name.toLowerCase() === "set-cookie") extra.append(name, value);
    }
    return htmlResponse("Verbindung zulassen", body, { extraHeaders: extra, restrictFormAction: false });
  } catch (error) {
    return authorizationFailure(error);
  }
}

async function postAuthorize(request: Request, env: Env): Promise<Response> {
  const parsed = await readForm(request, LIMITS.maxConsentFormBytes);
  if (!parsed.ok) return errorPage(parsed.reason === "too_large" ? 413 : 400, "Ungültige Anfrage.", null);
  const form = parsed.form;
  if (checkCsrf(request, env, formString(form, "csrf"))) {
    return errorPage(403, "Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte im Client erneut verbinden.", null);
  }
  const handle = formString(form, "handle");
  if (!handle) return errorPage(400, "Ungültige Anfrage.", null);

  let createdConnectionId: string | null = null;
  try {
    const oauth = env.OAUTH_PROVIDER;
    if (formString(form, "decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      const headers = securityHeaders(null, { restrictFormAction: false });
      for (const [name, value] of denied.headers) {
        if (name.toLowerCase() === "set-cookie") headers.append(name, value);
      }
      headers.set("Location", denied.redirectTo);
      return new Response(null, { status: 302, headers });
    }

    // Decide and validate the connection BEFORE consuming the one-time handle, so a mistake can be
    // fixed with "back". Access to existing data is only ever granted by the explicit "attach" choice.
    const mode = formString(form, "mode");
    let connectionId: string;
    let label: string;
    if (mode === "attach") {
      const requested = formString(form, "attach");
      // Only OAuth connections exist in the table; static-token connections are not attachable.
      const existing = isOAuthConnectionId(requested) ? await getConnection(env.DB, requested) : null;
      if (!existing) return errorPage(400, "Die gewählte Verbindung existiert nicht. Zurück gehen und neu wählen.", null);
      connectionId = existing.id;
      label = existing.label;
    } else if (mode === "new") {
      label = (formString(form, "label") ?? "").trim();
      if (!isValidLabel(label)) {
        return errorPage(400, "Ungültiges Label. Erlaubt: Kleinbuchstaben, Ziffern, Punkt, Unterstrich, Bindestrich (max. 40). Zurück gehen und korrigieren.", null);
      }
      if (staticLabels(env.STATIC_TOKEN_HASHES).has(label) || (await labelExists(env.DB, label))) {
        return errorPage(
          409,
          `Das Label „${label}“ ist bereits vergeben (bestehende Verbindung oder Token). Zurück gehen und ein neues Label wählen. Nur wenn dieser Client dieselbe Verbindung fortsetzen soll, die Option „Bestehende Verbindung übernehmen“ nutzen.`,
          null,
        );
      }
      connectionId = newOAuthConnectionId();
    } else {
      return errorPage(400, "Bitte wählen: neue Verbindung oder bestehende übernehmen.", null);
    }

    const approved = await oauth.approveConsent(request, handle);
    if (mode === "new") {
      // UNIQUE(label) decides a concurrent race for the same label.
      if (!(await createConnection(env.DB, connectionId, label))) {
        return errorPage(409, `Das Label „${label}“ wurde gerade anderweitig vergeben. Bitte im Client erneut verbinden.`, null);
      }
      createdConnectionId = connectionId;
    }
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, // from storage, not from the form
      userId: connectionId, // internal id (no ':'), not the display label
      metadata: { connectionId, label },
      scope: ["mcp"],
      props: { connectionId, label },
      // One grant per connection and client: re-attaching from the same client replaces the old grant.
      revokeExistingGrants: true,
    });
    createdConnectionId = null; // success: keep the connection
    const headers = securityHeaders(null, { restrictFormAction: false });
    for (const [name, value] of approved.headers) {
      if (name.toLowerCase() === "set-cookie") headers.append(name, value);
    }
    headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers });
  } catch (error) {
    if (createdConnectionId) await deleteConnection(env.DB, createdConnectionId);
    return authorizationFailure(error);
  }
}
