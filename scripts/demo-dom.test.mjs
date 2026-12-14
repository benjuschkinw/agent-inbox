import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Window } from "happy-dom";
import { buildDemo } from "./build-demo.mjs";

/**
 * Drives the built demo in a DOM: the page is loaded, its three scripts run, and the interactions a
 * visitor has (switch a tab, answer, park, bring back, remove a job) are carried out for real.
 * This is what proves the demo works without a network; the browser run in a real engine is the
 * other half, but this one runs in `npm test`.
 */

const NOW = Date.UTC(2026, 5, 17, 9, 30);
let out;
let html;

before(async () => {
  out = mkdtempSync(path.join(os.tmpdir(), "agent-inbox-dom-"));
  await buildDemo({ outDir: out, now: NOW });
  html = readFileSync(path.join(out, "index.html"), "utf8");
});

after(() => rmSync(out, { recursive: true, force: true }));

/**
 * A fresh page, as a reload would give: the scripts run in the order the page lists them.
 * Every way to the network is replaced by a recorder. Throwing alone would not do: a DOM swallows
 * exceptions thrown inside an event handler, so the attempt is written down and `await quiet()` below
 * checks the list from outside the handler, where a failure cannot be caught.
 */
function openDemo({ search = "" } = {}) {
  const window = new Window({ url: `https://example.test/agent-inbox/${search}` });
  const calls = [];
  const errors = [];
  for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "open"]) {
    window[name] = (...args) => {
      calls.push(`${name}(${String(args[0]).slice(0, 80)})`);
      return undefined;
    };
  }
  window.navigator.sendBeacon = (...args) => {
    calls.push(`sendBeacon(${String(args[0]).slice(0, 80)})`);
    return false;
  };
  window.addEventListener("error", (event) => errors.push(String(event.message ?? event.type)));
  window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));
  window.document.write(html);
  for (const script of ["push.js", "bulk.js", "demo.js"]) window.eval(readFileSync(path.join(out, script), "utf8"));
  return { document: window.document, window, calls, errors };
}

/**
 * Nothing was requested, nothing was loaded from anywhere, and no handler blew up along the way.
 * Pending work runs first: a request handed to a timer or a promise would otherwise be attempted
 * after the assertions had already passed.
 */
async function quiet(page, what) {
  await page.window.happyDOM.waitUntilComplete();
  assert.deepEqual(page.calls, [], `${what}: the demo tried to reach the network`);
  assert.deepEqual(page.errors, [], `${what}: a script failed`);
  // Only the page's own three scripts, and no element that would fetch something on its own.
  assert.equal(page.document.querySelectorAll("script[src]").length, 3, `${what}: the page gained or lost a script`);
  assert.equal(page.document.querySelectorAll("img, iframe, object, embed, video, audio, link[rel=stylesheet]").length, 0, `${what}: the page gained a loading element`);
  // Nothing may post anything either: the forms cannot submit natively (method="dialog", no action).
  for (const form of page.document.querySelectorAll("form")) {
    assert.equal(form.getAttribute("method"), "dialog", `${what}: a form can submit itself`);
    assert.equal(form.getAttribute("action"), null, `${what}: a form names a route`);
  }
  await page.window.happyDOM.close(); // nothing of this page stays pending into the next test
}

const cards = (document, panel) => [...document.querySelectorAll(`#panel-${panel} article.item`)];
const tab = (document, key) => document.getElementById(`tab-${key}`).textContent;
const shown = (document) => document.querySelector("[role=tabpanel]:not([hidden])").dataset.tab;
const submit = (form) => form.dispatchEvent(new form.ownerDocument.defaultView.Event("submit", { bubbles: true, cancelable: true }));
const formIn = (document, panel) => document.querySelector(`#panel-${panel} form[data-demo="answers"]`);
const idOf = (card) => card.id.slice("item-".length);
const flash = (document) => document.getElementById("demo-flash")?.textContent ?? null;

describe("the demo in a DOM", () => {
  it("starts on the open questions and switches tabs without leaving the page", async () => {
    const page = openDemo();
    const { document } = page;
    assert.equal(shown(document), "offen");
    assert.equal(cards(document, "offen").length, 3);
    for (const button of document.querySelectorAll("button[type=submit]")) assert.equal(button.disabled, false, "the demo left a send button switched off");
    assert.equal(cards(document, "spaeter").length, 1);
    document.getElementById("tab-laeuft").click();
    assert.equal(shown(document), "laeuft");
    assert.equal(document.defaultView.location.search, "?tab=laeuft"); // the address follows, no navigation
    document.getElementById("tab-verlauf").click();
    assert.equal(shown(document), "verlauf");
    await quiet(page, "switching tabs");
  });

  it("opens the tab a link names", async () => {
    for (const [search, expected] of [["?tab=verlauf", "verlauf"], ["?tab=laeuft", "laeuft"], ["?tab=nonsense", "offen"]]) {
      const page = openDemo({ search });
      assert.equal(shown(page.document), expected, search);
      await quiet(page, `opening ${search}`);
    }
  });

  it("moves an answered question into the history, with the option and the typed text", async () => {
    const page = openDemo();
    const { document } = page;
    const before = document.querySelectorAll("#panel-verlauf article.hist").length;
    const card = cards(document, "offen")[0];
    const question = card.querySelector("h3").textContent;
    card.querySelector("input[type=radio][data-rec]").click();
    card.querySelector("textarea").value = "  Fine by me.  ";
    submit(formIn(document, "offen"));

    assert.equal(cards(document, "offen").length, 2);
    const history = [...document.querySelectorAll("#panel-verlauf article.hist")];
    assert.equal(history.length, before + 1);
    const first = history[0];
    assert.equal(first.querySelector("h3").textContent, question);
    assert.ok(first.querySelector(".badge-answered"), "the card is not marked as answered");
    assert.ok(first.querySelector(".life-wait"), "the card does not say the answer waits for pickup");
    assert.equal(first.querySelector("pre").textContent, "Run it tonight at 02:00\n\nFine by me.");
    assert.match(tab(document, "offen"), /\(2\)$/);
    assert.ok(tab(document, "verlauf").endsWith(`(${before + 1})`));
    assert.equal(document.querySelector(".kpi .num").textContent, "2");
    assert.equal(flash(document), "1 answer sent.");
    await quiet(page, "sending an answer");
  });

  it("parks a question and brings the same one back, as often as you like", async () => {
    const page = openDemo();
    const { document } = page;
    const id = idOf(cards(document, "offen")[0]);
    const historyCount = document.querySelectorAll("#panel-verlauf article.hist").length;
    assert.ok(document.querySelector("#panel-verlauf").textContent.includes("Retrieved by the original chat"));
    for (let round = 0; round < 2; round++) {
      const open = cards(document, "offen").find((c) => idOf(c) === id);
      assert.ok(open, `round ${round}: the question is not among the open ones`);
      open.querySelector(`input[name="later-${id}"]`).click();
      submit(formIn(document, "offen"));
      assert.ok(
        cards(document, "spaeter").some((c) => idOf(c) === id),
        `round ${round}: parking lost the question`,
      );
      assert.match(tab(document, "spaeter"), /\(2\)$/);

      const parked = cards(document, "spaeter").find((c) => idOf(c) === id);
      parked.querySelector(`input[name="back-${id}"]`).click();
      submit(formIn(document, "spaeter"));
      assert.ok(
        cards(document, "offen").some((c) => idOf(c) === id),
        `round ${round}: bringing it back lost the question`,
      );
      assert.match(tab(document, "offen"), /\(3\)$/);
      assert.match(tab(document, "spaeter"), /\(1\)$/);
    }
    assert.equal(document.querySelectorAll("#panel-verlauf article.hist").length, historyCount);
    await quiet(page, "parking and bringing back");
  });

  it("keeps a moved card usable: its options can be chosen and cleared again", async () => {
    const page = openDemo();
    const { document } = page;
    const id = idOf(cards(document, "offen")[0]);
    cards(document, "offen")[0].querySelector(`input[name="later-${id}"]`).click();
    submit(formIn(document, "offen"));

    const parked = cards(document, "spaeter").find((c) => idOf(c) === id);
    const radio = parked.querySelector("input[type=radio]");
    radio.click();
    assert.ok(radio.checked);
    const clear = parked.querySelector("button.clear-choice");
    assert.ok(clear && !clear.hidden, "the moved card hides its 'clear selection' button");
    clear.click();
    assert.ok(!radio.checked, "'clear selection' does nothing on a moved card");
    await quiet(page, "using a moved card");
  });

  it("answers a parked question too, and empties a list cleanly", async () => {
    const page = openDemo();
    const { document } = page;
    cards(document, "spaeter")[0].querySelector("textarea").value = "Later is fine.";
    submit(formIn(document, "spaeter"));
    assert.equal(cards(document, "spaeter").length, 0);
    assert.match(tab(document, "spaeter"), /\(0\)$/);
    const form = formIn(document, "spaeter");
    assert.ok(form.querySelector("p.empty"), "the emptied list says nothing is there");
    assert.ok(form.querySelector(".sendbar").hidden, "the emptied list keeps a send button");
    assert.equal(document.querySelector("#panel-verlauf article.hist pre").textContent, "Later is fine.");
    await quiet(page, "answering a parked question");
  });

  it("removes one running entry and counts the groups again, but not the resting ones", async () => {
    const page = openDemo();
    const { document } = page;
    const running = tab(document, "laeuft");
    const group = document.querySelector("#panel-laeuft details.quiet:not(.ruht)");
    const rows = group.querySelectorAll("details.jrow").length;
    submit(group.querySelector('form[data-demo="jobs"]'));
    assert.equal(group.querySelectorAll("details.jrow").length, rows - 1);
    assert.match(group.querySelector("summary").textContent, new RegExp(`\\(${rows - 1}\\)`));
    assert.equal(tab(document, "laeuft"), running.replace(/\((\d+)\)$/, (_, n) => `(${Number(n) - 1})`));
    assert.ok(flash(document).length > 0);

    // A resting entry is not counted as running, so removing one leaves the tab alone.
    const after = tab(document, "laeuft");
    const resting = document.querySelector("#panel-laeuft details.ruht");
    submit(resting.querySelector('form[data-demo="jobs"]'));
    assert.equal(tab(document, "laeuft"), after);
    assert.ok(!document.querySelector("#panel-laeuft details.ruht"), "the emptied group stays behind");
    await quiet(page, "removing a running entry");
  });

  it("forgets everything on reload", async () => {
    const first = openDemo();
    first.document.querySelector("#panel-offen textarea").value = "half written";
    submit(formIn(first.document, "offen"));
    assert.equal(cards(first.document, "offen").length, 2);

    const second = openDemo();
    assert.equal(cards(second.document, "offen").length, 3);
    assert.equal(second.document.querySelector("#panel-offen textarea").value, "");
    assert.equal(flash(second.document), null);
    await quiet(second, "after a reload");
  });

  it("has nothing to press when its own script never runs", async () => {
    // A visitor with JavaScript off, or a demo.js that failed to load. A DOM does not run the
    // browser's form submission algorithm, so what this pins is the markup that makes submission
    // impossible - method="dialog" with no ancestor dialog ends the algorithm before any request,
    // and for a browser too old to know that value there is no enabled button to press. That a
    // real browser sends nothing was checked in Chrome with script execution switched off.
    const window = new Window({ url: "https://example.test/agent-inbox/" });
    const calls = [];
    window.fetch = (...args) => calls.push(String(args[0]));
    window.document.write(html);
    const form = window.document.querySelector('form[data-demo="answers"]');
    form.querySelector("textarea").value = "something private";
    assert.equal(form.getAttribute("method"), "dialog");
    assert.equal(form.getAttribute("action"), null);

    let submits = 0;
    form.addEventListener("submit", () => submits++);
    const button = form.querySelector("button[type=submit]");
    assert.equal(button.disabled, true, "the send button is live on a page without the demo script");
    button.click();
    assert.equal(submits, 0, "a dead send button still started a submission");
    // ...and the check above is not vacuous: an enabled button does start one in this DOM.
    button.disabled = false;
    button.click();
    assert.equal(submits, 1);
    assert.deepEqual(calls, []);
    assert.ok(window.document.body.innerHTML.includes("needs JavaScript"), "the page does not say it needs JavaScript");
    await window.happyDOM.close();
  });

  it("does nothing at all on a page that is not a demo", async () => {
    const window = new Window({ url: "https://example.test/inbox" });
    window.document.write(html.replace(' data-pf-demo="1"', ""));
    window.eval(readFileSync(path.join(out, "demo.js"), "utf8"));
    const form = window.document.querySelector('form[data-demo="answers"]');
    const event = new window.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, "demo.js intercepted a form on a page that is no demo");
    assert.equal(window.document.querySelectorAll("#panel-offen article.item").length, 3);
    await window.happyDOM.close();
  });
});
