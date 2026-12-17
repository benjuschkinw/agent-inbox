import { beforeAll, expect, it } from "vitest";
import { shiftTime, inboxPage, installFetchMock, makeStaticToken, postAnswer, rpc, staticEnv, tool } from "./helpers";

beforeAll(() => { installFetchMock(); });

it("a chat answer retires only its open mobile copy and cannot erase a competing reply", async () => {
  const agent = await makeStaticToken();
  const a = "a".repeat(64), b = "b".repeat(64);
  const send = async (method: string, params: object) =>
    (await (await rpc(agent.token, method, params, staticEnv(agent))).json() as any).result;
  const call = (route: string, name: string, args: object) =>
    send("tools/call", { name, arguments: args, _meta: { "agent-inbox/route": route } });
  const question = { question: "Which design?", context: "First draft" };
  const first = JSON.parse((await call(a, "ask", question)).content[0].text).id;
  const other = JSON.parse((await call(b, "ask", question)).content[0].text).id;
  expect((await call(b, "withdraw", { id: first })).isError).toBe(true);
  expect(JSON.parse((await call(a, "withdraw", { id: first })).content[0].text).status).toBe("withdrawn");
  expect(await send("inbox/pending", {})).toEqual([expect.objectContaining({ id: other, state: "open" })]);
  await postAnswer(other, { text: "Green" });
  expect((await call(b, "withdraw", { id: other })).isError).toBe(true);
  expect(JSON.parse((await call(b, "check_answers", {})).content[0].text).answered[0].answer).toBe("Green");
});

it("isolates identical asks and receipts by originating session, including competing wakeups", async () => {
  const agent = await makeStaticToken();
  const other = await makeStaticToken();
  const a = "a".repeat(64), b = "b".repeat(64);
  async function send(method: string, params: object, who = agent) {
    return await (await rpc(who.token, method, params, staticEnv(who))).json() as any;
  }
  async function routed(route: string, name: string, args: object = {}) {
    const { result } = await send("tools/call", { name, arguments: args, _meta: { "agent-inbox/route": route } });
    return result.isError ? null : JSON.parse(result.content[0].text);
  }
  const ask = { question: "Which design?", context: "First draft" };
  const id = (await routed(a, "ask", ask)).id;
  expect((await routed(a, "ask", ask)).id).toBe(id);
  expect((await routed(b, "ask", ask)).id).not.toBe(id);
  expect((await postAnswer(id, { text: "Blue" })).status).toBe(303);
  expect((await routed(b, "check_answers")).answered).toEqual([]);
  expect((await tool(agent.token, "check_answers", {}, staticEnv(agent))).data.answered).toEqual([]);
  expect(await routed(b, "mark_done", { id, result: "No" })).toBeNull();
  const queue = await send("inbox/pending", {});
  expect(queue.result).toContainEqual({ id, route: a, state: "waiting", stale: 0 });
  expect(JSON.stringify(queue)).not.toContain("Blue");
  expect((await send("inbox/pending", {}, other)).result).toEqual([]);
  const claim = { ids: [id], route: a, state: "waking" };
  expect((await send("inbox/delivery", claim, other)).result.changed).toEqual([]);
  expect((await send("inbox/delivery", { ...claim, route: b })).result.changed).toEqual([]);
  const claims = await Promise.all([send("inbox/delivery", claim), send("inbox/delivery", claim)]);
  expect(claims.flatMap(c => c.result.changed)).toHaveLength(1);
  expect((await inboxPage(undefined, "verlauf")).html).toContain("Chat wird benachrichtigt");
  const restore = shiftTime(6 * 60_000);
  try {
    expect((await send("inbox/pending", {})).result).toContainEqual({ id, route: a, state: "waking", stale: 1 });
  } finally { restore(); }
  expect((await send("inbox/delivery", { ...claim, state: "failed" })).result.changed).toEqual([id]);
  expect((await inboxPage(undefined, "verlauf")).html).toContain("Chat konnte nicht");
  expect((await routed(a, "check_answers")).answered[0].answer).toBe("Blue");
  expect((await inboxPage(undefined, "verlauf")).html).toContain("Chat konnte nicht");
  expect((await send("inbox/delivery", { ...claim, state: "received", route: b })).result.changed).toEqual([]);
  expect((await send("inbox/delivery", { ...claim, state: "received" })).result.changed).toEqual([id]);
  expect((await inboxPage(undefined, "verlauf")).html).toContain("Vom ursprünglichen Chat abgerufen");
  expect((await send("inbox/delivery", claim)).result.changed).toEqual([]);
  expect((await routed(a, "mark_done", { id, result: "Selected blue" })).status).toBe("done");
  expect((await send("inbox/pending", {})).result.every((q: any) => q.id !== id)).toBe(true);
  expect((await send("tools/call", { name: "ask", arguments: ask, _meta: { "agent-inbox/route": "" } })).error.code).toBe(-32602);
});

it("wakes once for a missed deadline without manufacturing an answer", async () => {
  const agent = await makeStaticToken();
  const route = "d".repeat(64);
  const send = async (method: string, params: object) =>
    (await (await rpc(agent.token, method, params, staticEnv(agent))).json() as any).result;
  const result = await send("tools/call", { name: "ask", _meta: { "agent-inbox/route": route },
    arguments: { question: "Which design?", context: "Draft", deadline: new Date(Date.now()+60_000).toISOString(),
      if_no_answer: "Keep both." } });
  const { id } = JSON.parse(result.content[0].text);
  const claim = { ids: [id], route, state: "waking" };
  expect((await send("inbox/delivery", claim)).changed).toEqual([]);
  const restore = shiftTime(120_000);
  try {
    expect(await send("inbox/pending", {})).toEqual([{ id, route, state: "expired", stale: 0 }]);
    const history = async () => (await inboxPage(undefined, "verlauf")).html;
    expect(await history()).toContain("Wartet auf den ursprünglichen Chat");
    expect((await send("inbox/delivery", claim)).changed).toEqual([id]);
    expect(await history()).toContain("Chat wird benachrichtigt");
    expect((await send("inbox/delivery", claim)).changed).toEqual([]);
    const check = await send("tools/call", { name: "check_answers", _meta: { "agent-inbox/route": route }, arguments: {} });
    expect(JSON.parse(check.content[0].text)).toMatchObject({ answered: [], expired: [{ id }] });
    await send("inbox/delivery", { ...claim, state: "received" });
    expect(await history()).toContain("Vom ursprünglichen Chat abgerufen");
  } finally { restore(); }
});

it("never marks an unrouted answer read when another session checks", async () => {
  const agent = await makeStaticToken();
  const env = staticEnv(agent);
  const legacy = await tool(agent.token, "ask", { question: "Legacy?", context: "Old client" }, env);
  await postAnswer(legacy.data.id, { text: "Yes" });
  await rpc(agent.token, "tools/call", { name: "check_answers", arguments: {}, _meta: { "agent-inbox/route": "a".repeat(64) } }, env);
  expect((await inboxPage(undefined, "verlauf")).html).toContain('class="life life-wait"');
});
