import { randomToken } from "./util";

/** Escapes text for HTML text and quoted attribute contexts. Agent text is only ever rendered through this. */
export function esc(value: string): string {
  return value.replace(/[&<>"'`]/g, (c) => `&#${c.charCodeAt(0)};`);
}

export interface PageOptions {
  /** The OAuth consent page must not set form-action: browsers apply it to the redirect to the client. */
  restrictFormAction: boolean;
  /**
   * The inbox page only: allows its own same-origin script (push.js), service worker, manifest,
   * fetch() calls and icons, plus the microphone (Permissions-Policy) for the voice button.
   * Everything else stays at default-src 'none'; no inline script, no unsafe-inline.
   */
  pwa?: boolean;
}

/** Security headers for every human-facing response (HTML, redirects and errors). */
export function securityHeaders(nonce: string | null, options: PageOptions = { restrictFormAction: true }): Headers {
  const csp = ["default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'"];
  if (nonce) csp.push(`style-src 'nonce-${nonce}'`);
  if (options.restrictFormAction) csp.push("form-action 'self'");
  if (options.pwa) csp.push("script-src 'self'", "worker-src 'self'", "manifest-src 'self'", "connect-src 'self'", "img-src 'self'");
  // Microphone only on the inbox page itself (getUserMedia runs there); () everywhere else.
  const microphone = options.pwa ? "microphone=(self)" : "microphone=()";
  return new Headers({
    "Content-Security-Policy": csp.join("; "),
    "Cache-Control": "no-store",
    // Not "no-referrer": with it, browsers send `Origin: null` on same-origin form POSTs (Fetch
    // spec, "append a request Origin header"), so the strict Origin check in csrf.ts would reject
    // every real form submission. "same-origin" keeps the Origin and still never sends a referrer
    // (e.g. the consent query string) to another site.
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": `camera=(), ${microphone}, geolocation=(), interest-cohort=()`,
    "Strict-Transport-Security": "max-age=31536000",
  });
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f5f5f7;--card:#fff;--fg:#1d1d1f;--muted:#66666b;--line:rgba(0,0,0,.08);--fill:rgba(118,118,128,.12);--group:#f5f5f7;--accent:#3d48b8;--accent-fill:#4f5bd5;--accent-soft:rgba(94,106,210,.1);--accent-soft2:rgba(94,106,210,.14);--ring:rgba(94,106,210,.3);--red:#ff3b30;--red-fg:#b00c00;--red-soft:rgba(255,59,48,.12);--green:#34c759;--green-fg:#176f31;--green-soft:rgba(52,199,89,.14);--orange:#ff9500;--orange-fg:#955400;--orange-soft:rgba(255,149,0,.15);--shadow:0 1px 2px rgba(0,0,0,.04),0 8px 24px rgba(0,0,0,.04);--bar:rgba(245,245,247,.72);--seg:#fff;--pad:20px}
@media (prefers-color-scheme:dark){:root{--bg:#0b0b0c;--card:#161618;--fg:#f5f5f7;--muted:#9a9fa8;--line:rgba(255,255,255,.08);--fill:rgba(118,118,128,.24);--group:#1f1f22;--accent:#b4b9ff;--accent-fill:#5e6ad2;--accent-soft:rgba(124,132,240,.14);--accent-soft2:rgba(124,132,240,.2);--ring:rgba(124,132,240,.4);--red:#ff453a;--red-fg:#ff8a83;--red-soft:rgba(255,69,58,.16);--green:#30d158;--green-fg:#30d158;--green-soft:rgba(48,209,88,.16);--orange:#ff9f0a;--orange-fg:#ff9f0a;--orange-soft:rgba(255,159,10,.16);--shadow:none;--bar:rgba(11,11,12,.72);--seg:#3a3a3e}}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Inter","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
main{max-width:40rem;margin:0 auto;padding:calc(16px + env(safe-area-inset-top)) calc(var(--pad) + env(safe-area-inset-right)) calc(24px + env(safe-area-inset-bottom)) calc(var(--pad) + env(safe-area-inset-left))}
h1,h2,h3,h4{letter-spacing:-.02em}
h1{font-size:2.125rem;line-height:1.15;font-weight:700;letter-spacing:-.03em;margin:8px 0 16px}
h2{font-size:1.2rem;font-weight:600;margin:24px 0 8px}
h3{font-size:1.0625rem;line-height:1.35;font-weight:600;margin:4px 0 8px}
a{color:var(--accent);text-underline-offset:2px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
.meta{color:var(--muted);font-size:.8125rem;line-height:1.4;margin:4px 0}
.meta strong{color:var(--fg);font-weight:600}
article{background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);padding:16px;margin:12px 0}
article.urgent{box-shadow:inset 3px 0 0 var(--red),var(--shadow);border-color:var(--red-soft)}
h4{font-size:.8125rem;font-weight:500;color:var(--muted);letter-spacing:0;margin:16px 0 6px}
.text{font-size:.9375rem;margin:0 0 4px;padding:10px 12px;background:var(--fill);border-radius:10px;overflow-wrap:anywhere}
.text p{margin:0}.text p+p,.text p+ul,.text ul+p{margin-top:8px}
.text ul{margin:0;padding-left:1.2em}.text li+li{margin-top:4px}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:.9375rem;margin:0 0 4px;padding:10px 12px;background:var(--fill);border-radius:10px}
fieldset{border:0;margin:16px 0 8px;padding:0;min-width:0}
legend{display:block;float:left;width:100%;padding:0;margin:0 0 6px;color:var(--muted);font-size:.8125rem;font-weight:500}
legend+*{clear:both}
fieldset label{display:flex;align-items:center;gap:12px;min-height:44px;margin:0;padding:12px 14px;background:var(--group);border:1px solid var(--line);border-top:0;overflow-wrap:anywhere}
fieldset legend+label{border-top:1px solid var(--line);border-radius:12px 12px 0 0}
fieldset label:last-of-type{border-radius:0 0 12px 12px}
fieldset legend+label:last-of-type{border-radius:12px}
fieldset .meta+label:last-of-type{border-top:1px solid var(--line);border-radius:12px}
fieldset label:has(input:checked){background:var(--accent-soft2)}
fieldset label:has(input[type=text]){display:block}
fieldset label:has(input[type=text]) input{margin-top:8px}
fieldset .meta{margin:8px 2px}
fieldset select{margin:8px 0}
input[type=radio],input[type=checkbox]{accent-color:var(--accent-fill);width:20px;height:20px;margin:0;flex:none}
label{display:block;overflow-wrap:anywhere}
article.item>label:has(textarea){margin:16px 0 4px;color:var(--muted);font-size:.8125rem;font-weight:500}
article.item>label:has(textarea) textarea{margin-top:6px;color:var(--fg);font-weight:400}
article.item>label:has(input[type=checkbox]){display:flex;align-items:center;gap:12px;min-height:44px;margin:4px 0 0;color:var(--muted);font-size:.9375rem}
textarea,input[type=text],select{display:block;width:100%;font:inherit;font-size:1rem;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--fill);color:var(--fg);min-height:44px}
textarea{min-height:96px;resize:vertical}
textarea:focus-visible,input[type=text]:focus-visible,select:focus-visible{outline:2px solid transparent;border-color:var(--accent);box-shadow:0 0 0 4px var(--ring)}
button{font:inherit;font-weight:600;min-height:44px;padding:0 18px;margin:8px 8px 0 0;border-radius:12px;border:0;background:var(--accent-fill);color:#fff;cursor:pointer;-webkit-tap-highlight-color:transparent}
button.secondary{background:var(--accent-soft2);color:var(--accent)}
button:active{background-image:linear-gradient(rgba(0,0,0,.1),rgba(0,0,0,.1))}
button:disabled{opacity:.5;cursor:default}
.clear-choice,.voice button{padding:0 12px;margin:4px 0 0;font-size:.9375rem;font-weight:500}
.voice{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin:4px 0}
.voice .meta{margin:0}
.rec{display:inline-block;background:var(--accent-soft2);color:var(--accent);border-radius:999px;padding:0 8px;font-size:.75rem;font-weight:600;line-height:1.5}
.notice,.warn{padding:12px 14px;border-radius:12px;margin:12px 0;font-size:.9375rem}
.notice{background:var(--green-soft);color:var(--green-fg)}
.warn{background:var(--orange-soft);color:var(--orange-fg)}
.badge,.tag{display:inline-block;font-size:.75rem;font-weight:500;line-height:1.5;background:var(--fill);color:var(--muted);border-radius:999px;padding:0 8px;margin-right:6px}
.tag{color:var(--fg)}
.urgent-flag{display:inline-block;font-size:.75rem;font-weight:600;line-height:1.5;background:var(--red-soft);color:var(--red-fg);border-radius:999px;padding:0 8px}
.labels{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}
.suggest{background:var(--accent-soft);border-radius:12px;padding:12px 14px;margin:16px 0 8px}
.suggest strong{display:block;font-size:.8125rem;font-weight:600;color:var(--accent)}
.suggest p{margin:4px 0 0}
.suggest p.meta{margin-top:2px}
.lead{font-size:1.0625rem;margin:4px 0 16px}
.empty{color:var(--muted);text-align:center;padding:32px 0}
details{margin:16px 0}summary{cursor:pointer;font-size:1.0625rem;font-weight:600;padding:8px 0;min-height:44px}
.dash{margin:0 0 16px}
.big{margin:0;display:flex;align-items:baseline;gap:8px;font-size:1.0625rem;font-weight:500;color:var(--muted)}
.big .num{font-size:3rem;font-weight:700;line-height:1;letter-spacing:-.03em;color:var(--fg);font-variant-numeric:tabular-nums}
.agents{list-style:none;margin:12px 0 0;padding:0}
.agents li{font-size:.875rem;color:var(--muted);padding:6px 0;border-top:1px solid var(--line)}
.agents li:first-child{border-top:0}
.agents li strong{color:var(--fg);font-weight:600;font-variant-numeric:tabular-nums;margin-right:4px}
.agents .meta{font-size:inherit;margin:0}
.tabs{display:flex;gap:2px;padding:2px;margin:8px 0 16px;background:var(--fill);border-radius:10px}
.tabs a{flex:1 1 auto;min-width:0;white-space:nowrap;display:flex;align-items:center;justify-content:center;text-align:center;min-height:44px;padding:0 4px;border-radius:8px;text-decoration:none;color:var(--muted);font-size:clamp(.75rem,3.5vw,.875rem);font-weight:500;line-height:1.2}
.tabs a[aria-current=page]{background:var(--seg);color:var(--fg);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.12),0 0 0 .5px rgba(0,0,0,.04)}
.meta-heading{font-size:.8125rem;font-weight:500;color:var(--muted);letter-spacing:0;margin:24px 0 0}
.job{padding:14px 16px}
.job h3{margin:0 0 4px;display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.job p{margin:4px 0}
.job.job-alert{background:linear-gradient(var(--red-soft),var(--red-soft)),var(--card);border-color:var(--red-soft)}
.state{display:inline-flex;align-items:center;gap:6px;font-size:.75rem;font-weight:600;line-height:1.5;border-radius:999px;padding:0 8px 0 7px;background:var(--fill);color:var(--muted)}
.state::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
.state-running{background:var(--accent-soft2);color:var(--accent)}
.state-ok{background:var(--green-soft);color:var(--green-fg)}
.state-failed{background:var(--red-soft);color:var(--red-fg)}
.state-waiting{background:var(--orange-soft);color:var(--orange-fg)}
.state-paused{background:var(--fill);color:var(--muted)}
.job-alert .state-paused{color:var(--fg)}
.flag{font-size:.75rem;font-weight:600;color:var(--red-fg);margin-right:6px}
footer{margin-top:32px;padding-top:12px;border-top:1px solid var(--line)}
footer .meta{margin:8px 0}
.sendbar{position:sticky;bottom:0;display:flex;gap:8px;align-items:stretch;margin:16px calc(-1*var(--pad)) 0;padding:8px var(--pad) max(8px,env(safe-area-inset-bottom));background:var(--bar);-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px);border-top:1px solid var(--line)}
.sendbar button{flex:1 1 0;min-width:0;margin:0;padding:6px 10px;min-height:48px;line-height:1.2;font-size:.9375rem}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.sendbar{background:var(--bg)}}
@media (prefers-reduced-motion:no-preference){button,.tabs a,fieldset label{transition:background-color .15s ease,opacity .15s ease}button:active{transform:scale(.98)}}
`;

export function layout(title: string, body: string, nonce: string, head = ""): string {
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f5f5f7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b0b0c" media="(prefers-color-scheme: dark)">
<meta name="robots" content="noindex, nofollow">
${head}<title>${esc(title)}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

export function htmlResponse(
  title: string,
  body: string,
  options: { status?: number; extraHeaders?: Headers; restrictFormAction?: boolean; pwa?: boolean; head?: string } = {},
): Response {
  const nonce = randomToken(16);
  const headers = securityHeaders(nonce, { restrictFormAction: options.restrictFormAction ?? true, pwa: options.pwa });
  headers.set("Content-Type", "text/html; charset=utf-8");
  if (options.extraHeaders) {
    for (const [name, value] of options.extraHeaders) {
      if (name.toLowerCase() === "set-cookie") headers.append(name, value);
      else if (!["content-security-policy", "content-type"].includes(name.toLowerCase())) headers.set(name, value);
    }
  }
  return new Response(layout(title, body, nonce, options.head), { status: options.status ?? 200, headers });
}

export function errorPage(status: number, message: string, backHref: string | null = "/inbox"): Response {
  const back = backHref ? `<p><a href="${esc(backHref)}">Zurück zum Postfach</a></p>` : "";
  return htmlResponse("Fehler", `<h1>Fehler</h1><p class="warn">${esc(message)}</p>${back}`, { status });
}

export function redirect(location: string, extraHeaders?: Headers, status = 303): Response {
  const headers = securityHeaders(null);
  if (extraHeaders) {
    for (const [name, value] of extraHeaders) {
      if (name.toLowerCase() === "set-cookie") headers.append(name, value);
      else if (name.toLowerCase() !== "content-security-policy") headers.set(name, value);
    }
  }
  headers.set("Location", location);
  return new Response(null, { status, headers });
}
