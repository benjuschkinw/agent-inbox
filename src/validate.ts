/** Strict input validation for agent-supplied data. Pure functions, no I/O. */

export const LIMITS = {
  maxBodyBytes: 64 * 1024,
  question: 500,
  context: 6000,
  optionCount: 8,
  optionLength: 200,
  recommendation: 300,
  tag: 60,
  why: 1000,
  recommendationReason: 500,
  result: 2000,
  answer: 4000,
  /** One sentence: what the agent does when the deadline passes without an answer. */
  ifNoAnswer: 200,
  /** How far ahead a deadline may lie. Beyond that it is no deadline but a reminder nobody keeps. */
  deadlineMaxAheadMs: 60 * 24 * 60 * 60 * 1000,
  /** Open + answered (not yet done) items per connection. */
  maxActivePerConnection: 50,
  /** New items one connection may create per rolling window (withdrawn/done rows count). */
  askBudget: 200,
  askBudgetWindowMs: 24 * 60 * 60 * 1000,
  /** Done/withdrawn items are purged after this long. */
  retentionMs: 90 * 24 * 60 * 60 * 1000,
  maxConsentFormBytes: 8 * 1024,
  /**
   * Bulk answer form: an answer is 4000 UTF-16 units, worst case 3 UTF-8 bytes each, percent-encoded to 9 (36 KB).
   * 1 MiB holds ~29 such worst-case answers, or all 50 of realistic German text, plus the empty fields of the other open items.
   */
  maxBulkFormBytes: 1024 * 1024,
  maxBulkItems: 50,
  /** Rows per inbox list; the bulk form renders at most maxBulkItems of them. */
  inboxList: 200,
  /** Job status reports (report_status). */
  jobKey: 64,
  jobTitle: 500,
  jobSchedule: 100,
  jobNote: 500,
  /** One sentence: what the human must do himself ("Needs you" on the Running tab). */
  jobAction: 200,
  /** Where to do it; allow-listed schemes only (see checkJobUrl). */
  jobUrl: 500,
  /** Distinct jobs one connection may track. */
  maxJobsPerConnection: 30,
  /** report_status calls one connection may make per hour bucket (updates count, not only new jobs). */
  reportBudget: 600,
  reportBudgetWindowMs: 60 * 60 * 1000,
  /** Jobs without a report for this long are purged (7 days). */
  jobRetentionMs: 7 * 24 * 60 * 60 * 1000,
} as const;

export const JOB_STATES = ["running", "ok", "failed", "waiting", "paused"] as const;
export type JobState = (typeof JOB_STATES)[number];

// C0 controls (except \t \n \r), DEL, C1 controls, and bidirectional override/isolate characters
// (display spoofing) are rejected outright rather than silently stripped.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‪-‮⁦-⁩﻿]/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkText(name: string, value: unknown, max: number, required: boolean): Checked<string> {
  if (typeof value !== "string") return fail(`${name} must be a string`);
  const text = value.trim();
  if (required && text.length === 0) return fail(`${name} must not be empty`);
  if (text.length > max) return fail(`${name} is too long (max ${max} characters)`);
  if (FORBIDDEN_CHARS.test(text)) return fail(`${name} contains forbidden control characters`);
  return { ok: true, value: text };
}

function rejectUnknownKeys(args: Record<string, unknown>, allowed: string[]): string | null {
  const extra = Object.keys(args).filter((key) => !allowed.includes(key));
  return extra.length > 0 ? `unknown argument(s): ${extra.slice(0, 5).join(", ")}` : null;
}

export interface AskInput {
  question: string;
  context: string;
  options: string[] | null;
  recommendation: string | null;
  urgent: boolean;
  tag: string | null;
  why: string | null;
  recommendationReason: string | null;
  /** Epoch ms, in the future and at most LIMITS.deadlineMaxAheadMs ahead; null = no time limit. */
  deadlineAt: number | null;
  ifNoAnswer: string | null;
}

function optionalText(args: Record<string, unknown>, key: string, max: number): Checked<string | null> {
  if (args[key] === undefined || args[key] === null) return { ok: true, value: null };
  return checkText(key, args[key], max, true);
}

/** `now` is injectable so a deadline is judged against one instant (and tests can fix it). */
export function validateAsk(args: unknown, now = Date.now()): Checked<AskInput> {
  if (!isPlainObject(args)) return fail("arguments must be an object");
  const unknown = rejectUnknownKeys(args, [
    "question",
    "context",
    "options",
    "recommendation",
    "urgent",
    "tag",
    "why",
    "recommendation_reason",
    "deadline",
    "if_no_answer",
  ]);
  if (unknown) return fail(unknown);

  const question = checkText("question", args.question, LIMITS.question, true);
  if (!question.ok) return question;
  const context = checkText("context", args.context, LIMITS.context, true);
  if (!context.ok) return context;

  let options: string[] | null = null;
  if (args.options !== undefined && args.options !== null) {
    if (!Array.isArray(args.options)) return fail("options must be an array of strings");
    if (args.options.length > LIMITS.optionCount) return fail(`too many options (max ${LIMITS.optionCount})`);
    const seen = new Set<string>();
    const list: string[] = [];
    for (const [index, raw] of args.options.entries()) {
      const option = checkText(`options[${index}]`, raw, LIMITS.optionLength, true);
      if (!option.ok) return option;
      if (seen.has(option.value)) return fail(`options[${index}] is a duplicate`);
      seen.add(option.value);
      list.push(option.value);
    }
    if (list.length === 1) return fail("provide at least 2 options, or none for a free-text question");
    options = list.length > 0 ? list : null;
  }

  const recommendation = optionalText(args, "recommendation", LIMITS.recommendation);
  if (!recommendation.ok) return recommendation;
  if (args.urgent !== undefined && args.urgent !== null && typeof args.urgent !== "boolean") return fail("urgent must be a boolean");
  const tag = optionalText(args, "tag", LIMITS.tag);
  if (!tag.ok) return tag;
  const why = optionalText(args, "why", LIMITS.why);
  if (!why.ok) return why;
  const reason = optionalText(args, "recommendation_reason", LIMITS.recommendationReason);
  if (!reason.ok) return reason;
  if (reason.value !== null && recommendation.value === null) return fail("recommendation_reason requires a recommendation");

  let deadlineAt: number | null = null;
  if (args.deadline !== undefined && args.deadline !== null) {
    if (typeof args.deadline !== "string") return fail("deadline must be an ISO 8601 string");
    deadlineAt = parseIsoDateTime(args.deadline.trim());
    if (deadlineAt === null) {
      return fail("deadline must be an ISO 8601 date-time with offset or Z, e.g. 2026-12-11T14:00:00+01:00");
    }
    if (deadlineAt <= now) return fail("deadline must be in the future");
    if (deadlineAt > now + LIMITS.deadlineMaxAheadMs) {
      return fail(`deadline must be at most ${LIMITS.deadlineMaxAheadMs / (24 * 60 * 60 * 1000)} days ahead`);
    }
  }
  const ifNoAnswer = optionalText(args, "if_no_answer", LIMITS.ifNoAnswer);
  if (!ifNoAnswer.ok) return ifNoAnswer;
  // Without a deadline there is no moment the fallback would apply, so the UI could not say when
  // "Without an answer" takes effect; the agent is told to send both or neither.
  if (ifNoAnswer.value !== null && deadlineAt === null) return fail("if_no_answer requires a deadline");

  return {
    ok: true,
    value: {
      question: question.value,
      context: context.value,
      options,
      recommendation: recommendation.value,
      urgent: args.urgent === true,
      tag: tag.value,
      why: why.value,
      recommendationReason: reason.value,
      deadlineAt,
      ifNoAnswer: ifNoAnswer.value,
    },
  };
}

export function validateId(args: unknown, extra: string[] = []): Checked<{ id: string; args: Record<string, unknown> }> {
  if (!isPlainObject(args)) return fail("arguments must be an object");
  const unknown = rejectUnknownKeys(args, ["id", ...extra]);
  if (unknown) return fail(unknown);
  if (typeof args.id !== "string" || !UUID.test(args.id)) return fail("id must be an item id as returned by ask");
  return { ok: true, value: { id: args.id, args } };
}

export function validateMarkDone(args: unknown): Checked<{ id: string; result: string }> {
  const base = validateId(args, ["result"]);
  if (!base.ok) return base;
  const result = checkText("result", base.value.args.result, LIMITS.result, true);
  if (!result.ok) return result;
  return { ok: true, value: { id: base.value.id, result: result.value } };
}

export function validateWithdraw(args: unknown): Checked<{ id: string }> {
  const base = validateId(args);
  if (!base.ok) return base;
  return { ok: true, value: { id: base.value.id } };
}

export interface ReportInput {
  job: string;
  title: string;
  state: JobState;
  schedule: string | null;
  note: string | null;
  nextRunAt: number | null;
  action: string | null;
  url: string | null;
}

const JOB_KEY = /^[A-Za-z0-9._-]{1,64}$/;
const ISO_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Strict ISO 8601 date-time with explicit offset -> epoch ms (year 2000-2100), or null if invalid. */
export function parseIsoDateTime(value: string): number | null {
  const m = ISO_DATETIME.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  if (day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  const offset = m[7] as string;
  if (offset !== "Z" && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59)) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || year < 2000 || year > 2100) return null;
  return ms;
}

function checkJobKey(value: unknown): Checked<string> {
  return typeof value === "string" && JOB_KEY.test(value) ? { ok: true, value } : fail("job must be 1-64 characters of A-Z a-z 0-9 . _ -");
}

/**
 * Characters a URL may consist of (RFC 3986 reserved + unreserved). No space, no double quote, no
 * angle brackets, no backslash, no backtick, nothing non-ASCII: the value is rendered into an href,
 * so anything that could be mistaken for markup or for another scheme is refused outright, not
 * escaped away. The apostrophe stays (a legal sub-delimiter) and is escaped at render time like `&`.
 */
const URL_CHARS = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/;
/** Codex deep link to one thread; Codex session ids are thread ids. */
const CODEX_THREAD = /^codex:\/\/threads\/[0-9a-f-]{36}$/;
/** Claude deep links: the local app (claude://code/...) or the web app (claude://claude.ai/...). */
const CLAUDE_LINK = /^claude:\/\/(code|claude\.ai)\/.*$/;
const URL_HELP =
  "url must be an https:// URL, codex://threads/<36-char thread id>, or claude://code/... or claude://claude.ai/...";

/**
 * Strict allow-list for the "where do I do this" link of a job; anything not listed is rejected.
 * Like the other texts the value is trimmed first, so surrounding whitespace is no reason to refuse.
 */
function checkJobUrl(value: unknown): Checked<string> {
  const text = checkText("url", value, LIMITS.jobUrl, true);
  if (!text.ok) return text;
  const url = text.value;
  if (!URL_CHARS.test(url)) return fail("url contains characters that are not allowed in a URL");
  if (CODEX_THREAD.test(url) || CLAUDE_LINK.test(url)) return { ok: true, value: url };
  if (url.startsWith("https://")) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return fail("url is not a valid URL");
    }
    // A string starting with "https://" always parses as https, but credentials, an empty host or a
    // host the parser reads differently than it is written must not pass: "https:///evil" and
    // "https://%65xample.com" are read as another host than they appear to name.
    if (parsed.protocol !== "https:") return fail(URL_HELP);
    if (parsed.username !== "" || parsed.password !== "") return fail("url must not contain credentials");
    if (parsed.hostname === "") return fail("url must have a host");
    if (!url.slice("https://".length).toLowerCase().startsWith(parsed.hostname.toLowerCase())) {
      return fail("url must name its host directly after https://");
    }
    return { ok: true, value: url };
  }
  return fail(URL_HELP);
}

export function validateReportStatus(args: unknown): Checked<ReportInput> {
  if (!isPlainObject(args)) return fail("arguments must be an object");
  const unknown = rejectUnknownKeys(args, ["job", "title", "state", "schedule", "note", "next_run_at", "action", "url"]);
  if (unknown) return fail(unknown);
  const job = checkJobKey(args.job);
  if (!job.ok) return job;
  const title = checkText("title", args.title, LIMITS.jobTitle, true);
  if (!title.ok) return title;
  if (typeof args.state !== "string" || !(JOB_STATES as readonly string[]).includes(args.state)) {
    return fail(`state must be one of: ${JOB_STATES.join(", ")}`);
  }
  let schedule: string | null = null;
  if (args.schedule !== undefined && args.schedule !== null) {
    const s = checkText("schedule", args.schedule, LIMITS.jobSchedule, true);
    if (!s.ok) return s;
    schedule = s.value;
  }
  let note: string | null = null;
  if (args.note !== undefined && args.note !== null) {
    const n = checkText("note", args.note, LIMITS.jobNote, true);
    if (!n.ok) return n;
    note = n.value;
  }
  let nextRunAt: number | null = null;
  if (args.next_run_at !== undefined && args.next_run_at !== null) {
    if (typeof args.next_run_at !== "string") return fail("next_run_at must be an ISO 8601 string");
    nextRunAt = parseIsoDateTime(args.next_run_at.trim());
    if (nextRunAt === null) return fail("next_run_at must be an ISO 8601 date-time with offset, e.g. 2026-12-09T07:00:00+01:00");
  }
  const action = optionalText(args, "action", LIMITS.jobAction);
  if (!action.ok) return action;
  let url: string | null = null;
  if (args.url !== undefined && args.url !== null) {
    const u = checkJobUrl(args.url);
    if (!u.ok) return u;
    url = u.value;
  }
  return { ok: true, value: { job: job.value, title: title.value, state: args.state as JobState, schedule, note, nextRunAt, action: action.value, url } };
}

export function validateClearStatus(args: unknown): Checked<{ job: string }> {
  if (!isPlainObject(args)) return fail("arguments must be an object");
  const unknown = rejectUnknownKeys(args, ["job"]);
  if (unknown) return fail(unknown);
  const job = checkJobKey(args.job);
  return job.ok ? { ok: true, value: { job: job.value } } : job;
}

export function validateNoArgs(args: unknown): Checked<null> {
  if (args === undefined || args === null) return { ok: true, value: null };
  if (!isPlainObject(args)) return fail("arguments must be an object");
  if (Object.keys(args).length > 0) return fail("this tool takes no arguments");
  return { ok: true, value: null };
}

/** Human answer text (inbox form). */
export function validateAnswerText(value: string): Checked<string> {
  return checkText("answer", value, LIMITS.answer, false);
}

export function isItemId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}
