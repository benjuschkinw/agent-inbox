import { beforeAll, describe, expect, it } from "vitest";
import {
  authorizeUrl,
  call,
  inboxPage,
  installFetchMock,
  makePkce,
  makeStaticToken,
  openConsent,
  ownerHeaders,
  postAnswer,
  registerClient,
  staticEnv,
  tool,
  uniqueLabel,
} from "./helpers";

beforeAll(() => {
  installFetchMock();
});

const PAYLOADS = {
  question: `<script>alert('q')</script> "><img src=x onerror=alert(1)>`,
  context: `[click](javascript:alert(1)) **bold** https://evil.example/phish <a href="https://evil.example">link</a> </pre><svg onload=alert(2)>`,
  option1: `<b onmouseover=alert(3)>opt</b>`,
  option2: `' onfocus='alert(4)`,
  recommendation: `</p><iframe src=//evil.example></iframe>`,
  result: `<img src=x onerror=alert(5)>`,
};

describe("HTML escaping of agent text", () => {
  it("escapes everything the agent controls, renders no markdown, and does not auto-link", async () => {
    const t = await makeStaticToken();
    const env = staticEnv(t);
    const created = await tool(
      t.token,
      "ask",
      { question: PAYLOADS.question, context: PAYLOADS.context, options: [PAYLOADS.option1, PAYLOADS.option2], recommendation: PAYLOADS.recommendation },
      env,
    );
    expect(created.isError).toBe(false);

    const { response, html } = await inboxPage();
    expect(response.status).toBe(200);

    // No raw agent markup anywhere.
    // The page's own "Aktualisieren" link is the only anchor allowed; the agent's <a> must stay text.
    for (const raw of ["<script", "<img", "<svg", "<iframe", "<b ", '<a href="https://evil', "href=\"https://evil"]) {
      // The page's own voice.js tag (deliberate, same-origin, fixed markup) is removed before the check.
      const own = html.replace(/<script src="\/inbox\/[a-z]+\.js" defer><\/script>/g, "");
      expect(own.toLowerCase().includes(raw.toLowerCase()), raw).toBe(false);
    }
    // Text is present, escaped.
    expect(html).toContain("&#60;script&#62;alert(&#39;q&#39;)&#60;/script&#62;");
    expect(html).toContain("&#60;b onmouseover=alert(3)&#62;opt&#60;/b&#62;");
    expect(html).toContain("&#39; onfocus=&#39;alert(4)");
    expect(html).toContain("**bold**"); // markdown stays literal
    expect(html).toContain("https://evil.example/phish"); // visible as text
    expect(html).not.toMatch(/<a [^>]*href="https?:/); // never a link

    // History (answer + agent result) is escaped as well.
    const id = created.data.id as string;
    await postAnswer(id, { text: `<script>alert('a')</script>` });
    await tool(t.token, "mark_done", { id, result: PAYLOADS.result }, env);
    const after = await inboxPage(undefined, "verlauf");
    expect(after.html.replace(/<script src="\/inbox\/[a-z]+\.js" defer><\/script>/g, "")).not.toContain("<script");
    expect(after.html).not.toContain("<img");
    expect(after.html).toContain("&#60;img src=x onerror=alert(5)&#62;");
  });

  it("escapes the connection label and the client name on the consent page", async () => {
    const clientId = await registerClient(`<img src=x onerror=alert(6)> "Evil" & Co`);
    const page = await openConsent(authorizeUrl(clientId, await makePkce()));
    expect(page.response.status).toBe(200);
    expect(page.html).not.toContain("<img");
    expect(page.html).toContain("&#60;img src=x onerror=alert(6)&#62;");
    // Suggested label is a safe slug.
    expect(page.html).toMatch(/name="label" value="[a-z0-9._-]+"/);
  });
});

describe("security headers", () => {
  it("are present on HTML pages, errors and redirects", async () => {
    const pages = [
      await call("/inbox", { headers: await ownerHeaders() }),
      await call("/inbox"), // 401
      await call("/nope"), // 404
      await call("/"), // redirect
    ];
    for (const response of pages) {
      const csp = response.headers.get("Content-Security-Policy")!;
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("base-uri 'none'");
      expect(csp).not.toContain("unsafe-inline");
      // No scripts anywhere except the inbox page, which gets the explicit same-origin set asserted below.
      if (response !== pages[0]) expect(csp).not.toContain("script-src");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      // Must not be "no-referrer": browsers then send `Origin: null` on same-origin form POSTs and
      // the Origin check rejects every real submission (found in the live test, not by these tests,
      // which set Origin themselves).
      expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    }
    const inbox = pages[0]!;
    expect(inbox.headers.get("Content-Security-Policy")).toMatch(/style-src 'nonce-[A-Za-z0-9_-]+'/);
    expect(inbox.headers.get("Content-Security-Policy")).toContain("form-action 'self'");
    expect(inbox.headers.get("Content-Security-Policy")).toMatch(
      /script-src 'self'; worker-src 'self'; manifest-src 'self'; connect-src 'self'; img-src 'self'$/,
    );
    // The voice button needs no extra CSP source (MediaRecorder and fetch() to 'self' only), but it
    // needs the microphone: Permissions-Policy opens it for the inbox page and nowhere else.
    expect(inbox.headers.get("Content-Security-Policy")).not.toContain("media-src");
    expect(inbox.headers.get("Permissions-Policy")).toContain("microphone=(self)");
    for (const other of pages.slice(1)) expect(other.headers.get("Permissions-Policy")).toContain("microphone=()");
    const html = await inbox.text();
    expect(html).not.toMatch(/<script(?![^>]*\bsrc="\/inbox\/[a-z]+\.js")/); // only same-origin script tags, no inline code
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain('lang="de"');
  });

  it("MCP responses are no-store and not sniffable", async () => {
    const t = await makeStaticToken();
    const response = await call(
      "/mcp",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${t.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      },
      staticEnv(t),
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(uniqueLabel()).toBeTruthy();
  });
});
