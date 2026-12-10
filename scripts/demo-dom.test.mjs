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

/** A fresh page, as a reload would give: the scripts run in the order the page lists them. */
function openDemo({ search = "" } = {}) {
  const window = new Window({ url: `https://example.test/agent-inbox/${search}` });
  // Anything that could reach the network fails the test instead of being quietly tolerated.
  for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]) {
    window[name] = () => {
      throw new Error(`the demo called ${name}()`);
    };
  }
  window.document.write(html);
  for (const script of ["push.js", "bulk.js", "demo.js"]) window.eval(readFileSync(path.join(out, script), "utf8"));
  return window.document;
}

const cards = (document, panel) => [...document.querySelectorAll(`#panel-${panel} article.item`)];
const tab = (document, key) => document.getElementById(`tab-${key}`).textContent;
const shown = (document) => document.querySelector("[role=tabpanel]:not([hidden])").dataset.tab;
const submit = (form) => form.dispatchEvent(new form.ownerDocument.defaultView.Event("submit", { bubbles: true, cancelable: true }));
const formIn = (document, panel) => document.querySelector(`#panel-${panel} form[data-demo="answers"]`);
const idOf = (card) => card.id.slice("item-".length);
const flash = (document) => document.getElementById("demo-flash")?.textContent ?? null;

describe("the demo in a DOM", () => {
  it("starts on the open questions and switches tabs without leaving the page", () => {
    const document = openDemo();
    assert.equal(shown(document), "offen");
    assert.equal(cards(document, "offen").length, 3);
    assert.equal(cards(document, "spaeter").length, 1);
    document.getElementById("tab-laeuft").click();
    assert.equal(shown(document), "laeuft");
    assert.equal(document.defaultView.location.search, "?tab=laeuft"); // the address follows, no navigation
    document.getElementById("tab-verlauf").click();
    assert.equal(shown(document), "verlauf");
  });

  it("opens the tab a link names", () => {
    assert.equal(shown(openDemo({ search: "?tab=verlauf" })), "verlauf");
    assert.equal(shown(openDemo({ search: "?tab=laeuft" })), "laeuft");
    assert.equal(shown(openDemo({ search: "?tab=nonsense" })), "offen");
  });

  it("moves an answered question into the history, with the option and the typed text", () => {
    const document = openDemo();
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
    assert.match(tab(document, "verlauf"), /\(6\)$/);
    assert.equal(document.querySelector(".kpi .num").textContent, "2");
    assert.equal(flash(document), "1 answer sent.");
  });

  it("parks a question and brings the same one back, as often as you like", () => {
    const document = openDemo();
    const card = cards(document, "offen")[0];
    const id = idOf(card);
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
    assert.equal(document.querySelectorAll("#panel-verlauf article.hist").length, 5);
  });

  it("keeps a moved card usable: its options can be chosen and cleared again", () => {
    const document = openDemo();
    const card = cards(document, "offen")[0];
    const id = idOf(card);
    card.querySelector(`input[name="later-${id}"]`).click();
    submit(formIn(document, "offen"));

    const parked = cards(document, "spaeter").find((c) => idOf(c) === id);
    const radio = parked.querySelector("input[type=radio]");
    radio.click();
    assert.ok(radio.checked);
    const clear = parked.querySelector("button.clear-choice");
    assert.ok(clear && !clear.hidden, "the moved card hides its 'clear selection' button");
    clear.click();
    assert.ok(!radio.checked, "'clear selection' does nothing on a moved card");
  });

  it("answers a parked question too, and empties a list cleanly", () => {
    const document = openDemo();
    const parked = cards(document, "spaeter")[0];
    parked.querySelector("textarea").value = "Later is fine.";
    submit(formIn(document, "spaeter"));
    assert.equal(cards(document, "spaeter").length, 0);
    assert.match(tab(document, "spaeter"), /\(0\)$/);
    const form = formIn(document, "spaeter");
    assert.ok(form.querySelector("p.empty"), "the emptied list says nothing is there");
    assert.ok(form.querySelector(".sendbar").hidden, "the emptied list keeps a send button");
    assert.equal(document.querySelector("#panel-verlauf article.hist pre").textContent, "Later is fine.");
  });

  it("removes one running entry and counts the groups again, but not the resting ones", () => {
    const document = openDemo();
    const running = tab(document, "laeuft");
    const quiet = document.querySelector("#panel-laeuft details.quiet:not(.ruht)");
    const rows = quiet.querySelectorAll("details.jrow").length;
    submit(quiet.querySelector('form[data-demo="jobs"]'));
    assert.equal(quiet.querySelectorAll("details.jrow").length, rows - 1);
    assert.match(quiet.querySelector("summary").textContent, new RegExp(`\\(${rows - 1}\\)`));
    assert.equal(tab(document, "laeuft"), running.replace(/\((\d+)\)$/, (_, n) => `(${Number(n) - 1})`));
    assert.ok(flash(document).length > 0);

    // A resting entry is not counted as running, so removing one leaves the tab alone.
    const after = tab(document, "laeuft");
    const resting = document.querySelector("#panel-laeuft details.ruht");
    submit(resting.querySelector('form[data-demo="jobs"]'));
    assert.equal(tab(document, "laeuft"), after);
    assert.ok(!document.querySelector("#panel-laeuft details.ruht"), "the emptied group stays behind");
  });

  it("forgets everything on reload", () => {
    const first = openDemo();
    first.querySelector("#panel-offen textarea").value = "half written";
    submit(formIn(first, "offen"));
    assert.equal(cards(first, "offen").length, 2);

    const second = openDemo();
    assert.equal(cards(second, "offen").length, 3);
    assert.equal(second.querySelector("#panel-offen textarea").value, "");
    assert.equal(flash(second), null);
  });

  it("does nothing at all on a page that is not a demo", () => {
    const window = new Window({ url: "https://example.test/inbox" });
    window.document.write(html.replace(' data-pf-demo="1"', ""));
    window.eval(readFileSync(path.join(out, "demo.js"), "utf8"));
    const form = window.document.querySelector('form[data-demo="answers"]');
    const event = new window.Event("submit", { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, "demo.js intercepted a form on a page that is no demo");
    assert.equal(window.document.querySelectorAll("#panel-offen article.item").length, 3);
  });
});
