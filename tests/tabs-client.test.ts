import { beforeAll, describe, expect, it } from "vitest";
import { call, installFetchMock, ownerHeaders } from "./helpers";

beforeAll(() => {
  installFetchMock();
});

/** Minimal stand-in for the few DOM parts the tab code touches (a real-DOM check ran separately in JSDOM). */
class FakeEl {
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  hidden = false;
  handlers: Record<string, ((e: any) => void)[]> = {};
  constructor(public id = "") {}
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(t: string, f: (e: any) => void) { (this.handlers[t] ??= []).push(f); }
  focus() {}
  fire(t: string, e: any) { for (const f of this.handlers[t] ?? []) f(e); return e; }
}

async function boot(active: string, search: string) {
  const script = await (await call("/inbox/push.js", { headers: await ownerHeaders() })).text();
  const keys = ["offen", "spaeter", "laeuft", "verlauf"];
  const panels = keys.map((k) => Object.assign(new FakeEl(`panel-${k}`), { dataset: { tab: k }, hidden: k !== active }));
  const tabs = keys.map((k) => {
    const a = new FakeEl(`tab-${k}`);
    a.dataset.tab = k;
    a.setAttribute("aria-selected", String(k === active));
    return a;
  });
  const refresh = new FakeEl();
  refresh.setAttribute("href", `/inbox?tab=${active}`);
  const docHandlers: Record<string, (() => void)[]> = {};
  const document = {
    documentElement: { dataset: {} },
    visibilityState: "visible",
    querySelector: (q: string) => (q === "a[data-pf-refresh]" ? refresh : null),
    querySelectorAll: (q: string) => (q === '[role="tabpanel"]' ? panels : q === '.tabs [role="tab"]' ? tabs : []),
    getElementById: () => null,
    addEventListener: (t: string, f: () => void) => (docHandlers[t] ??= []).push(f),
  };
  const state = { search, hash: "", pathname: "/inbox", replaced: [] as string[], url: "" };
  const location = { get search() { return state.search; }, get hash() { return state.hash; }, get pathname() { return state.pathname; }, replace: (u: string) => state.replaced.push(u) };
  const history = { replaceState: (_s: unknown, _t: string, url: string) => { state.url = url; state.search = url.slice(url.indexOf("?")); } };
  let clock = 0;
  const store = new Map<string, string>();
  new Function("document", "location", "history", "window", "sessionStorage", "navigator", "Date", "fetch", "setInterval", script)(
    document, location, history, { addEventListener() {} },
    { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    {}, { now: () => clock }, async () => ({ ok: false }), () => 0,
  );
  const click = (k: string, init: Record<string, unknown> = {}) => {
    const event = { button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...init };
    return tabs[keys.indexOf(k)]!.fire("click", event);
  };
  return { panels, tabs, refresh, state, click, shown: () => panels.filter((p) => !p.hidden).map((p) => p.dataset.tab), advance: (ms: number) => (clock += ms), docHandlers };
}

describe("tab switching in push.js", () => {
  it("a tab click switches panels and aria-selected without a request and rewrites the address", async () => {
    const page = await boot("offen", "?t=123&tab=offen&focus=abc");
    const event = page.click("spaeter");
    expect(event.defaultPrevented).toBe(true);
    expect(page.shown()).toEqual(["spaeter"]);
    expect(page.tabs.map((a) => a.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false"]);
    expect(page.state.url).toBe("/inbox?tab=spaeter&focus=abc"); // cache-buster gone, other params kept
    expect(page.refresh.getAttribute("href")).toBe("/inbox?tab=spaeter");
    expect(page.state.replaced).toEqual([]); // no navigation
  });

  it("keeps a roving tabindex and Space activates a tab", async () => {
    const page = await boot("offen", "?tab=offen");
    expect(page.tabs.map((a) => a.getAttribute("tabindex"))).toEqual(["0", "-1", "-1", "-1"]); // set at load
    const space = { key: " ", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    page.tabs[1]!.fire("keydown", space);
    expect(space.defaultPrevented).toBe(true);
    expect(page.shown()).toEqual(["spaeter"]);
    expect(page.tabs.map((a) => a.getAttribute("tabindex"))).toEqual(["-1", "0", "-1", "-1"]);
  });

  it("arrow keys wrap around at both ends", async () => {
    const page = await boot("offen", "?tab=offen");
    const press = (k: string, key: string) => {
      const event = { key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      page.tabs[["offen", "spaeter", "laeuft", "verlauf"].indexOf(k)]!.fire("keydown", event);
      return event;
    };
    expect(press("offen", "ArrowLeft").defaultPrevented).toBe(true);
    expect(page.shown()).toEqual(["verlauf"]);
    press("verlauf", "ArrowRight");
    expect(page.shown()).toEqual(["offen"]);
    expect(press("offen", "x").defaultPrevented).toBe(false);
  });

  it("leaves modified and non-primary clicks to the browser (the link still works)", async () => {
    const page = await boot("offen", "?tab=offen");
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      expect(page.click("verlauf", init).defaultPrevented).toBe(false);
    }
    expect(page.shown()).toEqual(["offen"]);
  });

  it("a refresh reloads with the tab on screen, not the one in the original address", async () => {
    const page = await boot("offen", "?tab=offen");
    page.click("laeuft");
    page.state.search = "?tab=offen"; // even if the address could not be rewritten
    page.advance(601_000);
    for (const f of page.docHandlers.visibilitychange ?? []) f();
    expect(page.state.replaced).toHaveLength(1);
    expect(page.state.replaced[0]).toMatch(/[?&]tab=laeuft(&|$)/);
  });
});

describe("page scripts with several panels", () => {
  it("bulk.js scopes J/K and the suggestion button to one panel/form", async () => {
    const bulk = await (await call("/inbox/bulk.js", { headers: await ownerHeaders() })).text();
    expect(bulk).toContain('document.querySelectorAll("button.take-suggestions")');
    expect(bulk).toContain('all.closest("form")');
    expect(bulk).toContain('host.closest("[role=tabpanel]")');
    expect(bulk).not.toContain('getElementById("take-suggestions")');
  });

  it("push.js collects drafts from every answer form and reveals #item deep links in a hidden panel", async () => {
    const push = await (await call("/inbox/push.js", { headers: await ownerHeaders() })).text();
    expect(push).toContain("document.querySelectorAll('form[action=\"/inbox/answers\"]')");
    expect(push).toContain('document.addEventListener("submit"'); // the other form's draft survives a send
    expect(push).toContain("kept = saveDraft(form)");
    expect(push).toContain("!kept && !window.confirm("); // an unstorable draft is only dropped with consent
    expect(push).toContain("window.addEventListener(\"hashchange\", revealHash)");
    expect(push).toContain("if (panel.hidden) { showTab(panel.dataset.tab); syncUrl(panel.dataset.tab, true); }");
  });
});
