// node --test: pure parts of the setup script (no Cloudflare calls).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { EMAIL, WORKER_NAME, findD1Id, findKvId, parseArgs, parseD1Id, parseKvId, parseWorkersDevOrigin, renderConfig } from "./setup.mjs";

const template = readFileSync(new URL("../wrangler.example.jsonc", import.meta.url), "utf8");
const d1Id = "11111111-2222-4333-8444-555555555555";
const kvId = "abcdef0123456789abcdef0123456789";

const parseJsonc = (text) => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));

test("renderConfig fills name and ids, leaves account unpinned by default", () => {
  const config = parseJsonc(renderConfig(template, { name: "my-inbox", d1Id, kvId, accountId: null }));
  assert.equal(config.name, "my-inbox");
  assert.deepEqual(config.d1_databases, [{ binding: "DB", database_name: "my-inbox", database_id: d1Id, migrations_dir: "migrations" }]);
  assert.deepEqual(config.kv_namespaces, [{ binding: "OAUTH_KV", id: kvId }]);
  assert.equal(config.account_id, undefined);
});

test("renderConfig pins the account when given", () => {
  const accountId = "0123456789abcdef0123456789abcdef";
  assert.equal(parseJsonc(renderConfig(template, { name: "x", d1Id, kvId, accountId })).account_id, accountId);
});

test("renderConfig refuses a template it does not recognise", () => {
  assert.throws(() => renderConfig(template.replace('"name": "agent-inbox"', '"name": "other"'), { name: "x", d1Id, kvId }));
});

test("parsers read wrangler output", () => {
  assert.equal(parseD1Id(`[[d1_databases]]\nbinding = "DB"\ndatabase_id = "${d1Id}"`), d1Id);
  assert.equal(parseKvId(`{ "binding": "x", "id": "${kvId}" }`), kvId);
  assert.equal(parseKvId("no id here"), null);
  assert.equal(parseWorkersDevOrigin("Deployed x\n  https://my-inbox.someone.workers.dev\nCurrent Version ID: 1"), "https://my-inbox.someone.workers.dev");
  assert.equal(parseWorkersDevOrigin("https://evil.workers.dev.example.com"), null);
});

test("input checks", () => {
  assert.ok(WORKER_NAME.test("agent-inbox"));
  assert.ok(!WORKER_NAME.test("-x") && !WORKER_NAME.test("Agent") && !WORKER_NAME.test("a_b"));
  assert.ok(EMAIL.test("you@example.com"));
  assert.ok(!EMAIL.test("a@b.c, d@e.f") && !EMAIL.test("you@example"));
  assert.deepEqual(parseArgs(["--name", "n", "--email", "e@x.de"]), { name: "n", email: "e@x.de" });
  assert.throws(() => parseArgs(["--token", "x"]));
  assert.throws(() => parseArgs(["--name"]));
});

test("existing resources are found by exact name", () => {
  const d1 = JSON.stringify([{ uuid: d1Id, name: "my-inbox" }, { uuid: "x", name: "my-inbox-old" }]);
  assert.equal(findD1Id(d1, "my-inbox"), d1Id);
  assert.equal(findD1Id(d1, "my"), null);
  const kv = JSON.stringify([{ id: kvId, title: "my-inbox-oauth" }]);
  assert.equal(findKvId(kv, "my-inbox-oauth"), kvId);
  assert.equal(findKvId("[]", "my-inbox-oauth"), null);
});
