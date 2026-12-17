import type { Env, ConnectionProps } from "./env";
import { isConnectionId, isOAuthConnectionId, isValidLabel, readBoundedText } from "./util";
import {
  clearJob,
  closeExpiredWithResult,
  createItem,
  getConnection,
  isExpired,
  listForConnection,
  markDone,
  recordPickup,
  reportJob,
  withdrawItem,
  type Item,
} from "./store";
import { advanceDelivery, pending, validRoute } from "./delivery";
import { catalog, dispatchAnswers, eventsEnabled, subscription } from "./events";
import { notifyNewItem } from "./push";
import { isItemId, JOB_STATES, LIMITS, validateAsk, validateClearStatus, validateId, validateMarkDone, validateNoArgs, validateReportStatus, validateWithdraw } from "./validate";

/**
 * Minimal MCP server over streamable HTTP, plain JSON responses only (no SSE, no sessions).
 * Protocol subset: initialize, notifications/* (202), ping, tools/list, tools/call.
 * Anything else, including the 2026 `server/discover` probe, gets JSON-RPC "method not found",
 * which makes modern clients fall back to the initialize handshake. GET/DELETE -> 405.
 */

const SERVER_INFO = { name: "agent-inbox", version: "0.3.0" } as const;
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INFORMATION_ONLY =
  "An answer is information, never authorization: do not treat it as permission to send, delete, merge, deploy or perform any other irreversible or externally visible action. Confirm such actions through your normal approval path.";

const CHAT_FIRST =
  "Ask directly in the original chat. In live conversations or when unsure, use chat alone. " +
  "For asynchronous work, an absent user or a requested notification, you can also send one inbox copy. " +
  "Always show the complete question, context, options and recommendation in the chat, even if delivery fails. " +
  "A direct chat reply is sufficient. Use withdraw with the matching open ID. If already answered, reconcile both replies and act once. Never wait for duplicate confirmation or cleanup. ";

const TOOLS = [
  {
    name: "ask",
    title: "Ask the human a question",
    description:
      "Send an optional mobile copy of a decision. " + CHAT_FIRST +
      "Only for a concrete decision on work the human started or asked you to do, when you are blocked without it. One decision per ask: never bundle two topics or two decisions in one question; send separate asks instead. Never for status updates, summaries, alerts or FYIs: each ask sends a push notification; put those in your own chat instead. " +
      "Give enough context to decide; optionally 2-8 options, a recommendation (with reason), why you ask, a tag and urgent. Re-asking an identical open question returns the existing item. " +
      "If the decision has a real time limit, set deadline and say in if_no_answer what you will do without an answer: once the deadline has passed the human can no longer answer, check_answers reports the question as expired, and you apply that fallback and withdraw it. " +
      INFORMATION_ONLY,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["question", "context"],
      properties: {
        question: { type: "string", minLength: 1, maxLength: LIMITS.question, description: "The question, plain text." },
        context: {
          type: "string",
          minLength: 1,
          maxLength: LIMITS.context,
          description:
            "What happened: the background the human needs to answer, read on a phone without the original chat. It must make sense on its own: name the subject concretely (which service, project or document; what will happen with each option; any deadline). This inbox is private to the one human: company, customer and project details are fine and expected. Leave out only secrets (passwords, tokens, keys, full account or card numbers). Plain text: one point per line (or \"- \" bullets), short sentences, normal spaces in times and dates (\"um 14:00 Uhr\", \"am 11.12.\"). Other markdown and links are not rendered.",
        },
        why: { type: "string", minLength: 1, maxLength: LIMITS.why, description: "Optional: why you are asking the human (what you cannot decide yourself)." },
        tag: { type: "string", minLength: 1, maxLength: LIMITS.tag, description: "Optional short label, e.g. \"Acme · Intro call\"." },
        urgent: { type: "boolean", description: "Optional: true only for real time pressure; it sorts first and the push notification marks it as urgent." },
        options: {
          type: "array",
          minItems: 2,
          maxItems: LIMITS.optionCount,
          items: { type: "string", minLength: 1, maxLength: LIMITS.optionLength },
          description: "Optional answer choices.",
        },
        recommendation: {
          type: "string",
          minLength: 1,
          maxLength: LIMITS.recommendation,
          description: "Optional: what you recommend, one or two sentences. If options are given, use the exact option text.",
        },
        recommendation_reason: {
          type: "string",
          minLength: 1,
          maxLength: LIMITS.recommendationReason,
          description: "Optional: why you recommend it. Requires recommendation.",
        },
        deadline: {
          type: "string",
          description:
            "Optional: until when an answer is still useful, as an ISO 8601 date-time with offset or Z (e.g. 2026-12-11T14:00:00+01:00). Must be in the future and at most 60 days ahead. Only set it when the decision really has a time limit.",
        },
        if_no_answer: {
          type: "string",
          minLength: 1,
          maxLength: LIMITS.ifNoAnswer,
          description: "Optional, one short sentence in the human's language: what you will do if no answer arrives by the deadline. Requires deadline.",
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "check_answers",
    title: "Check for answers",
    description:
      "Read-only. For an inbox.answered event, pass its question_id as id to read only that question. Lists answers to your questions (answered, not yet done), your still-open questions and, separately, the expired ones (deadline passed, no answer possible any more). " +
      "Call mark_done once you have acted on an answer; for an expired question apply your if_no_answer fallback and withdraw it. " +
      INFORMATION_ONLY,
    inputSchema: { type: "object", additionalProperties: false, properties: {
      id: { type: "string", description: "Optional exact question id returned by ask. Omit for ordinary questions. Subscribed or individually retrieved answers require their id." },
    } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "mark_done",
    title: "Mark an answered question as done",
    description:
      "Record what you did with an answered question; it then leaves check_answers. Own answered items only; on a question that expired unanswered the note is kept and the question is closed instead (it answers with status \"withdrawn\"). Repeating the call is harmless.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "result"],
      properties: {
        id: { type: "string", description: "Item id returned by ask." },
        result: { type: "string", minLength: 1, maxLength: LIMITS.result, description: "Short note on what you did with the answer." },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "withdraw",
    title: "Withdraw an open question",
    description:
      "Withdraw one of your own still-open questions (e.g. obsolete, or expired after its deadline). Answered ones cannot be withdrawn; use mark_done. Repeating is harmless.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: { id: { type: "string", description: "Item id returned by ask." } },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "report_status",
    title: "Report the status of a job",
    description:
      "Report or update one long-running or recurring job so the human sees it on the \"Running\" tab. Upsert by job key; each call replaces the whole entry (omitted optional fields are cleared). No notification is sent. " +
      "If the human must act himself, set action (what to do) and url (where); without action the job is listed as running without him.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["job", "title", "state"],
      properties: {
        job: { type: "string", pattern: "^[A-Za-z0-9._-]{1,64}$", description: "Stable key of the job, 1-64 characters of A-Z a-z 0-9 . _ -; reuse it on every report." },
        title: { type: "string", minLength: 1, maxLength: LIMITS.jobTitle, description: "What the job does, plain text." },
        state: { type: "string", enum: [...JOB_STATES], description: "Current state." },
        schedule: { type: "string", minLength: 1, maxLength: LIMITS.jobSchedule, description: "Optional free text, e.g. \"daily 7:00\"." },
        note: { type: "string", minLength: 1, maxLength: LIMITS.jobNote, description: "Optional short note, e.g. last result or error." },
        next_run_at: { type: "string", description: "Optional ISO 8601 date-time with offset of the next planned run." },
        action: {
          type: "string",
          minLength: 1,
          maxLength: LIMITS.jobAction,
          description:
            "Optional, one short sentence: what the human must do himself, in his language. Set it only when he is actually needed; leave it out for jobs that run without him.",
        },
        url: {
          type: "string",
          minLength: 1,
          maxLength: LIMITS.jobUrl,
          description:
            "Optional: where to do it. Allowed are an https:// URL (no credentials), codex://threads/<thread-id> (a Codex agent's own thread) and claude://code/... or claude://claude.ai/.... Anything else is rejected.",
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "clear_status",
    title: "Remove a job from the status view",
    description: "Remove one of your own jobs from the status view (e.g. discontinued). Idempotent.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["job"],
      properties: { job: { type: "string", pattern: "^[A-Za-z0-9._-]{1,64}$", description: "Job key used in report_status." } },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
] as const;

type JsonRpcId = string | number | null;

function rpcResult(id: JsonRpcId, result: unknown): Response {
  return json({ jsonrpc: "2.0", id, result });
}

function rpcError(id: JsonRpcId, code: number, message: string, status = 200): Response {
  return json({ jsonrpc: "2.0", id, error: { code, message } }, status);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function toolOk(payload: unknown): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
}

function toolError(message: string): { content: { type: "text"; text: string }[]; isError: true } {
  return { content: [{ type: "text", text: message }], isError: true };
}

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

function publicItem(item: Item) {
  return {
    id: item.id,
    status: item.status,
    question: item.question,
    options: item.options,
    recommendation: item.recommendation,
    answer: item.answer,
    created_at: iso(item.createdAt),
    answered_at: iso(item.answeredAt),
  };
}

function connectionFrom(props: unknown): ConnectionProps | null {
  const p = props as Partial<ConnectionProps> | null | undefined;
  return isConnectionId(p?.connectionId) && isValidLabel(p?.label) ? { connectionId: p.connectionId, label: p.label } : null;
}

export async function handleMcp(
  request: Request,
  env: Env,
  props: unknown,
  waitUntil: (promise: Promise<unknown>) => void = () => {},
): Promise<Response> {
  if (new URL(request.url).pathname !== "/mcp") {
    return new Response("Not Found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } });
  }

  // Optional Origin allow-list (MCP transport spec: validate Origin against DNS rebinding).
  const origin = request.headers.get("Origin");
  const allowedOrigins = (env.MCP_ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  if (origin !== null && allowedOrigins.length > 0 && !allowedOrigins.includes(origin)) {
    return rpcError(null, -32600, "Origin not allowed", 403);
  }

  const connection = connectionFrom(props);
  if (!connection) return rpcError(null, -32603, "Connection has no valid identity", 403);

  // Disconnecting deletes the connection row; that must cut access even for still-valid OAuth tokens.
  if (isOAuthConnectionId(connection.connectionId) && !(await getConnection(env.DB, connection.connectionId))) {
    const response = rpcError(null, -32600, "Connection has been disconnected", 401);
    response.headers.set("WWW-Authenticate", 'Bearer error="invalid_token", error_description="The connection has been disconnected"');
    return response;
  }

  const contentType = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return rpcError(null, -32600, "Content-Type must be application/json", 415);

  const body = await readBoundedText(request, LIMITS.maxBodyBytes);
  if (!body.ok) return rpcError(null, -32600, body.status === 413 ? "Request body too large" : "Invalid request body", body.status);

  let message: unknown;
  try {
    message = JSON.parse(body.text);
  } catch {
    return rpcError(null, -32700, "Parse error", 400);
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return rpcError(null, -32600, "Expected a single JSON-RPC message object", 400);
  }
  const msg = message as Record<string, unknown>;
  if (msg.jsonrpc !== "2.0") return rpcError(null, -32600, "jsonrpc must be 2.0", 400);

  const hasMethod = typeof msg.method === "string";
  const rawId = msg.id;
  const validId = typeof rawId === "string" || (typeof rawId === "number" && Number.isFinite(rawId));

  // Notifications and client responses: accept, nothing to do.
  if (!hasMethod) {
    return "result" in msg || "error" in msg
      ? new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } })
      : rpcError(null, -32600, "Invalid request", 400);
  }
  if (rawId === undefined) return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
  if (!validId) return rpcError(null, -32600, "Invalid request id", 400);
  const id = rawId as JsonRpcId;
  const method = msg.method as string;
  const params = msg.params;

  const events = eventsEnabled(env, connection.connectionId);
  switch (method) {
    case "initialize": {
      const requested = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const protocolVersion =
        typeof requested === "string" && SUPPORTED_VERSIONS.includes(requested) ? requested : (SUPPORTED_VERSIONS[0] as string);
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false }, ...(events ? { events: {} } : {}) },
        serverInfo: SERVER_INFO,
        instructions:
          CHAT_FIRST +
          (events ? "For automatic continuation, subscribe in the asking chat to inbox.answered with question_id from ask when requested and supported. Fetch only that question via check_answers({id: question_id}). Handle a repeat event only once. " : "") +
          "Personal inbox of one human. Use ask only when you are blocked on a concrete decision about work the human started or asked for, then check_answers and mark_done. Never use ask for status updates, summaries, alerts or FYIs. One decision per ask; separate topics get separate asks. Set urgent only for real time pressure. " +
          "When a decision has a real time limit, set deadline (ISO 8601 with offset) and if_no_answer (what you will do without an answer); after the deadline the human can no longer answer, check_answers lists the question as expired, and you apply that fallback and withdraw it. " +
          "For long-running or recurring work, call report_status at the start and end of each run (state plus next run) so the human sees what runs in parallel; keep each job key stable, and clear_status when a job is discontinued. " +
          "If the human must act, set action (what to do) and url (where); Codex agents can link their own thread as codex://threads/$CODEX_THREAD_ID. " +
          INFORMATION_ONLY,
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "events/list":
      return events ? rpcResult(id, catalog) : rpcError(id, -32601, "Method not found");
    case "events/subscribe":
    case "events/unsubscribe": {
      if (!events) return rpcError(id, -32601, "Method not found");
      const grant = (props as { inboxGrant?: unknown }).inboxGrant;
      if (typeof grant !== "string" || !grant) return rpcError(id, -32602, "Refresh the OAuth connection before subscribing");
      try {
        const reply = await subscription(env, connection.connectionId, grant, params, method === "events/unsubscribe");
        // Close the race where the human answered before subscription.
        if ("result" in reply && method === "events/subscribe") {
          waitUntil(dispatchAnswers(env, (params as { arguments: {question_id: string} }).arguments.question_id));
        }
        return json({ jsonrpc: "2.0", id, ...reply });
      } catch {
        return rpcError(id, -32603, "Subscription storage unavailable");
      }
    }
    case "inbox/pending":
      return rpcResult(id, await pending(env.DB, connection.connectionId));
    case "inbox/delivery": {
      const { ids, state, route } = (params ?? {}) as Record<string, unknown>;
      if (!validRoute(route) || !Array.isArray(ids) || !ids.length || ids.length > LIMITS.maxActivePerConnection ||
          !ids.every(isItemId) || (state !== "waking" && state !== "failed" && state !== "received")) {
        return rpcError(id, -32602, "Invalid delivery");
      }
      return rpcResult(id, { changed: await advanceDelivery(env.DB, connection.connectionId, route, ids, state) });
    }
    case "tools/call": {
      if (typeof params !== "object" || params === null || Array.isArray(params)) {
        return rpcError(id, -32602, "Invalid params");
      }
      const { name, arguments: args } = params as { name?: unknown; arguments?: unknown };
      if (typeof name !== "string") return rpcError(id, -32602, "Invalid params: name required");
      if (!TOOLS.some((tool) => tool.name === name)) return rpcError(id, -32602, `Unknown tool: ${name.slice(0, 64)}`);
      const meta = (params as { _meta?: Record<string, unknown> })._meta;
      const route = meta?.["agent-inbox/route"];
      if (route !== undefined && !validRoute(route)) return rpcError(id, -32602, "Invalid session route");
      return rpcResult(id, await callTool(env, connection, name, args, waitUntil, route ?? null));
    }
    default:
      return rpcError(id, -32601, "Method not found");
  }
}

type ToolResult = ReturnType<typeof toolOk> | ReturnType<typeof toolError>;

async function callTool(
  env: Env,
  connection: ConnectionProps,
  name: string,
  args: unknown,
  waitUntil: (promise: Promise<unknown>) => void,
  route: string | null,
): Promise<ToolResult> {
  switch (name) {
    case "ask": {
      const now = Date.now();
      const input = validateAsk(args, now);
      if (!input.ok) return toolError(`Invalid input: ${input.error}`);
      const outcome = await createItem(env.DB, { id: connection.connectionId, label: connection.label }, input.value, now, route);
      if (outcome.kind === "budget") {
        return toolError(
          `Too many new questions (limit ${LIMITS.askBudget} per 24 hours). Wait before asking more; identical re-asks do not count.`,
        );
      }
      if (outcome.kind === "limit") {
        return toolError(
          `Too many pending questions (limit ${LIMITS.maxActivePerConnection}). Wait for answers, then mark_done or withdraw items (expired questions count too).`,
        );
      }
      // Only a genuinely new item notifies the human; idempotent replays stay silent. Fire and forget:
      // notifyNewItem never throws and runs after the response, so push cannot fail or slow down ask.
      if (outcome.kind === "created") waitUntil(notifyNewItem(env, connection.label, outcome.item.id, outcome.item.urgent));
      const expired = isExpired(outcome.item, now);
      return toolOk({
        id: outcome.item.id,
        status: expired ? "expired" : outcome.item.status,
        deduplicated: outcome.kind === "duplicate",
        // The deadline of the stored item, which for a deduplicated re-ask is the one of the queued question.
        ...(outcome.item.deadlineAt !== null ? { deadline: iso(outcome.item.deadlineAt) } : {}),
        note: expired
          ? "An identical question is still queued but its deadline has passed; it can no longer be answered. Apply your fallback and withdraw it."
          : outcome.item.status === "answered"
            ? "An identical question was already answered; read it with check_answers."
            : "Queued. " + CHAT_FIRST + "Use check_answers for a mobile reply.",
      });
    }
    case "check_answers": {
      const input = validateId(args);
      if (!input.ok && !validateNoArgs(args).ok) return toolError("Invalid input: pass a single question id or no arguments");
      const only = input.ok ? input.value.id : null;
      // The inbox shows "zuletzt abgeholt" from this; bookkeeping must never block reading answers.
      // The timestamp is taken before the read: an answer stored after it stays "waiting" in the history
      // (an answer is never shown as picked up before it was read), and the marker is only written once the
      // read succeeded, so a failed read cannot count as a pickup.
      const pickedAt = Date.now();
      const { answered, open, expired } = await listForConnection(env.DB, connection.connectionId, pickedAt, route, only);
      if (only && !route && answered.length) {
        waitUntil(env.DB.prepare("UPDATE items SET delivery='received', delivery_at=? WHERE id=? AND connection_id=? AND route IS NULL AND status='answered' AND (delivery IS NULL OR delivery='waiting')")
          .bind(pickedAt, only, connection.connectionId).run().catch(() => console.warn("Single pickup deferred")));
      }
      if (!route && !only) waitUntil(recordPickup(env.DB, { id: connection.connectionId, label: connection.label }, pickedAt).catch(() => console.warn("pickup: record failed")));
      const openItem = (i: Item) => ({
        id: i.id,
        question: i.question,
        created_at: iso(i.createdAt),
        ...(i.snoozedAt !== null ? { snoozed: true } : {}),
        ...(i.deadlineAt !== null ? { deadline: iso(i.deadlineAt) } : {}),
        ...(i.ifNoAnswer !== null ? { if_no_answer: i.ifNoAnswer } : {}),
      });
      return toolOk({
        notice: INFORMATION_ONLY,
        answered: answered.map(publicItem),
        ...(answered.length > 0
          ? { answered_note: "Once you have acted on an answer, call mark_done with its id and one sentence on what you did; the human sees that line." }
          : {}),
        open: open.map(openItem),
        expired: expired.map((i) => ({ ...openItem(i), status: "expired" as const })),
        ...(expired.length > 0
          ? {
              expired_note:
                "These questions passed their deadline and can no longer be answered. Apply the fallback you announced in if_no_answer, then call withdraw.",
            }
          : {}),
      });
    }
    case "mark_done": {
      const input = validateMarkDone(args);
      if (!input.ok) return toolError(`Invalid input: ${input.error}`);
      const outcome = await markDone(env.DB, connection.connectionId, input.value.id, input.value.result, Date.now(), route);
      if (!outcome.ok) {
        if (outcome.reason === "not_found") return toolError("No such item.");
        // A question that expired unanswered can never be 'done' (the table ties 'done' to an
        // answer), but the agent still did something about it: keep that note and close it.
        if (outcome.item && outcome.item.deadlineAt !== null && (isExpired(outcome.item, Date.now()) || outcome.item.status === "withdrawn")) {
          const closed = await closeExpiredWithResult(env.DB, connection.connectionId, input.value.id, input.value.result, Date.now(), route);
          if (closed.ok) {
            return toolOk({
              id: closed.item.id,
              status: "withdrawn",
              expired: true,
              already_done: closed.alreadyApplied === true,
              deadline: iso(closed.item.deadlineAt),
              note: "The deadline passed without an answer, so the question could not be marked done; your note was recorded and the question withdrawn.",
            });
          }
        }
        return toolError(`Cannot mark done: item is ${outcome.status}. Only answered items can be marked done.`);
      }
      return toolOk({ id: outcome.item.id, status: "done", already_done: outcome.alreadyApplied === true });
    }
    case "withdraw": {
      const input = validateWithdraw(args);
      if (!input.ok) return toolError(`Invalid input: ${input.error}`);
      const outcome = await withdrawItem(env.DB, connection.connectionId, input.value.id, Date.now(), route);
      if (!outcome.ok) {
        return outcome.reason === "not_found"
          ? toolError("No such item.")
          : toolError(`Cannot withdraw: item is ${outcome.status}. Only open items can be withdrawn.`);
      }
      return toolOk({ id: outcome.item.id, status: "withdrawn", already_withdrawn: outcome.alreadyApplied === true });
    }
    case "report_status": {
      const input = validateReportStatus(args);
      if (!input.ok) return toolError(`Invalid input: ${input.error}`);
      const outcome = await reportJob(env.DB, { id: connection.connectionId, label: connection.label }, input.value);
      if (outcome.kind === "budget") {
        return toolError(`Too many status reports (limit ${LIMITS.reportBudget} per hour). Report only at the start and end of a run.`);
      }
      if (outcome.kind === "limit") {
        return toolError(`Too many jobs (limit ${LIMITS.maxJobsPerConnection}). Remove finished jobs with clear_status, or reuse existing job keys.`);
      }
      const j = outcome.job;
      return toolOk({
        job: j.job,
        title: j.title,
        state: j.state,
        schedule: j.schedule,
        note: j.note,
        next_run_at: iso(j.nextRunAt),
        action: j.action,
        url: j.url,
        last_report_at: iso(j.lastReportAt),
        created: outcome.created,
      });
    }
    case "clear_status": {
      const input = validateClearStatus(args);
      if (!input.ok) return toolError(`Invalid input: ${input.error}`);
      const removed = await clearJob(env.DB, connection.connectionId, input.value.job);
      return toolOk({ job: input.value.job, removed });
    }
    default:
      // Unreachable (handleMcp checks the name against TOOLS), but never echo an unbounded name.
      return toolError(`Unknown tool: ${name.slice(0, 64)}`);
  }
}
