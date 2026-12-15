import { beforeAll, beforeEach, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { dispatchAnswers } from "../src/events";
import { answerItem, listUnreadAnswers } from "../src/store";
import { connectOAuth, connectionIdFor, inboxPage, installFetchMock, makeStaticToken, postAnswer, rpc, shiftTime, staticEnv, tool, uniqueLabel } from "./helpers";

const callback = "https://chatgpt.com/mcp/inbox-test";
const key = crypto.getRandomValues(new Uint8Array(32));
const secret = "whsec_" + btoa(String.fromCharCode(...key));
const replacement = crypto.getRandomValues(new Uint8Array(32));
let signatures: boolean[] = [];
let sent: { payload: any; signatureOK: boolean; id: string | null; noRedirect: boolean }[] = [];
let verifyCount = 0;
let wrongChallenge = false;
let responseStatus = 202;
let duringDelivery: (() => Promise<void>) | undefined;

beforeAll(() => {
  const mock = installFetchMock();
  const original = mock.getMockImplementation()!;
  mock.mockImplementation(async (input, init) => {
    if (typeof input !== "string" || !input.startsWith(callback)) return original(input, init);
    const headers = new Headers(init?.headers);
    const body = String(init!.body);
    const payload = JSON.parse(body);
    const message = [headers.get("webhook-id"), headers.get("webhook-timestamp"), body].join(".");
    const signed = headers.get("webhook-signature")?.split(" ");
    signatures = await Promise.all([key, replacement].map(async bytes => {
      const signingKey = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const mac = await crypto.subtle.sign("HMAC", signingKey, new TextEncoder().encode(message));
      return !!signed?.includes("v1," + btoa(String.fromCharCode(...new Uint8Array(mac))));
    }));
    const signatureOK = signatures.some(Boolean);
    if (payload.type === "verification") {
      verifyCount++;
      if (!signatureOK || init?.redirect !== "manual") return new Response(null, {status: 400});
      return Response.json({ challenge: wrongChallenge ? "no" : payload.challenge });
    }
    sent.push({ payload, signatureOK: signatureOK && headers.get("webhook-id") === payload.eventId,
      id: headers.get("X-MCP-Subscription-Id"), noRedirect: init?.redirect === "manual" });
    if (duringDelivery) await duringDelivery();
    return new Response(null, { status: responseStatus });
  });
});
beforeEach(() => { sent = []; wrongChallenge = false; verifyCount = 0; responseStatus = 202; });

async function fixture() {
  const label = uniqueLabel();
  const { token } = await connectOAuth(label);
  const owner = await connectionIdFor(label);
  const id = (await tool(token, "ask", { question: "Test?", context: "private context" })).data.id;
  const query = async (method: string, params: unknown = {}) => (await (await rpc(token, method, params)).json()) as any;
  const params = { name: "inbox.answered", arguments: {question_id: id}, delivery: { mode: "webhook", url: callback, secret } };
  const subscribe = (override: object = {}) => query("events/subscribe", { ...params, ...override });
  return { token, owner, id, params, query, subscribe };
}

it("discovers an OAuth-only event, verifies the callback, delivers only the id and records only its own pickup", async () => {
  const { token, owner, id, query, subscribe } = await fixture();
  expect((await query("initialize")).result.capabilities.events).toEqual({});
  expect((await query("events/list")).result.events[0].name).toBe("inbox.answered");
  const sub = await subscribe();
  expect(sub.error).toBeUndefined();
  expect((await subscribe()).result.id).toBe(sub.result.id);
  expect(verifyCount).toBe(1);
  expect((await tool(token, "check_answers", {})).data.open).toEqual([]);
  const other = (await tool(token, "ask", {question: "Other?", context:"elsewhere"})).data.id;
  await answerItem(env.DB, other, "Other answer");
  expect((await postAnswer(id, {text: "Private answer"})).status).toBe(303);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ signatureOK: true, noRedirect: true, id: sub.result.id, payload: {
    name: "inbox.answered", data: {question_id:id}, cursor:null,
  } });
  expect(JSON.stringify(sent)).not.toContain("Private");
  expect((await listUnreadAnswers(env.DB)).get(owner)).toBe(2);
  const general = (await tool(token, "check_answers", {})).data;
  expect(general.answered.map((r: any) => r.id)).toEqual([other]);
  expect((await listUnreadAnswers(env.DB)).get(owner)).toBe(1);
  const check = (await tool(token, "check_answers", {id})).data;
  expect((await inboxPage(undefined, "verlauf")).html).toContain("Antwort abgerufen · Ergebnis steht aus");
  expect(check.answered.map((r: any) => r.answer)).toEqual(["Private answer"]);
  expect((await listUnreadAnswers(env.DB)).has(owner)).toBe(false);
  expect((await tool(token, "check_answers", {id:"bad"})).isError).toBe(true);
  await subscribe();
  await dispatchAnswers(env);
  expect(sent).toHaveLength(1);
});

it("rejects foreign, routed, malformed and unverified subscriptions and prevents silent replacement", async () => {
  const { id, params, subscribe, query } = await fixture();
  const foreign = await fixture();
  expect((await foreign.subscribe({ arguments:{question_id:id} })).error.code).toBe(-32602);
  const routed = await query("tools/call", {name:"ask", arguments:{question:"Local?",context:"Local"},
    _meta: {"agent-inbox/route":"a".repeat(64)}});
  expect((await subscribe({ arguments:{ question_id:JSON.parse(routed.result.content[0].text).id } })).error.code).toBe(-32602);
  for (const url of ["https://example.org/hook", "https://chatgpt.com.invalid/", "http://chatgpt.com/", callback+"#piece"]) {
    expect((await subscribe({delivery:{...params.delivery,url}})).error.code).toBe(-32602);
  }
  expect((await subscribe({delivery:{...params.delivery,secret:"invalid"}})).error.code).toBe(-32602);
  expect(verifyCount).toBe(0);
  wrongChallenge = true;
  expect((await subscribe()).error).toMatchObject({code:-32015,data:{reason:"challenge_failed"}});
  wrongChallenge = false;
  expect((await subscribe()).result.id).toBeTruthy();
  expect((await subscribe({delivery:{...params.delivery,url:callback+"-other"}})).error.code).toBe(-32602);
  const agent = await makeStaticToken();
  const disabled = await rpc(agent.token,"events/list",{},staticEnv(agent));
  expect((await disabled.json() as any).error.code).toBe(-32601);
});

it("handles an answer that predates subscription, retries once per lease with stable ids, and stops on 410", async () => {
  const { id, subscribe } = await fixture();
  await answerItem(env.DB, id, "Late subscribe");
  responseStatus = 503;
  expect((await subscribe()).result.id).toBeTruthy();
  expect(sent).toHaveLength(1);
  responseStatus = 410;
  await env.DB.prepare("UPDATE answer_events SET next_attempt=0 WHERE item_id=?").bind(id).run();
  await Promise.all([dispatchAnswers(env), dispatchAnswers(env)]);
  expect(sent).toHaveLength(2);
  expect(sent[0]!.payload.eventId).toBe(sent[1]!.payload.eventId);
  const restore = shiftTime(3_600_000);
  try { await dispatchAnswers(env); } finally {restore();}
  expect(sent).toHaveLength(2);
});

it("honors unsubscribe, expiry, withdrawal and grant revocation before sending", async () => {
  const { id, query, params, subscribe } = await fixture();
  await subscribe();
  const removal = {...params, delivery:{mode:"webhook",url:callback}};
  for (let i=0; i<2; i++) expect((await query("events/unsubscribe",removal)).result).toEqual({});
  await answerItem(env.DB, id, "Cancelled");
  await dispatchAnswers(env);
  const expiring = await fixture();
  await expiring.subscribe({ttlMs:300_000});
  await answerItem(env.DB, expiring.id, "Expired");
  const restore = shiftTime(400_000);
  try { await dispatchAnswers(env); } finally {restore();}
  await env.DB.prepare("DELETE FROM answer_events WHERE item_id=?").bind(expiring.id).run();
  const withdrawn = await fixture();
  await withdrawn.subscribe();
  await tool(withdrawn.token, "withdraw", {id:withdrawn.id});
  const revoked = await fixture();
  await revoked.subscribe();
  const grant = await env.DB.prepare("SELECT grant_id FROM answer_events WHERE item_id=?").bind(revoked.id).first<string>("grant_id");
  await env.OAUTH_KV.delete(`grant:${revoked.owner}:${grant}`);
  await answerItem(env.DB, revoked.id, "Revoked");
  await dispatchAnswers(env);
  expect(sent).toHaveLength(0);
});

it("grants a finite lifetime and overlaps verified keys briefly on refresh", async () => {
  const { id, params, subscribe } = await fixture();
  const sub = (await subscribe({ttlMs:null})).result;
  expect(Date.parse(sub.refreshBefore)).toBeGreaterThan(Date.now());
  const delivery = {...params.delivery, secret:"whsec_" + btoa(String.fromCharCode(...replacement))};
  expect((await subscribe({ delivery })).result.id).toBe(sub.id);
  expect(verifyCount).toBe(2);
  expect(signatures).toEqual([false,true]);
  await answerItem(env.DB, id, "Rotate");
  responseStatus = 503;
  await dispatchAnswers(env);
  expect(signatures).toEqual([true,true]);
  const restore = shiftTime(310_000);
  try {
    await dispatchAnswers(env);
    expect(sent).toHaveLength(2);
    expect(signatures).toEqual([false,true]);
  } finally { restore(); }
});

it("does not apply an old terminal response to a refreshed subscription", async () => {
  const { id, subscribe } = await fixture();
  await subscribe();
  await answerItem(env.DB, id, "After refresh");
  responseStatus = 400;
  duringDelivery = async () => {
    duringDelivery = undefined;
    await subscribe();
  };
  await dispatchAnswers(env);
  const restore = shiftTime(120_000);
  try {
    responseStatus = 202;
    await dispatchAnswers(env);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.payload.eventId).toBe(sent[0]!.payload.eventId);
  } finally { restore(); }
});

it("starts a fresh delivery after expiry but never replays an individually collected answer", async () => {
  const { id, token, subscribe } = await fixture();
  await subscribe({ttlMs:300_000});
  await answerItem(env.DB, id, "Try again");
  responseStatus = 410;
  await dispatchAnswers(env);
  expect(sent).toHaveLength(1);
  await env.DB.prepare("UPDATE answer_events SET expires_at=0, attempts=6 WHERE item_id=?").bind(id).run();
  responseStatus = 202;
  expect((await subscribe()).result.id).toBeTruthy();
  expect(sent).toHaveLength(2);
  expect((await tool(token, "check_answers", {id})).data.answered[0].id).toBe(id);
  await env.DB.prepare("UPDATE answer_events SET expires_at=0 WHERE item_id=?").bind(id).run();
  await subscribe();
  expect(sent).toHaveLength(2);
  expect((await tool(token, "check_answers", {})).data.answered).toEqual([]);
});
