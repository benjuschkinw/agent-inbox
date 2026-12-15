import { dispatchAnswers } from "./events";
import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env";
import { verifyAccess, type AccessResult } from "./access";
import { BRIDGE_LABEL, parseVapid, staticLabels } from "./config";
import { checkCsrf, csrfCookieHeaders, issueCsrf } from "./csrf";
import { errorPage, esc, htmlResponse, redirect, securityHeaders } from "./html";
import { langOf, messagesFor, type Lang, type Messages } from "./i18n";
import { PUBLIC_PWA_PATHS, PWA_PATHS, handlePublicPwa, handlePwa } from "./pwa";
import {
  answerItem,
  clearJob,
  createConnection,
  deleteConnection,
  disconnectConnection,
  getConnection,
  getItemsForHuman,
  isExpired,
  labelExists,
  listConnections,
  listInbox,
  PER_AGENT_LIMIT,
  listJobs,
  listPickups,
  listPickupsFor,
  listUnreadAnswers,
  setSnoozed,
  weeklyQuestionCounts,
  type AgentCount,
  type Inbox,
  type Item,
  type Job,
  type Status,
} from "./store";
import { formatDeadline, formatTime } from "./time";
import { isConnectionId, isOAuthConnectionId, isValidLabel, newOAuthConnectionId, readBoundedText, slugifyLabel, staticConnectionId } from "./util";
import { ANSWER_WAITING_ATTENTION_MS, DEADLINE_SOON_MS, OVERDUE_AFTER_MS, dashboardVersion, isResting } from "./version";
import { LIMITS, isItemId, validateAnswerText, type JobState } from "./validate";

/**
 * Human-facing routes (server-rendered UI in the language of UI_LANG, English by default; the only client script is push.js and voice.js on the inbox page):
 *   GET  /inbox          dashboard header + tabs (?tab=offen|spaeter|laeuft|verlauf): open questions, snoozed, running jobs (report_status), history
 *   POST /inbox/answers  bulk form: answer, snooze ("Später") or bring back several questions at once
 *   POST /inbox/jobs/remove  removes one entry of the Running tab (connection, job); Origin + CSRF like the other forms
 *   /inbox/manifest.webmanifest, sw.js, push.js, voice.js, bulk.js, icon-N.png, version (GET, change check), POST /inbox/push/(un)subscribe, POST /inbox/transcribe  (src/pwa.ts)
 *   GET/POST /authorize  OAuth consent (client approval + connection label)
 * Every route requires a verified Cloudflare Access identity. Agent bearer tokens are never read here.
 */

function statusLabel(m: Messages, status: Status): string {
  return { open: m.statusOpen, answered: m.statusAnswered, done: m.statusDone, withdrawn: m.statusWithdrawn }[status];
}

function accessDenied(lang: Lang, access: Extract<AccessResult, { ok: false }>): Response {
  console.warn(`human access denied: ${access.reason}`);
  const m = messagesFor(lang);
  const message = access.status === 503 ? m.accessNotConfigured : access.status === 403 ? m.accessForbidden : m.accessRequired;
  return errorPage(lang, access.status, message, null);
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

type WaitUntil = (task: Promise<unknown>) => void;
export async function handleHuman(request: Request, env: Env, waitUntil: WaitUntil): Promise<Response> {
  const response = await routeHuman(request, env, waitUntil);
  // The consent page is opened by OAuth connectors, possibly as a popup that relies on window.opener;
  // "same-origin" would sever it. Everywhere else the strict COOP from securityHeaders stays.
  if (new URL(request.url).pathname === "/authorize") response.headers.set("Cross-Origin-Opener-Policy", "unsafe-none");
  return response;
}

async function routeHuman(request: Request, env: Env, waitUntil: WaitUntil): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const lang = langOf(env);
  const m = messagesFor(lang);

  if (path === "/") {
    if (request.method !== "GET" && request.method !== "HEAD") return errorPage(lang, 405, m.methodNotAllowed, null);
    return redirect("/inbox", undefined, 302);
  }
  if (PUBLIC_PWA_PATHS.has(path)) return handlePublicPwa(request, env, path);
  if (path !== "/inbox" && path !== "/inbox/answers" && path !== "/inbox/connections" && path !== "/inbox/connections/disconnect" && path !== "/inbox/jobs/remove" && path !== "/authorize" && !PWA_PATHS.has(path)) {
    return errorPage(lang, 404, m.notFound, null);
  }

  const access = await verifyAccess(request, env);
  if (!access.ok) return accessDenied(lang, access);

  if (PWA_PATHS.has(path)) return handlePwa(request, env, path);
  if (path === "/inbox") {
    return request.method === "GET" ? renderInbox(request, env, access.email, url) : errorPage(lang, 405, m.methodNotAllowed);
  }
  if (path === "/inbox/answers") {
    return request.method === "POST" ? postAnswers(request, env, waitUntil) : errorPage(lang, 405, m.methodNotAllowed);
  }
  if (path === "/inbox/connections") {
    return request.method === "GET" ? renderConnections(request, env, url) : errorPage(lang, 405, m.methodNotAllowed);
  }
  if (path === "/inbox/connections/disconnect") {
    return request.method === "POST" ? postDisconnect(request, env) : errorPage(lang, 405, m.methodNotAllowed);
  }
  if (path === "/inbox/jobs/remove") {
    return request.method === "POST" ? postRemoveJob(request, env) : errorPage(lang, 405, m.methodNotAllowed);
  }
  if (request.method === "GET") return getAuthorize(request, env);
  if (request.method === "POST") return postAuthorize(request, env);
  return errorPage(lang, 405, m.methodNotAllowed, null);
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

export function renderOpenItem(m: Messages, item: Item, csrf: string, voice: boolean, now: number, snoozed: boolean): string {
  const options = item.options ?? [];
  const optionHtml =
    options.length > 0
      ? `<fieldset><legend>${esc(m.chooseAnswer)}</legend>${options
          .map((option, index) => {
            const suggested = item.recommendation === option;
            return `<label><input type="radio" name="choice-${esc(item.id)}" value="${index}"${suggested ? " data-rec" : ""}> ${esc(option)}${
              suggested ? ` <span class="rec">${esc(m.recommended)}</span>` : ""
            }</label>`;
          })
          .join("")}<button type="button" class="secondary clear-choice" hidden>${esc(m.clearChoice)}</button></fieldset>`
      : "";
  // A deadline inside the next day is emphasised; version.ts knows the same threshold, so the page
  // reloads when a question crosses it while it is open.
  const due =
    item.deadlineAt !== null
      ? `<span class="due${item.deadlineAt - now <= DEADLINE_SOON_MS ? " due-soon" : ""}">${esc(m.dueAt(formatDeadline(m, item.deadlineAt)))}</span>`
      : "";
  const labels =
    item.urgent || item.tag || due
      ? `<p class="labels">${item.urgent ? `<span class="urgent-flag">${esc(m.urgent)}</span>` : ""}${item.tag ? `<span class="tag">${esc(item.tag)}</span>` : ""}${due}</p>\n`
      : "";
  const noAnswerHtml = item.ifNoAnswer ? `<p class="noans">${esc(m.withoutAnswer(item.ifNoAnswer))}</p>\n` : "";
  const whyHtml = item.why ? `<h4>${esc(m.whyIAsk)}</h4>\n${agentText(item.why)}\n` : "";
  const suggestHtml = item.recommendation
    ? `<div class="suggest"><strong>${esc(m.suggestHeading)}</strong><p>${esc(item.recommendation)}</p>${
        item.recommendationReason ? `<p class="meta"><span class="why-label">${esc(m.whyRecommended)}</span> ${esc(item.recommendationReason)}</p>` : ""
      }</div>\n`
    : "";
  // Hidden until voice.js confirms the browser can record; the transcript only fills this item's textarea.
  const voiceHtml = voice
    ? `<div class="voice" data-csrf="${esc(csrf)}"><button type="button" class="secondary" hidden>${esc(m.speak)}</button> <span class="meta voice-status" role="status"></span></div>`
    : "";
  const parkHtml = snoozed
    ? `<label><input type="checkbox" name="back-${esc(item.id)}" value="1"> ${esc(m.bringBack)}</label>`
    : `<label><input type="checkbox" name="later-${esc(item.id)}" value="1"> ${esc(m.later)}</label>`;
  return `<article class="item${item.urgent ? " urgent" : ""}" id="item-${esc(item.id)}" tabindex="-1">
${labels}<p class="meta"><span class="dot" aria-hidden="true"></span><strong class="agent">${esc(item.label)}</strong> ${esc(m.asksSuffix)} &middot; <span class="mono" title="${esc(formatTime(m, item.createdAt))}">${esc(ago(m, now - item.createdAt))}</span></p>
<h3>${esc(item.question)}</h3>
${noAnswerHtml}<h4>${esc(m.whatHappened)}</h4>
${agentText(item.context)}
${whyHtml}${suggestHtml}${optionHtml}
<label>${esc(options.length > 0 ? m.ownAnswerWithOption : m.yourAnswer)}
<textarea name="text-${esc(item.id)}" rows="4" maxlength="${LIMITS.answer}"></textarea></label>
${voiceHtml}
${parkHtml}
</article>`;
}

/** First line of an agent's result, cut to a length that fits one row. */
function resultHeadline(result: string): string {
  const first = result.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const text = first.trim();
  const chars = Array.from(text); // by code point, so an emoji is never cut in half
  return chars.length > 120 ? `${chars.slice(0, 119).join("")}…` : text;
}

/**
 * The one line of a history row that says where an answer got to, visible without expanding:
 * waiting for pickup (attention after 24 h), picked up without result, or the result's first line.
 * "Picked up" means the agent's last check_answers is not older than the answer; that check may be a
 * later one than the one that returned it, so the time shown is the last check, not the pickup itself.
 */
function lifecycleLine(m: Messages, item: Item, now: number, pickups: ReadonlyMap<string, number>): string {
  if (item.result !== null) {
    const head = resultHeadline(item.result);
    return head === "" ? "" : `<p class="life life-done">${esc(m.lifeDone(head))}</p>\n`;
  }
  if (item.delivery && (item.status === "answered" || isExpired(item, now))) {
    const tone = item.delivery === "failed" ? "late" : item.delivery === "received" ? "picked" : "wait";
    return `<p class="life life-${tone}">${esc(item.singlePickup ? m.singlePickup : m.delivery[item.delivery])}</p>\n`;
  }
  if (item.status !== "answered" || item.answeredAt === null) return "";
  const checked = pickups.get(item.connectionId);
  if (checked === undefined || checked < item.answeredAt) {
    const late = now - item.answeredAt >= ANSWER_WAITING_ATTENTION_MS;
    return `<p class="life ${late ? "life-late" : "life-wait"}">${m.lifeWaitingHtml(esc(ago(m, now - item.answeredAt)), late)}</p>\n`;
  }
  return `<p class="life life-picked">${m.lifePickedHtml(esc(ago(m, now - checked)))}</p>\n`;
}

/**
 * One row of the history tab: answered, done and withdrawn questions, plus the expired ones.
 * An expired question carries its deadline as the moment it left the inbox, and the fallback the
 * agent announced, so the human can see what happened without it.
 */
export function renderHistoryItem(m: Messages, item: Item, now: number, pickups: ReadonlyMap<string, number>): string {
  const expired = isExpired(item, now);
  // For an expired question the only relevant time is its deadline, so it is labelled as such
  // instead of appearing as a bare timestamp like the answered and withdrawn ones.
  return `<article class="hist">
<p class="meta"><span class="badge badge-${expired ? "expired" : item.status}">${esc(expired ? m.statusExpired : statusLabel(m, item.status))}</span><strong class="agent">${esc(item.label)}</strong> &middot; ${expired ? `${esc(m.historyDue)} ` : ""}<span class="mono">${esc(
    formatTime(m, item.doneAt ?? item.withdrawnAt ?? item.answeredAt ?? (expired ? item.deadlineAt : null) ?? item.createdAt),
  )}</span></p>
<h3>${esc(item.question)}</h3>
${lifecycleLine(m, item, now, pickups)}${expired ? `<p class="meta">${esc(m.notAnswerableAnyMore)}</p>\n` : ""}${
    expired && item.ifNoAnswer ? `<p class="noans">${esc(m.withoutAnswer(item.ifNoAnswer))}</p>\n` : ""
  }${item.answer !== null ? `<p class="meta">${esc(m.yourAnswer)}</p><pre>${esc(item.answer)}</pre>` : ""}
${item.result !== null ? `<p class="meta">${esc(m.agentResult)}</p><pre>${esc(item.result)}</pre>` : ""}
</article>`;
}

function jobStateLabel(m: Messages, state: JobState): string {
  return { running: m.jobRunning, ok: m.jobOk, failed: m.jobFailed, waiting: m.jobWaiting, paused: m.jobPaused }[state];
}

const HOUR = 60 * 60 * 1000;

/** Relative "X ago" for a past duration, in the UI language. */
function ago(m: Messages, ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return m.agoNow;
  if (minutes < 60) return m.agoMinutes(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return m.agoHours(hours);
  return m.agoDays(Math.floor(hours / 24));
}

/** Relative "in X" for a future duration (the compact row of a job that runs without the human). */
function inFuture(m: Messages, ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return m.inNow;
  if (minutes < 60) return m.inMinutes(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return m.inHours(hours);
  return m.inDays(Math.floor(hours / 24));
}

interface JobView {
  job: Job;
  overdue: boolean;
  /** Does not need the human and is silent by the resting rule (version.isResting). */
  resting: boolean;
  failed: boolean;
}

function viewJob(job: Job, now: number): JobView {
  const view: JobView = {
    job,
    failed: job.state === "failed",
    overdue: job.nextRunAt !== null && job.nextRunAt < now - OVERDUE_AFTER_MS,
    resting: false,
  };
  view.resting = !needsHuman(view) && isResting(job, now);
  return view;
}

/**
 * A job needs the human: the agent named an action for him, the job failed, or its next run is
 * overdue. Same predicate as the bounded selection in store.listJobs.
 */
export function needsHuman(view: JobView): boolean {
  return view.job.action !== null || view.failed || view.overdue;
}

/**
 * The three groups of the Running tab: what needs the human (a named action first, then failures,
 * then overdue runs; each by recency of the report), what runs without him, and what rests
 * (silent too long, see version.isResting).
 */
export function groupJobs(jobs: Job[], now: number): { needsYou: JobView[]; quiet: JobView[]; resting: JobView[] } {
  const views = jobs.map((job) => viewJob(job, now));
  const recent = (a: JobView, b: JobView) => b.job.lastReportAt - a.job.lastReportAt;
  const rank = (v: JobView) => (v.job.action !== null ? 0 : v.failed ? 1 : 2);
  return {
    needsYou: views.filter((v) => needsHuman(v)).sort((a, b) => rank(a) - rank(b) || recent(a, b)),
    quiet: views.filter((v) => !needsHuman(v) && !v.resting).sort(recent),
    resting: views.filter((v) => v.resting).sort(recent),
  };
}

/** What the human is to do, in his own words from the agent, or a fallback for a job that only failed or is late. */
function actionText(m: Messages, view: JobView): string | null {
  if (view.job.action !== null) return view.job.action;
  if (view.failed) return m.jobActionFailed;
  if (view.overdue) return m.jobActionOverdue;
  return null;
}

/**
 * The "where" of a job as a real link. The href is the stored value, which passed the scheme
 * allow-list in validate.checkJobUrl, escaped for the attribute; the label names the target app.
 */
function jobLink(m: Messages, url: string): string {
  const codex = url.startsWith("codex://");
  const label = codex ? m.openInCodex : url.startsWith("claude://") ? m.openInClaude : m.openLink;
  // rel only means something for http(s); a custom scheme hands off to the local app.
  const rel = codex || url.startsWith("claude://") ? "" : ' rel="noopener"';
  const link = `<a class="open" href="${esc(url)}"${rel}>${esc(label)}</a>`;
  // ChatGPT on an iPhone reportedly reaches the thread through Codex remote access to the computer, else it may stop at the
  // overview (openai/codex#48668; no documented mobile link format); say so on touch devices.
  return codex ? `${link}<p class="open-note">${esc(m.openInCodexPhoneNote)}</p>` : link;
}

/** "silent for 13 hr" / "silent for 3 days" for a resting entry. */
function stillFor(m: Messages, ms: number): string {
  const hours = Math.floor(ms / HOUR);
  return hours < 48 ? m.jobSilentForHours(hours) : m.jobSilentForDays(Math.floor(hours / 24));
}

function jobFlags(m: Messages, view: JobView, now: number): string {
  return [
    view.overdue ? `<span class="flag">${esc(m.jobOverdue)}</span>` : "",
    view.resting ? `<span class="flag">${esc(stillFor(m, now - view.job.lastReportAt))}</span>` : "",
  ].join("");
}

function jobMeta(m: Messages, view: JobView, now: number): string[] {
  const { job } = view;
  return [
    `<p class="meta">${jobFlags(m, view, now)}<strong class="agent">${esc(job.label)}</strong> &middot; ${esc(m.jobReported)} ${esc(
      ago(m, now - job.lastReportAt),
    )}${job.schedule ? ` &middot; ${esc(job.schedule)}` : ""}</p>`,
    job.nextRunAt !== null ? `<p class="meta">${esc(m.jobNextRun)} ${esc(formatTime(m, job.nextRunAt))}</p>` : "",
  ];
}

/** "Needs you": what to do, where to do it; the agent's note stays out of the way under "Details". */
function renderJobCard(m: Messages, view: JobView, now: number): string {
  const { job } = view;
  const attention = view.failed || view.overdue;
  const action = actionText(m, view);
  const parts = [
    `<article class="job job-${job.state}${attention ? " job-alert" : ""}">`,
    `<h3><span class="state state-${job.state}">${esc(jobStateLabel(m, job.state))}</span>${esc(job.title)}</h3>`,
    action !== null ? `<p class="do">${esc(action)}</p>` : "",
    job.url !== null ? jobLink(m, job.url) : "",
    ...jobMeta(m, view, now),
    job.note ? `<details><summary>${esc(m.jobDetails)}</summary>\n<p class="meta">${esc(job.note)}</p>\n</details>` : "",
    "</article>",
  ];
  return parts.filter(Boolean).join("\n");
}

/** "Runs without you": one line per job (state, title, next run), details on tap. No script needed. */
function renderJobRow(m: Messages, view: JobView, now: number, csrf: string): string {
  const { job } = view;
  const when = job.nextRunAt !== null ? inFuture(m, job.nextRunAt - now) : ago(m, now - job.lastReportAt);
  const parts = [
    '<details class="jrow">',
    `<summary><span class="rowline"><span class="state state-${job.state}">${esc(jobStateLabel(m, job.state))}</span><span class="jt">${esc(
      job.title,
    )}</span><span class="jn">${esc(when)}</span></span></summary>`,
    ...jobMeta(m, view, now),
    job.note ? `<p class="meta">${esc(job.note)}</p>` : "",
    job.url !== null ? jobLink(m, job.url) : "",
    // The human can drop an entry that will not report again; if the agent reports later, it simply reappears.
    `<form method="post" action="/inbox/jobs/remove" class="jremove"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="connection" value="${esc(
      job.connectionId,
    )}"><input type="hidden" name="job" value="${esc(job.job)}"><button type="submit" class="secondary">${esc(m.jobRemove)}</button></form>`,
    "</details>",
  ];
  return parts.filter(Boolean).join("\n");
}

/** The Running panel: what needs the human on top, then what runs without him, then what rests (both collapsed). */
export function renderJobs(m: Messages, jobs: Job[], now: number, csrf: string): string {
  if (jobs.length === 0) {
    // No jobs at all: the same answer as an empty "Needs you", plus why the tab is empty.
    return `<p class="empty">${m.jobsEmptyHtml}</p>`;
  }
  const { needsYou, quiet, resting } = groupJobs(jobs, now);
  const top =
    needsYou.length > 0
      ? `<h2 class="group-h">${esc(m.groupNeedsYou(needsYou.length))}</h2>\n${needsYou.map((v) => renderJobCard(m, v, now)).join("\n")}`
      : `<p class="calm">${esc(m.noJobNeedsYou)}</p>`;
  const rest =
    quiet.length > 0
      ? `<details class="quiet">\n<summary>${esc(m.groupWithoutYou(quiet.length))}</summary>\n${quiet
          .map((v) => renderJobRow(m, v, now, csrf))
          .join("\n")}\n</details>`
      : "";
  const resters =
    resting.length > 0
      ? `<details class="quiet ruht">\n<summary>${esc(m.groupResting(resting.length))}</summary>\n${resting
          .map((v) => renderJobRow(m, v, now, csrf))
          .join("\n")}\n</details>`
      : "";
  return [top, rest, resters].filter(Boolean).join("\n");
}

// Manifest and icons are public (/app/*, outside the Access paths) so they load without cookies.
const pwaHead = (m: Messages, lang: Lang): string => `<link rel="manifest" href="/app/manifest.webmanifest?lang=${lang}">
<link rel="icon" href="/app/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/app/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/app/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(m.appName)}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
`;

// Tab keys are part of the URL (?tab=...) and stay the same in every language.
const TAB_KEYS = ["offen", "spaeter", "laeuft", "verlauf"] as const;
type Tab = (typeof TAB_KEYS)[number];

function tabLabel(m: Messages, tab: Tab): string {
  return { offen: m.tabOpen, spaeter: m.tabLater, laeuft: m.tabRunning, verlauf: m.tabHistory }[tab];
}

function parseTab(value: string | null): Tab {
  return TAB_KEYS.find((key) => key === value) ?? "offen";
}

/** Summary after a bulk submit. Only small integers from the query string are used, never free text. */
function renderFlash(m: Messages, params: URLSearchParams): string {
  const count = (key: string): number => {
    const value = params.get(key);
    return value !== null && /^\d{1,3}$/.test(value) ? Number(value) : 0;
  };
  const [ans, lat, bk, dup, wd, exp] = [count("ans"), count("lat"), count("bk"), count("dup"), count("wd"), count("exp")];
  const parts = [
    ans > 0 ? m.flashAnswered(ans) : "",
    lat > 0 ? m.flashSnoozed(lat) : "",
    bk > 0 ? m.flashRestored(bk) : "",
    dup > 0 ? m.flashDuplicate(dup) : "",
    wd > 0 ? m.flashWithdrawn(wd) : "",
    count("rm") > 0 ? m.flashJobRemoved : "",
    exp > 0 ? m.flashExpired(exp) : "",
  ].filter(Boolean);
  return parts.length > 0 ? `<p class="notice">${esc(parts.join(" "))}</p>` : "";
}

/**
 * Every connected agent: those with open questions first (by count), then the idle ones (0 open) by label.
 * A static status-only token that has never picked up answers is no agent that asks or reads: its idle
 * row would only duplicate the real agent next to it ("0 ... never picked up"), so it is left out.
 */
export function agentRows(
  inbox: Inbox,
  connections: { id: string; label: string; static?: boolean }[],
  pickups: ReadonlyMap<string, number> = new Map(),
  unread: ReadonlyMap<string, number> = new Map(),
): { connectionId: string; label: string; count: number }[] {
  // A full (bounded) breakdown may omit agents that have open questions: then a missing entry
  // does not prove 0 open, so idle rows are only added when the breakdown is complete.
  if (inbox.perAgent.length >= PER_AGENT_LIMIT) return inbox.perAgent;
  const listed = new Set(inbox.perAgent.map((a) => a.connectionId));
  const idle = connections
    .filter((c) => !listed.has(c.id) && !(c.static === true && !pickups.has(c.id) && !unread.has(c.id)))
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((c) => ({ connectionId: c.id, label: c.label, count: 0 }));
  return [...inbox.perAgent, ...idle];
}

/** What an agent has done with its answers: unread ones stand out; otherwise when it last looked. Trusted HTML. */
function pickupText(m: Messages, picked: number | undefined, unread: number, now: number): string {
  if (unread > 0) {
    const lead = `<span class="unread">${esc(m.unreadAnswers(unread))}</span>`;
    return `${lead} &middot; ${esc(picked === undefined ? m.neverCheckedAfterUnread : m.lastCheckedAfterUnread(ago(m, now - picked)))}`;
  }
  return esc(picked === undefined ? m.neverChecked : m.lastChecked(ago(m, now - picked)));
}

function renderDashboard(
  m: Messages,
  inbox: Inbox,
  connections: { id: string; label: string; static?: boolean }[],
  pickups: ReadonlyMap<string, number>,
  unread: ReadonlyMap<string, number>,
  now: number,
): string {
  const total = inbox.activeTotal;
  const urgent = inbox.urgentTotal;
  const kpi = `<div class="kpi">
<div><span class="num">${total}</span><span class="kpi-l">${esc(m.kpiOpen)}</span></div>
<div><span class="num">${urgent}</span><span class="kpi-l"><span class="dot${urgent > 0 ? " dot-urgent" : ""}" aria-hidden="true"></span>${esc(m.kpiUrgent)}</span></div>
<div><span class="num">${inbox.snoozedTotal}</span><span class="kpi-l">${esc(m.kpiLater)}</span></div>
</div>`;
  const zero = total === 0 ? `\n<p class="big">${esc(m.zeroOpen)}</p>` : "";
  const rows = agentRows(inbox, connections, pickups, unread).map(({ connectionId, label, count }) => {
    const picked = pickups.get(connectionId);
    return `<li${count === 0 ? ' class="idle"' : ""}><strong>${count}</strong><span class="name" title="${esc(label)}">${esc(label)}</span><span class="meta">${pickupText(m, picked, unread.get(connectionId) ?? 0, now)}</span></li>`;
  });
  return `<div class="dash">\n${kpi}${zero}\n${rows.length > 0 ? `<ul class="agents" title="${esc(m.pickupHint)}" aria-describedby="agents-hint">${rows.join("")}</ul>\n<p id="agents-hint" hidden>${esc(m.pickupHint)}</p>` : ""}\n</div>`;
}

/**
 * Everything the inbox page renders from. `renderInbox` fills it from D1 and the request; the static
 * GitHub Pages demo (src/demo.ts, not reachable from src/index.ts) fills it from fixtures.
 */
export interface InboxView {
  m: Messages;
  lang: Lang;
  /** One instant for every list and card on the page. */
  now: number;
  inbox: Inbox;
  jobs: Job[];
  /** connectionId -> last check_answers, for the dashboard rows. */
  pickups: ReadonlyMap<string, number>;
  /** connectionId -> answers the agent has not read yet. */
  unread: ReadonlyMap<string, number>;
  /** The same, limited to the history items (their lifecycle line). */
  historyPickups: ReadonlyMap<string, number>;
  connections: { id: string; label: string; static?: boolean }[];
  csrf: string;
  /** Query string of the request: the selected tab and the small integer flash counters. */
  params: URLSearchParams;
  /** Voice button (Workers AI configured). */
  voice: boolean;
  /** VAPID public key, or null when push is not configured. */
  vapidPublicKey: string | null;
  /** The question a tapped notification points at (?focus=): shown first on "Offen". */
  focused: Item | undefined;
  email: string;
  version: string;
  /**
   * Demo chrome instead of the account footer. ONLY the static demo passes it; `renderInbox` always
   * passes null, and nothing in the request can change that (tests/demo.test.ts).
   */
  demo: DemoChrome | null;
}

/** The two things the static demo replaces in the footer, with no account and nothing to sign out of. */
export interface DemoChrome {
  /** Where "Deploy your own" points: the README quickstart. */
  deployHref: string;
}

async function renderInbox(request: Request, env: Env, email: string, url: URL): Promise<Response> {
  const lang = langOf(env);
  const m = messagesFor(lang);
  // Read first: a change between this and the queries below only costs one extra refresh, while the
  // other order could stamp old data with a newer version and never refresh.
  const version = await dashboardVersion(env);
  // One instant for the queries and for rendering: otherwise a question could expire between the
  // list and the card and appear in both the open list and the history.
  const now = Date.now();
  const [inbox, jobs, pickups, unread, oauth] = await Promise.all([
    listInbox(env.DB, now),
    listJobs(env.DB, now),
    listPickups(env.DB),
    listUnreadAnswers(env.DB),
    listConnections(env.DB),
  ]);
  const connections = [
    ...oauth.map((c) => ({ id: c.id, label: c.label })),
    ...[...staticLabels(env)].map((label) => ({ id: staticConnectionId(label), label, static: true })),
  ];
  const historyPickups = await listPickupsFor(env.DB, inbox.history.map((i) => i.connectionId));
  const csrf = issueCsrf(request);
  // A tapped notification passes ?focus=<id>: that question is shown first on Offen even when it would fall beyond the limit.
  const focusId = url.searchParams.get("focus");
  const focus = isItemId(focusId) ? (await getItemsForHuman(env.DB, [focusId])).get(focusId) : undefined;
  const vapid = parseVapid(env);
  const { body, head } = renderInboxBody({
    m,
    lang,
    now,
    inbox,
    jobs,
    pickups,
    unread,
    historyPickups,
    connections,
    csrf: csrf.token,
    params: url.searchParams,
    voice: !!env.AI,
    vapidPublicKey: vapid ? vapid.publicKey : null,
    focused: focus && focus.status === "open" && focus.snoozedAt === null && !isExpired(focus, now) ? focus : undefined,
    email,
    version,
    demo: null, // a deployment is never a demo; only src/demo.ts passes chrome here
  });
  return htmlResponse(lang, m.appName, body, { extraHeaders: csrfCookieHeaders(csrf.setCookie), pwa: true, head });
}

/** The inbox page: dashboard, tabs, all four panels and the footer. No I/O, so the demo can render it too. */
export function renderInboxBody(view: InboxView): { body: string; head: string } {
  const { m, lang, now, inbox, jobs, csrf, demo } = view;
  const { history } = inbox;
  const tab = parseTab(view.params.get("tab"));
  // The tab counts what needs him or runs without him; resting entries are not "running".
  const jobGroups = groupJobs(jobs, now);
  const counts: Record<Tab, number> = {
    offen: inbox.activeTotal,
    spaeter: inbox.snoozedTotal,
    laeuft: jobGroups.needsYou.length + jobGroups.quiet.length,
    verlauf: history.length,
  };
  const nav = `<div class="tabs" role="tablist" aria-label="${esc(m.tabsLabel)}">${TAB_KEYS.map(
    (key) =>
      `<a href="/inbox?tab=${key}" role="tab" id="tab-${key}" aria-controls="panel-${key}" aria-selected="${key === tab}" data-tab="${key}">${esc(tabLabel(m, key))} (${counts[key]})</a>`,
  ).join("")}</div>`;

  const pushBox =
    view.vapidPublicKey !== null
      ? `<div id="push-controls" data-vapid="${esc(view.vapidPublicKey)}" data-csrf="${esc(csrf)}">
<button type="button" id="push-toggle" class="secondary" hidden>${esc(m.pushEnable)}</button>
<p class="meta" id="push-status" role="status"></p>
</div>`
      : `<p class="meta">${esc(m.pushNotConfigured)}</p>`;
  // push.js also refreshes the page (return to the app, tapped notification), so it loads without push too.
  const pushScript = '<script src="/inbox/push.js" defer></script>';

  const { voice, focused } = view;
  let scripts = "";
  const renderQuestions = (key: "offen" | "spaeter"): string => {
    const all = key === "offen" ? inbox.active : inbox.snoozed;
    // Each form renders at most the number of questions the server accepts in one submit (single source: LIMITS.maxBulkItems).
    const items = (key === "offen" && focused ? [focused, ...all.filter((item) => item.id !== focused.id)] : all).slice(0, LIMITS.maxBulkItems);
    const hidden = counts[key] - items.length;
    if (items.length === 0) return `<p class="empty">${esc(key === "offen" ? m.zeroOpen : m.emptyLater)}</p>`;
    const hasSuggestion = items.some((item) => item.recommendation !== null && (item.options ?? []).includes(item.recommendation));
    // The shortcut hint belongs to a question list only: the other panels have no questions to navigate.
    return `<p class="kb-hint" aria-hidden="true">${m.kbHintHtml}</p>
<form method="post" action="/inbox/answers">
<input type="hidden" name="csrf" value="${esc(csrf)}">
<input type="hidden" name="tab" value="${key}">
${items.map((item) => renderOpenItem(m, item, csrf, voice, now, key === "spaeter")).join("\n")}
${hidden > 0 ? `<p class="notice">${esc(m.moreAfterSend(hidden))}</p>` : ""}
<div class="sendbar">
<button type="submit">${esc(m.sendAnswers)}</button>${hasSuggestion ? `\n<button type="button" class="secondary take-suggestions" hidden>${esc(m.takeSuggestions)}</button>` : ""}
</div>
</form>`;
  };
  const contents: Record<Tab, string> = {
    offen: renderQuestions("offen"),
    spaeter: renderQuestions("spaeter"),
    laeuft: renderJobs(m, jobs, now, csrf),
    verlauf:
      history.length === 0
        ? `<p class="empty">${esc(m.emptyHistory)}</p>`
        : history.map((item) => renderHistoryItem(m, item, now, view.historyPickups)).join("\n"),
  };
  // All four panels are in the page: push.js switches them without a request; without JS the links still navigate.
  const panels = TAB_KEYS.map(
    (key) => `<section role="tabpanel" id="panel-${key}" aria-labelledby="tab-${key}" data-tab="${key}"${key === tab ? "" : " hidden"}>\n${contents[key]}\n</section>`,
  ).join("\n");
  if (contents.offen.includes("<form") || contents.spaeter.includes("<form")) {
    scripts += '\n<script src="/inbox/bulk.js" defer></script>';
    if (voice) scripts += '\n<script src="/inbox/voice.js" defer></script>';
  }

  // The demo says once, quietly, that nothing leaves the browser, and its footer has no account to
  // show and nothing to sign out of: it points at the quickstart instead.
  const banner = demo ? `\n<p class="meta">${m.demoBannerHtml}</p>` : "";
  const footer = demo
    ? `<footer>
${pushScript}
<p class="meta">Demo · <a href="${esc(demo.deployHref)}">${esc(m.demoDeployOwn)} →</a></p>
</footer>`
    : `<footer>
${pushBox}
${pushScript}
<p class="meta">${esc(m.signedInAs)} ${esc(view.email)} · <a href="/inbox?tab=${tab}" data-pf-refresh>${esc(m.refresh)}</a> · <a href="/inbox/connections">${esc(m.connections)}</a></p>
</footer>`;
  const body = `<h1>${esc(m.appName)}</h1>${banner}
${renderDashboard(m, inbox, view.connections, view.pickups, view.unread, now)}
${nav}
${renderFlash(m, view.params)}
${panels}
${footer}${scripts}`;
  return { body, head: `${pwaHead(m, lang)}<meta name="pf-version" content="${esc(view.version)}">\n` };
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
async function postAnswers(request: Request, env: Env, waitUntil: WaitUntil): Promise<Response> {
  const lang = langOf(env);
  const m = messagesFor(lang);
  const parsed = await readForm(request, LIMITS.maxBulkFormBytes);
  if (!parsed.ok) {
    return parsed.reason === "too_large"
      ? errorPage(lang, 413, m.tooMuchAtOnce)
      : errorPage(lang, 400, m.invalidRequest);
  }
  const form = parsed.form;
  if (checkCsrf(request, env, formString(form, "csrf"))) return errorPage(lang, 403, m.csrfReload);

  const entries = collectEntries(form);
  if (entries.length === 0) return errorPage(lang, 400, m.nothingEntered);
  if (entries.length > LIMITS.maxBulkItems) return errorPage(lang, 400, m.tooManyItems(LIMITS.maxBulkItems));
  const items = await getItemsForHuman(env.DB, entries.map((e) => e.id));

  const plan: { item: Item; answer: string | null; later: boolean; back: boolean }[] = [];
  for (const entry of entries) {
    const item = items.get(entry.id);
    if (!item) return errorPage(lang, 404, m.questionNotFound);
    const textCheck = validateAnswerText(entry.text);
    if (!textCheck.ok) {
      return errorPage(lang, 400, entry.text.length > LIMITS.answer ? m.answerTooLong(item.question, LIMITS.answer) : m.answerBadChars(item.question));
    }
    let choice: string | null = null;
    if (entry.choice !== "") {
      // The option text comes from the stored item, never from the form.
      const index = /^\d{1,2}$/.test(entry.choice) ? Number(entry.choice) : -1;
      choice = item.options?.[index] ?? null;
      if (choice === null) return errorPage(lang, 400, m.invalidChoice(item.question));
    }
    const answer = [choice, textCheck.value].filter((part): part is string => !!part).join("\n\n");
    plan.push({ item, answer: answer === "" ? null : answer, later: entry.later, back: entry.back });
  }

  const tally = { ans: 0, lat: 0, bk: 0, dup: 0, wd: 0, exp: 0 };
  for (const { item, answer, later, back } of plan) {
    // Each item is judged by the clock of its own write, not by one frozen at the start: the writes
    // run one after another, and a deadline that passes in between must still stop the later ones.
    const now = Date.now();
    // The page was rendered before this deadline passed: the question is in the history now and
    // answering, parking or bringing it back is no longer possible (the writes refuse it as well).
    if (isExpired(item, now)) {
      tally.exp++;
    } else if (answer !== null) {
      const outcome = await answerItem(env.DB, item.id, answer);
      if (outcome.ok) tally.ans++;
      else if (outcome.expired) tally.exp++;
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
  if (tally.ans && env.MCP_EVENTS === "openai") waitUntil(dispatchAnswers(env));
  const query = new URLSearchParams({ tab: parseTab(formString(form, "tab")) });
  for (const [key, value] of Object.entries(tally)) if (value > 0) query.set(key, String(value));
  return redirect(`/inbox?${query}`);
}

/** Removes one entry of the Running tab by (connection, job). Idempotent: an entry that is already gone just returns to the tab. */
async function postRemoveJob(request: Request, env: Env): Promise<Response> {
  const lang = langOf(env);
  const m = messagesFor(lang);
  const parsed = await readForm(request, 2048);
  if (!parsed.ok) return errorPage(lang, parsed.reason === "too_large" ? 413 : 400, m.invalidRequest);
  const form = parsed.form;
  if (checkCsrf(request, env, formString(form, "csrf"))) return errorPage(lang, 403, m.csrfReload);
  const connection = formString(form, "connection");
  const job = formString(form, "job");
  if (!isConnectionId(connection) || job === null || !/^[A-Za-z0-9._-]{1,64}$/.test(job)) return errorPage(lang, 400, m.invalidEntry);
  const removed = await clearJob(env.DB, connection, job);
  return redirect(removed ? "/inbox?tab=laeuft&rm=1" : "/inbox?tab=laeuft");
}

// ---------------------------------------------------------------- connections (list, disconnect)

/** 8-point trend line, 72x24, inline SVG (presentation attributes only; CSP forbids style attributes). */
function sparkline(m: Messages, series: number[]): string {
  const max = Math.max(1, ...series);
  const points = series
    .map((n, i) => `${(2 + (i * 68) / Math.max(1, series.length - 1)).toFixed(1)},${(22 - (n / max) * 20).toFixed(1)}`)
    .join(" ");
  return `<svg class="spark" width="72" height="24" viewBox="0 0 72 24" role="img" aria-label="${esc(m.sparkAria)}"><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

async function renderConnections(request: Request, env: Env, url: URL): Promise<Response> {
  const lang = langOf(env);
  const m = messagesFor(lang);
  const [oauth, pickups, unread, weekly] = await Promise.all([listConnections(env.DB), listPickups(env.DB), listUnreadAnswers(env.DB), weeklyQuestionCounts(env.DB)]);
  const statics = [...staticLabels(env)].sort();
  const csrf = issueCsrf(request);
  const now = Date.now();
  const last = (id: string): string => {
    return pickupText(m, pickups.get(id), unread.get(id) ?? 0, now);
  };
  const head = (label: string, sub: string, id: string): string => {
    const series = weekly.get(id) ?? new Array<number>(8).fill(0);
    const last7 = series[series.length - 1] ?? 0;
    return `<div class="conn-head">
<span class="avatar" aria-hidden="true">${esc([...label][0]?.toUpperCase() ?? "?")}</span>
<div class="conn-main"><h3 class="agent">${esc(label)}</h3><p class="meta">${sub}</p><p class="meta mono">${esc(m.questionsIn7Days(last7))}</p></div>
<div class="conn-spark">${sparkline(m, series)}</div>
</div>`;
  };
  const oauthRows = oauth.map(
    (c) => `<article class="conn">
${head(c.label, m.oauthConnectedHtml(esc(formatTime(m, c.createdAt)), last(c.id)), c.id)}
<form method="post" action="/inbox/connections/disconnect">
<input type="hidden" name="csrf" value="${esc(csrf.token)}">
<input type="hidden" name="id" value="${esc(c.id)}">
<label><input type="checkbox" name="confirm" value="yes" required> ${esc(m.disconnectConfirm(c.label))}</label>
<div class="sendbar"><button type="submit" class="secondary danger">${esc(m.disconnectButton)}</button></div>
</form>
</article>`,
  );
  const staticRows = statics.map(
    (label) => `<article class="conn">
${head(label, m.staticTokenHtml(last(staticConnectionId(label))), staticConnectionId(label))}
<p class="meta">${esc(label === BRIDGE_LABEL && env.BRIDGE_TOKEN_HASH !== undefined ? m.bridgeRemoval : m.staticRemoval)}</p>
</article>`,
  );
  const flash =
    url.searchParams.get("disconnected") === "1"
      ? `<p class="notice">${esc(m.disconnectedFlash)}${/^\d{1,3}$/.test(url.searchParams.get("wd") ?? "") && url.searchParams.get("wd") !== "0" ? ` ${esc(m.disconnectedWithdrawn(Number(url.searchParams.get("wd"))))}` : ""}</p>`
      : "";
  const body = `<h1>${esc(m.connectionsTitle)}</h1>
${flash}
${oauthRows.length + staticRows.length === 0 ? `<p class="empty">${esc(m.noConnections)}</p>` : [...oauthRows, ...staticRows].join("\n")}
<footer><p class="meta"><a href="/inbox">${esc(m.backToInbox)}</a></p></footer>`;
  return htmlResponse(lang, m.connectionsTitle, body, { extraHeaders: csrfCookieHeaders(csrf.setCookie) });
}

async function postDisconnect(request: Request, env: Env): Promise<Response> {
  const lang = langOf(env);
  const m = messagesFor(lang);
  const parsed = await readForm(request, 2048);
  if (!parsed.ok) return errorPage(lang, parsed.reason === "too_large" ? 413 : 400, m.invalidRequest, "/inbox/connections");
  const form = parsed.form;
  if (checkCsrf(request, env, formString(form, "csrf"))) {
    return errorPage(lang, 403, m.csrfReload, "/inbox/connections");
  }
  const id = formString(form, "id");
  if (!isOAuthConnectionId(id)) return errorPage(lang, 400, m.invalidConnection, "/inbox/connections");
  if (formString(form, "confirm") !== "yes") return errorPage(lang, 400, m.confirmDisconnect, "/inbox/connections");
  if (!(await getConnection(env.DB, id))) return errorPage(lang, 404, m.connectionNotFound, "/inbox/connections");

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
    return errorPage(lang, 502, m.disconnectIncomplete, "/inbox/connections");
  }
  const { withdrawn } = await disconnectConnection(env.DB, id);
  return redirect(`/inbox/connections?disconnected=1&wd=${withdrawn}`);
}

// ---------------------------------------------------------------- OAuth consent

function authorizationFailure(lang: Lang, error: unknown): Response {
  const m = messagesFor(lang);
  // Redirect back only when the library validated client and exact redirect URI.
  if (error instanceof AuthorizationError && error.redirectTo) {
    return redirect(error.redirectTo, undefined, 302);
  }
  if (error instanceof AuthorizationError) {
    return errorPage(lang, 400, m.authInvalid, null);
  }
  if (error instanceof CimdFetchError) {
    return errorPage(lang, 400, m.clientMetadata, null);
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
  const lang = langOf(env);
  const m = messagesFor(lang);
  try {
    const oauth = env.OAUTH_PROVIDER;
    const authRequest = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(authRequest); // first: a failed lookup leaves nothing in KV
    const consent = await oauth.beginConsent(authRequest);
    const csrf = issueCsrf(request);
    const connections = await listConnections(env.DB);
    const taken = new Set([...connections.map((c) => c.label), ...staticLabels(env)]);
    const suggested = freeLabel(slugifyLabel(details.clientName), taken);

    const origin = details.clientDomain
      ? m.publishedByHtml(esc(details.clientDomain))
      : esc(m.unverifiedApp);
    const loopback = details.redirectIsLoopback
      ? `<p class="warn">${m.loopbackWarnHtml}</p>`
      : "";
    const attach =
      connections.length > 0
        ? `<label><input type="radio" name="mode" value="attach"> ${m.modeAttachHtml}</label>
<select name="attach">${connections.map((c) => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join("")}</select>
<p class="warn">${esc(m.attachWarn)}</p>`
        : "";
    const body = `<h1>${esc(m.consentHeading)}</h1>
<p>${m.consentWantsHtml(esc(details.clientName))}</p>
<p>${origin} ${m.redirectGoesToHtml(esc(details.redirectHost))}</p>
${loopback}
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${esc(consent.handle)}">
<input type="hidden" name="csrf" value="${esc(csrf.token)}">
<fieldset><legend>${esc(m.legendConnection)}</legend>
<label><input type="radio" name="mode" value="new" checked> ${esc(m.modeNew)}</label>
<label>${esc(m.labelField)}
<input type="text" name="label" value="${esc(suggested)}" maxlength="40" pattern="[a-z0-9][a-z0-9._\\-]{0,39}" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
<p class="meta">${esc(m.labelHint)}</p>
${attach}
</fieldset>
<button type="submit" name="decision" value="approve">${esc(m.approve)}</button>
<button type="submit" name="decision" value="deny" class="secondary" formnovalidate>${esc(m.deny)}</button>
</form>`;

    const extra = csrfCookieHeaders(csrf.setCookie);
    for (const [name, value] of consent.headers) {
      if (name.toLowerCase() === "set-cookie") extra.append(name, value);
    }
    return htmlResponse(lang, m.consentPageTitle, body, { extraHeaders: extra, restrictFormAction: false });
  } catch (error) {
    return authorizationFailure(lang, error);
  }
}

async function postAuthorize(request: Request, env: Env): Promise<Response> {
  const lang = langOf(env);
  const m = messagesFor(lang);
  const parsed = await readForm(request, LIMITS.maxConsentFormBytes);
  if (!parsed.ok) return errorPage(lang, parsed.reason === "too_large" ? 413 : 400, m.invalidRequest, null);
  const form = parsed.form;
  if (checkCsrf(request, env, formString(form, "csrf"))) {
    return errorPage(lang, 403, m.csrfReconnect, null);
  }
  const handle = formString(form, "handle");
  if (!handle) return errorPage(lang, 400, m.invalidRequest, null);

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
      if (!existing) return errorPage(lang, 400, m.attachMissing, null);
      connectionId = existing.id;
      label = existing.label;
    } else if (mode === "new") {
      label = (formString(form, "label") ?? "").trim();
      if (!isValidLabel(label)) {
        return errorPage(lang, 400, m.labelInvalid, null);
      }
      if (staticLabels(env).has(label) || (await labelExists(env.DB, label))) {
        return errorPage(lang, 409, m.labelTaken(label), null);
      }
      connectionId = newOAuthConnectionId();
    } else {
      return errorPage(lang, 400, m.chooseMode, null);
    }

    const approved = await oauth.approveConsent(request, handle);
    if (mode === "new") {
      // UNIQUE(label) decides a concurrent race for the same label.
      if (!(await createConnection(env.DB, connectionId, label))) {
        return errorPage(lang, 409, m.labelTakenRace(label), null);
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
    return authorizationFailure(lang, error);
  }
}
