import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildDemo } from "./build-demo.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
/** A fixed instant: the fixtures are relative to it, so the expected labels below are stable. */
const NOW = Date.UTC(2026, 5, 17, 9, 30);

let out;
let written;
const read = (file) => readFileSync(path.join(out, file), "utf8");

before(async () => {
  out = mkdtempSync(path.join(os.tmpdir(), "agent-inbox-demo-"));
  written = await buildDemo({ outDir: out, now: NOW });
});

after(() => {
  rmSync(out, { recursive: true, force: true });
});

describe("the demo build", () => {
  it("writes both languages, English at / and German at /de/", () => {
    for (const file of ["index.html", "push.js", "bulk.js", "demo.js", "de/index.html", "de/push.js", "de/bulk.js", "de/demo.js"]) {
      assert.ok(written.includes(file), `missing ${file}`);
      assert.ok(statSync(path.join(out, file)).size > 0, `empty ${file}`);
    }
    assert.match(read("index.html"), /<html lang="en" data-pf-demo="1">/);
    assert.match(read("de/index.html"), /<html lang="de" data-pf-demo="1">/);
    assert.ok(read("index.html").includes("nothing is sent"));
    assert.ok(read("de/index.html").includes("hier wird nichts gesendet"));
    // Each language directory is self-contained, so no page depends on where the site is mounted.
    for (const dir of ["", "de"]) {
      for (const icon of ["favicon.svg", "favicon-32.png", "apple-touch-icon.png"]) {
        assert.ok(statSync(path.join(out, dir, "app", icon)).size > 0, `missing icon ${dir}/${icon}`);
      }
    }
  });

  it("uses no URL that breaks under a project sub-path and nothing from a third party", () => {
    for (const page of ["index.html", "de/index.html"]) {
      const html = read(page);
      for (const [match, attribute, start] of html.matchAll(/(href|src|action)="(\/|https?:\/\/)/g)) {
        assert.ok(attribute === "href" && start === "https://", `${page} has ${match}`);
      }
      assert.ok(!html.includes("/inbox"), `${page} still links the Worker's routes`);
      assert.ok(!html.includes("/app/"), `${page} still links absolute icon paths`);
      assert.ok(!/<link rel="manifest"/.test(html), `${page} links a manifest that describes an app at /inbox`);
      // Every script is a local file; nothing is inline, so the page needs no CSP exception.
      for (const [tag] of html.matchAll(/<script[^>]*>/g)) assert.match(tag, /^<script src="[a-z.]+\.js" defer>$/);
      assert.ok(!/<script[^>]*>[^<]/.test(html), `${page} has an inline script`);
      assert.ok(!html.includes("fonts.googleapis"), `${page} loads a remote font`);
      // No form the browser could submit by itself: nothing may leave the page, with or without JS.
      assert.ok(!html.includes('method="post"'), `${page} has a form that posts`);
      // Switched off in the markup; demo.js hands them back once it has taken the forms over.
      for (const [button] of html.matchAll(/<button type="submit"[^>]*>/g)) assert.match(button, /\sdisabled/);
      for (const [form] of html.matchAll(/<form[^>]*>/g)) {
        assert.match(form, /method="dialog"/);
        assert.ok(!form.includes("action="), `${page} has a form with an action: ${form}`);
      }
    }
  });

  it("ships client scripts that cannot reach the network or keep state", () => {
    // Substrings only, so this is a floor, not a proof; scripts/demo-dom.test.mjs runs the scripts
    // with every network entry point replaced by a throw, which covers what a name check cannot.
    const forbidden = [
      "fetch(", "XMLHttpRequest", "serviceWorker", "WebSocket", "EventSource", "sendBeacon", "navigator.send",
      "sessionStorage", "localStorage", "indexedDB", "import(", "eval(", "Function(", "createElement(\"img",
      "createElement(\"script", "createElement(\"link", "new Image", "location.assign", "location.replace", "location.href =",
    ];
    for (const script of ["push.js", "demo.js", "bulk.js", "de/push.js", "de/demo.js", "de/bulk.js"]) {
      const text = read(script);
      for (const needle of forbidden) assert.ok(!text.includes(needle), `${script} contains ${needle}`);
    }
    // push.js is the real one, minus its live part: tab switching is still there.
    assert.ok(read("push.js").includes('[role="tabpanel"]'));
    assert.ok(read("de/push.js").includes('[role="tabpanel"]'));
    // demo.js refuses to run outside a demo page.
    assert.ok(read("demo.js").includes('document.documentElement.dataset.pfDemo !== "1"'));
  });

  it("carries no secret and no real address", () => {
    for (const file of written.filter((f) => f.endsWith(".html") || f.endsWith(".js"))) {
      const text = read(file);
      assert.ok(!/[A-Za-z0-9+/]{60,}={0,2}/.test(text.replace(/<style[\s\S]*?<\/style>/g, "")), `${file} holds a long token-like string`);
      assert.ok(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/.test(text), `${file} holds an e-mail address`);
      assert.ok(!/BEGIN [A-Z ]*PRIVATE KEY/.test(text));
      assert.ok(!text.includes("cloudflareaccess.com"), `${file} names an Access team`);
    }
  });

  it("renders the demo's own chrome instead of the account footer", () => {
    const html = read("index.html");
    assert.ok(html.includes('href="https://github.com/benjuschkinw/agent-inbox#quickstart"'));
    assert.ok(html.includes("Deploy your own"));
    assert.ok(!html.includes("Signed in as"));
    assert.ok(!html.includes("push-controls"), "the push button needs a server to subscribe to");
    assert.ok(!html.includes("voice.js") && !html.includes('class="voice"'), "the voice button needs Workers AI");
    assert.ok(!html.includes("sw.js"));
  });

  it("shows the range of the product: three agents, urgent, deadline, options, jobs, history", () => {
    const html = read("index.html");
    for (const agent of ["claude-code", "codex", "chatgpt"]) assert.ok(html.includes(agent), `no ${agent}`);
    assert.ok(html.includes("urgent-flag"), "no urgent question");
    assert.ok(html.includes("due-soon"), "no deadline inside the next day");
    assert.ok(html.includes('class="noans"'), "no 'without an answer' line");
    assert.ok(html.includes('class="suggest"'), "no recommendation with its reason");
    assert.ok(html.includes("Needs you"), "no job that needs the human");
    assert.ok(html.includes("Runs without you"), "no job that runs without the human");
    assert.ok(html.includes("Resting"), "no resting job");
    assert.ok(html.includes("badge-expired"), "no expired question in the history");
    assert.ok(html.includes("life-done") && html.includes("life-wait") && html.includes("life-picked"), "history misses a lifecycle line");
    // The job link stays a harmless web link; the demo is a browser page, not a machine with Codex on it.
    assert.ok(!html.includes("codex://") && !html.includes("claude://"));
  });

  it("prepares the answered and parked cards with the real renderer, for demo.js to move", () => {
    const html = read("index.html");
    const open = [...html.matchAll(/<article class="item[^"]*" id="item-([0-9a-f-]{36})"/g)].map((hit) => hit[1]);
    assert.ok(open.length >= 3, `only ${open.length} question cards`);
    // All three for every question, wherever it starts: it can be parked and brought back repeatedly.
    for (const id of [...open, ...[...html.matchAll(/<article class="item[^"]*" id="item-([0-9a-f-]{36})"/g)].map((hit) => hit[1])]) {
      for (const kind of ["answered", "later", "open"]) {
        assert.ok(html.includes(`<template id="demo-${kind}-${id}">`), `no ${kind} card for ${id}`);
      }
    }
    const answered = /<template id="demo-answered-[0-9a-f-]+">([\s\S]*?)<\/template>/.exec(html)[1];
    assert.ok(answered.includes("badge-answered"), "the answered card is not marked as answered");
    assert.ok(answered.includes("life-wait"), "the answered card does not say it waits for pickup");
    assert.ok(answered.includes("<pre>"), "the answered card has nowhere to put the answer");
  });

  it("dates everything relative to the build, so the demo never reads as stale", async () => {
    const later = mkdtempSync(path.join(os.tmpdir(), "agent-inbox-demo-"));
    const again = mkdtempSync(path.join(os.tmpdir(), "agent-inbox-demo-"));
    try {
      await buildDemo({ outDir: later, now: NOW + 365 * 24 * 3600 * 1000 });
      const html = readFileSync(path.join(later, "index.html"), "utf8");
      assert.ok(html.includes("2027"), "a year later the page still shows the old year");
      assert.ok(!html.includes("2026"), "the page keeps a timestamp from the first build");
      // Same instant, same bytes: no random ids and no nonce churn, so a rebuild is a clean diff.
      await buildDemo({ outDir: again, now: NOW });
      assert.equal(readFileSync(path.join(again, "index.html"), "utf8"), read("index.html"));
    } finally {
      rmSync(later, { recursive: true, force: true });
      rmSync(again, { recursive: true, force: true });
    }
  });
});

describe("the Worker cannot reach the demo", () => {
  /** Follows the relative imports of src/index.ts, the Worker's only entry point. */
  function imported(entry, seen = new Set()) {
    const file = entry.endsWith(".ts") ? entry : `${entry}.ts`;
    if (seen.has(file)) return seen;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    // Static and dynamic imports alike: `import x from "./y"`, `import("./y")`, `export * from "./y"`.
    for (const [, specifier] of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
      imported(path.resolve(path.dirname(file), specifier), seen);
    }
    return seen;
  }

  it("never imports the demo modules from src/index.ts", () => {
    const graph = [...imported(path.join(ROOT, "src", "index.ts"))].map((file) => path.basename(file));
    assert.ok(graph.includes("ui.ts"), "the import walk found nothing, so it proves nothing");
    for (const demoOnly of ["demo.ts", "demo-fixtures.ts"]) {
      assert.ok(!graph.includes(demoOnly), `src/index.ts reaches ${demoOnly}`);
    }
  });

  it("keeps the demo's output directory out of the repository", () => {
    assert.ok(readFileSync(path.join(ROOT, ".gitignore"), "utf8").includes("demo-dist/"));
  });
});
