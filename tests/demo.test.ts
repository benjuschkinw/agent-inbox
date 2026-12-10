import { beforeAll, describe, expect, it } from "vitest";
import { layout } from "../src/html";
import { messagesFor } from "../src/i18n";
import { call, inboxPage, installFetchMock, makeStaticToken, ownerHeaders, staticEnv, tool } from "./helpers";

/**
 * The static demo (src/demo.ts, built by `npm run demo`) is the only thing that may render demo mode.
 * These tests pin the two seams shut from the Worker's side; scripts/build-demo.test.mjs checks the
 * build itself, including that src/index.ts never imports the demo modules.
 */

beforeAll(() => {
  installFetchMock();
});

const EN = { UI_LANG: undefined };
const DE = { UI_LANG: "de" };

/** Anything a request could try in order to turn demo mode on. */
const ATTEMPTS = [
  "/inbox",
  "/inbox?demo=1",
  "/inbox?demo=true",
  "/inbox?pf-demo=1",
  "/inbox?tab=offen&demo=on",
  "/inbox?mode=demo",
  "/inbox?data-pf-demo=1",
  "/inbox?focus=demo&demo=1",
];

describe("the Worker never renders demo mode", () => {
  it("keeps the marker, the banner and the demo script off every inbox page", async () => {
    const seed = await makeStaticToken();
    await tool(seed.token, "ask", { question: "Demo-Abgrenzung", context: "Kontext" }, staticEnv(seed));
    for (const path of ATTEMPTS) {
      for (const [language, overrides] of [["en", EN], ["de", DE]] as const) {
        const response = await call(path, { headers: await ownerHeaders() }, overrides);
        expect(response.status, path).toBe(200);
        const html = await response.text();
        const m = messagesFor(language);
        expect(html, `${path} (${language})`).not.toContain("data-pf-demo");
        expect(html, `${path} (${language})`).not.toContain(m.demoBannerHtml);
        expect(html, `${path} (${language})`).not.toContain(m.demoDeployOwn);
        expect(html, `${path} (${language})`).not.toContain("demo.js");
        expect(html, `${path} (${language})`).not.toContain("data-demo=");
        expect(html).toContain("<html lang=");
        // The real footer: an account, a refresh link and the connections page, none of which the demo has.
        expect(html).toContain(m.signedInAs);
        expect(html).toContain('href="/inbox/connections"');
        // The forms keep posting to the Worker; the demo is the only thing that rewrites them.
        expect(html).toContain('action="/inbox/answers"');
      }
    }
  });

  it("serves the full push.js, never the demo's tabs-only build", async () => {
    for (const overrides of [EN, DE]) {
      const script = await (await call("/inbox/push.js", { headers: await ownerHeaders() }, overrides)).text();
      expect(script).toContain("fetch(");
      expect(script).toContain("/inbox/version");
      expect(script).toContain("serviceWorker");
      expect(script).toContain("sessionStorage");
      // and still everything the demo shares with it
      expect(script).toContain('[role="tabpanel"]');
    }
  });

  it("has no route for the demo's own files", async () => {
    for (const path of ["/demo.js", "/inbox/demo.js", "/index.html", "/de/", "/de/index.html"]) {
      const response = await call(path, { headers: await ownerHeaders() });
      expect([404, 405], path).toContain(response.status);
    }
  });

  it("only sets the demo attribute when layout is asked for it, which htmlResponse never does", async () => {
    expect(layout("en", "t", "b", "n")).toContain('<html lang="en">');
    expect(layout("de", "t", "b", "n", "")).toContain('<html lang="de">');
    expect(layout("en", "t", "b", "n", "", ' data-pf-demo="1"')).toContain('<html lang="en" data-pf-demo="1">');
    const { html } = await inboxPage();
    expect(html).toContain("<html lang=");
    expect(html).not.toContain("data-pf-demo");
  });
});
