// One-time setup of your own deployment on Cloudflare. Safe to run again: existing resources and secrets are reused
// and kept, the rest is repeated idempotently. Needs `npx wrangler login` first.
//
//   npm run setup -- [--name agent-inbox] [--email you@example.com]
//
// It creates the D1 database and the KV namespace, writes wrangler.jsonc (gitignored), applies the migrations, deploys,
// and sets PUBLIC_ORIGIN, ACCESS_ALLOWED_EMAILS and a fresh VAPID key pair as Worker secrets (only those still
// missing). Secret values go to wrangler on stdin; nothing secret is printed or written to disk. The Cloudflare Access part stays manual (README).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { generateVapidKeys } from "./vapid.mjs";

const TEMPLATE = "wrangler.example.jsonc";
const CONFIG = "wrangler.jsonc";

// Worker names: lowercase letters, digits, dashes; no leading/trailing dash. The hostname is <name>.<subdomain>.workers.dev.
export const WORKER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,52}[a-z0-9])?$/;
export const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const ACCOUNT_ID = /^[0-9a-f]{32}$/;

export const parseD1Id = (out) => out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? null;
export const parseKvId = (out) => out.match(/\b[0-9a-f]{32}\b/i)?.[0] ?? null;
export const parseWorkersDevOrigin = (out) => out.match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev(?![\w.-])/i)?.[0] ?? null;

/** Fills the template. Every placeholder must be replaced exactly once, otherwise the template changed and we stop. */
export function renderConfig(template, { name, d1Id, kvId, accountId }) {
  const replaceOnce = (text, from, to) => {
    const parts = text.split(from);
    if (parts.length !== 2) throw new Error(`${TEMPLATE}: expected exactly one ${JSON.stringify(from)}`);
    return parts.join(to);
  };
  let out = template;
  out = replaceOnce(out, '"name": "agent-inbox"', `"name": ${JSON.stringify(name)}`);
  out = replaceOnce(out, '"database_name": "agent-inbox"', `"database_name": ${JSON.stringify(name)}`);
  out = replaceOnce(out, '"database_id": "00000000-0000-0000-0000-000000000000"', `"database_id": ${JSON.stringify(d1Id)}`);
  out = replaceOnce(out, '"id": "00000000000000000000000000000000"', `"id": ${JSON.stringify(kvId)}`);
  if (accountId) out = replaceOnce(out, '// "account_id": "<your Cloudflare account id>",', `"account_id": ${JSON.stringify(accountId)},`);
  return out;
}

export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key !== "--name" && key !== "--email") throw new Error(`unknown argument: ${key}`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`${key} needs a value`);
    args[key.slice(2)] = value;
  }
  return args;
}

/** Ids of an existing D1 database / KV namespace with that exact name, so a rerun after a partial failure reuses them. */
export const findD1Id = (listJson, name) => JSON.parse(listJson).find((db) => db.name === name)?.uuid ?? null;
export const findKvId = (listJson, title) => JSON.parse(listJson).find((ns) => ns.title === title)?.id ?? null;

/** Push needs all three values; a partial set never worked, so it is safe to replace it. */
export const VAPID_SECRETS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];

// Child environment: wrangler's log sanitising on and debug logging off, whatever the caller's shell says,
// because `secret put` would otherwise log the secret value (to the terminal and wrangler's log file).
const CHILD_ENV = { ...process.env, WRANGLER_LOG_SANITIZE: "true", WRANGLER_LOG: "log" };

/**
 * Runs `npx wrangler ...` non-interactively: stdin is a pipe (secret values, or empty), so wrangler never waits for a
 * prompt and takes its default answers. stdout is captured (and echoed unless quiet), stderr goes to the terminal.
 */
function wrangler(args, { input = "", quiet = false } = {}) {
  const result = spawnSync("npx", ["wrangler", ...args], { encoding: "utf8", input, env: CHILD_ENV, stdio: ["pipe", "pipe", "inherit"] });
  if (!quiet && result.stdout) process.stdout.write(result.stdout);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed (exit ${result.status})`);
  return result.stdout ?? "";
}

function step(text) {
  console.log(`\n== ${text}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question, fallback) => (await rl.question(fallback ? `${question} [${fallback}]: ` : `${question}: `)).trim() || fallback;

  step("Cloudflare login");
  // --json exits non-zero when not logged in.
  wrangler(["whoami", "--json"], { quiet: true });

  if (existsSync(CONFIG)) {
    if (readFileSync(CONFIG, "utf8").includes("00000000-0000-0000-0000-000000000000")) {
      throw new Error(`${CONFIG} still has the template's placeholder ids. Delete it and run setup again.`);
    }
    step(`${CONFIG} exists: skipping D1/KV creation`);
  } else {
    const name = args.name ?? (await ask("Worker name (part of the URL)", "agent-inbox"));
    if (!WORKER_NAME.test(name)) throw new Error("Worker name: lowercase letters, digits and dashes only (max 54)");
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || null;
    if (accountId && !ACCOUNT_ID.test(accountId)) throw new Error("CLOUDFLARE_ACCOUNT_ID must be 32 hex characters");

    step(`D1 database "${name}"`);
    let d1Id = findD1Id(wrangler(["d1", "list", "--json"], { quiet: true }), name);
    if (d1Id) console.log(`exists, reusing ${d1Id}`);
    else d1Id = parseD1Id(wrangler(["d1", "create", name]));
    if (!d1Id) throw new Error("could not read the database_id from wrangler's output");

    const kvTitle = `${name}-oauth`;
    step(`KV namespace "${kvTitle}"`);
    let kvId = findKvId(wrangler(["kv", "namespace", "list"], { quiet: true }), kvTitle);
    if (kvId) console.log(`exists, reusing ${kvId}`);
    else kvId = parseKvId(wrangler(["kv", "namespace", "create", kvTitle]));
    if (!kvId) throw new Error("could not read the namespace id from wrangler's output");

    writeFileSync(CONFIG, renderConfig(readFileSync(TEMPLATE, "utf8"), { name, d1Id, kvId, accountId }));
    console.log(`Wrote ${CONFIG}${accountId ? "" : " (tip: set CLOUDFLARE_ACCOUNT_ID before setup to pin your account)"}`);
  }

  step("Apply database migrations");
  wrangler(["d1", "migrations", "apply", "DB", "--remote"]);

  step("Deploy (the inbox stays closed until Cloudflare Access is configured)");
  const deployedOrigin = parseWorkersDevOrigin(wrangler(["deploy"]));

  step("Set Worker secrets");
  const existing = new Set(JSON.parse(wrangler(["secret", "list", "--format", "json"], { quiet: true })).map((s) => s.name));
  const put = (name, value) => wrangler(["secret", "put", name], { input: value });
  const vapidComplete = VAPID_SECRETS.every((name) => existing.has(name));
  const needEmail = !existing.has("ACCESS_ALLOWED_EMAILS") || !vapidComplete;

  // Values set earlier are kept: you may have changed them on purpose (custom domain, more addresses).
  let origin = deployedOrigin;
  if (existing.has("PUBLIC_ORIGIN")) {
    console.log("PUBLIC_ORIGIN exists already: kept.");
    origin = "<your PUBLIC_ORIGIN>"; // the secret cannot be read back, and it may be a custom domain
  } else {
    if (!deployedOrigin) origin = await ask("Public URL of the Worker (https://..., no path)");
    if (!/^https:\/\/[^/\s]+$/.test(origin)) throw new Error("the public URL must look like https://host (no path)");
  }
  const email = needEmail ? (args.email ?? (await ask("Your e-mail address (the only one allowed into the inbox)"))) : null;
  if (needEmail && !EMAIL.test(email)) throw new Error("that does not look like an e-mail address");
  rl.close();

  if (!existing.has("PUBLIC_ORIGIN")) put("PUBLIC_ORIGIN", origin);
  if (existing.has("ACCESS_ALLOWED_EMAILS")) console.log("ACCESS_ALLOWED_EMAILS exists already: kept.");
  else put("ACCESS_ALLOWED_EMAILS", email);
  if (vapidComplete) {
    // A new pair would silently break every device that already subscribed to push.
    console.log("VAPID keys exist already: kept.");
  } else {
    // One request for all three, so a failure can never leave a mismatched pair behind.
    const { publicKey, privateKey } = await generateVapidKeys();
    const vapid = { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: `mailto:${email}` };
    wrangler(["secret", "bulk"], { input: JSON.stringify(vapid) });
  }

  step("Done. Two manual steps are left (README, \"Cloudflare Access\"):");
  console.log(`1. Zero Trust: self-hosted Access application for ${origin}/inbox, ${origin}/inbox/* and ${origin}/authorize,`);
  console.log(`   policy Allow for your e-mail address only. Do not protect /mcp, /oauth/*, /.well-known/* or /app/*.`);
  console.log("2. npx wrangler secret put ACCESS_TEAM_DOMAIN   (<team>.cloudflareaccess.com)");
  console.log("   npx wrangler secret put ACCESS_AUD           (the application's AUD tag)");
  console.log(`Then open ${origin}/inbox and add ${origin}/mcp as a connector in your agent.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`\nSetup stopped: ${error.message}`);
    process.exit(1);
  });
}
