import { messagesFor, type Lang } from "./i18n";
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
:root{color-scheme:light dark;--bg:#f5f3ee;--card:#fff;--fg:#161512;--muted:#6b675f;--line:rgba(22,21,18,.09);--fill:rgba(22,21,18,.05);--group:#fff;--accent:#161512;--accent-fill:#161512;--on-accent:#f5f3ee;--accent-soft:rgba(22,21,18,.05);--accent-soft2:rgba(22,21,18,.08);--ring:rgba(255,159,10,.45);--signal:#ff9f0a;--on-signal:#161512;--red:#e5484d;--red-fg:#b42318;--red-soft:rgba(229,72,77,.12);--green:#1a7f45;--green-fg:#1a7f45;--green-soft:rgba(26,127,69,.10);--orange:#ff9f0a;--orange-fg:#8a4b00;--orange-soft:rgba(255,159,10,.16);--danger:#c2410c;--shadow:0 1px 2px rgba(0,0,0,.04);--bar:rgba(245,243,238,.8);--seg:#fff;--pad:20px;--sans:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter","Segoe UI",system-ui,sans-serif;--display:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text","Inter","Segoe UI",system-ui,sans-serif;--mono:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#0d0d0c;--card:#161614;--fg:#f2efe8;--muted:#a39e94;--line:rgba(242,239,232,.09);--fill:rgba(242,239,232,.08);--group:#1a1a18;--accent:#f2efe8;--accent-fill:#f2efe8;--on-accent:#0d0d0c;--accent-soft:rgba(242,239,232,.07);--accent-soft2:rgba(242,239,232,.11);--ring:rgba(255,159,10,.5);--red:#ff6369;--red-fg:#ff8a83;--red-soft:rgba(255,99,105,.16);--green:#3ecf7a;--green-fg:#4ade80;--green-soft:rgba(62,207,122,.14);--orange:#ff9f0a;--orange-fg:#ffb340;--orange-soft:rgba(255,159,10,.16);--danger:#ff8a5c;--shadow:none;--bar:rgba(13,13,12,.8);--seg:#262624}}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 var(--sans);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
main{max-width:40rem;margin:0 auto;padding:calc(16px + env(safe-area-inset-top)) calc(var(--pad) + env(safe-area-inset-right)) calc(24px + env(safe-area-inset-bottom)) calc(var(--pad) + env(safe-area-inset-left))}
h1,h2,h3,h4{letter-spacing:-.02em}
h1{font-family:var(--display);font-size:2.25rem;line-height:1.15;font-weight:600;letter-spacing:-.035em;margin:8px 0 16px}
h2{font-size:1.2rem;font-weight:600;margin:24px 0 8px}
h3{font-size:1.1875rem;line-height:1.35;font-weight:600;letter-spacing:-.02em;margin:4px 0 8px}
a{color:var(--accent);text-underline-offset:2px}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}
.mono,.agent{font-family:var(--mono)}
.meta{color:var(--muted);font-size:.8125rem;line-height:1.4;margin:4px 0}
.meta strong{color:var(--fg);font-weight:600}
.meta .mono{font-size:.75rem}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--signal);margin-right:8px;vertical-align:.05em;flex:none}
.dot-urgent,.urgent .dot{background:var(--orange)}
article{background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);padding:16px;margin:12px 0}
article.item.kb-focus{outline:2px solid var(--accent);outline-offset:2px}
h4{font-size:.8125rem;font-weight:500;color:var(--muted);letter-spacing:0;margin:16px 0 6px}
.text{font-size:.9375rem;margin:0 0 4px;padding:10px 12px;background:var(--fill);border-radius:12px;overflow-wrap:anywhere}
.text p{margin:0}.text p+p,.text p+ul,.text ul+p{margin-top:8px}
.text ul{margin:0;padding-left:1.2em}.text li+li{margin-top:4px}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:.9375rem;margin:0 0 4px;padding:10px 12px;background:var(--fill);border-radius:12px}
fieldset{border:0;margin:16px 0 8px;padding:0;min-width:0}
legend{display:block;float:left;width:100%;padding:0;margin:0 0 8px;color:var(--muted);font-size:.8125rem;font-weight:500}
legend+*{clear:both}
fieldset label{display:flex;align-items:center;gap:12px;min-height:52px;margin:0 0 8px;padding:12px 14px;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow-wrap:anywhere;cursor:pointer}
fieldset label:has(input:checked){border:1.5px solid var(--accent-fill);padding:11.5px 13.5px;background:var(--accent-soft)}
fieldset label:has(input[type=text]){display:block;cursor:auto}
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
button{font:inherit;font-weight:600;min-height:44px;padding:0 18px;margin:8px 8px 0 0;border-radius:12px;border:0;background:var(--accent-fill);color:var(--on-accent);cursor:pointer;-webkit-tap-highlight-color:transparent}
button.secondary{background:var(--accent-soft2);color:var(--accent)}
button.danger{background:transparent;border:1px solid var(--line);color:var(--danger)}
button:active{background-image:linear-gradient(rgba(0,0,0,.1),rgba(0,0,0,.1))}
button:disabled{opacity:.5;cursor:default}
.clear-choice,.voice button{padding:0 12px;margin:4px 0 0;font-size:.9375rem;font-weight:500}
.voice{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin:4px 0}
.voice .meta{margin:0}
.rec{display:inline-block;background:var(--signal);color:var(--on-signal);border-radius:999px;padding:0 8px;font-size:.75rem;font-weight:600;line-height:1.6;white-space:nowrap}
.notice,.warn{padding:12px 14px;border-radius:12px;margin:12px 0;font-size:.9375rem}
.notice{background:var(--green-soft);color:var(--green-fg)}
.warn{background:var(--orange-soft);color:var(--orange-fg)}
.badge,.tag{display:inline-block;font-size:.75rem;font-weight:500;line-height:1.6;background:var(--fill);color:var(--muted);border-radius:999px;padding:0 8px;margin-right:6px}
.tag{color:var(--fg)}
.badge-done,.badge-answered{background:var(--green-soft);color:var(--green-fg)}
.urgent-flag{display:inline-flex;align-items:center;gap:6px;font-size:.75rem;font-weight:600;line-height:1.6;background:var(--orange-soft);color:var(--orange-fg);border-radius:999px;padding:0 8px}
.urgent-flag::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--orange);flex:none}
.labels{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}
.due{display:inline-flex;align-items:center;gap:6px;font-size:.75rem;font-weight:600;line-height:1.6;background:var(--fill);color:var(--muted);border-radius:999px;padding:0 8px;white-space:nowrap}
.due-soon{background:var(--orange-soft);color:var(--orange-fg)}
.due-soon::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--orange);flex:none}
.life{margin:4px 0 8px;font-size:.875rem;line-height:1.4;overflow-wrap:anywhere}
.life-wait,.life-picked{color:var(--muted)}
.life-done{color:var(--green-fg)}
.life-late{color:var(--orange-fg);background:var(--orange-soft);padding:6px 10px;border-radius:10px;font-weight:500}
.badge-expired{background:var(--orange-soft);color:var(--orange-fg)}
.noans{font-size:.875rem;color:var(--muted);margin:0 0 8px}
.suggest{padding:4px 0 0;margin:16px 0 8px;border-top:1px solid var(--line)}
.suggest strong{display:block;font-size:.8125rem;font-weight:600;color:var(--accent);margin-top:12px}
.suggest p{margin:4px 0 0}
.suggest p.meta{margin-top:2px}
.why-label{font-weight:500}
.lead{font-size:1.0625rem;margin:4px 0 16px}
.empty{color:var(--muted);text-align:center;padding:32px 0}
details{margin:16px 0}summary{cursor:pointer;font-size:1.0625rem;font-weight:600;padding:8px 0;min-height:44px}
.dash{margin:0 0 16px}
.kpi{display:grid;grid-template-columns:repeat(3,1fr);background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow)}
.kpi>div{display:flex;flex-direction:column;gap:2px;padding:14px 16px;min-width:0}
.kpi>div+div{border-left:1px solid var(--line)}
.kpi .num{font-family:var(--display);font-size:1.5rem;line-height:1.2;font-weight:600;letter-spacing:-.03em;color:var(--fg);font-variant-numeric:tabular-nums}
.kpi-l{display:flex;align-items:center;font-size:.8125rem;color:var(--muted)}
.kpi-l .dot{margin-right:6px;background:var(--fill)}
.kpi-l .dot-urgent{background:var(--orange)}
.big{margin:12px 0 0;font-size:.9375rem;color:var(--muted)}
.agents{list-style:none;margin:12px 0 0;padding:0;background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden}
.agents li{font-family:var(--mono);font-size:.8125rem;color:var(--fg);padding:10px 16px;min-height:44px;display:flex;align-items:center;gap:10px;border-top:1px solid var(--line);overflow-wrap:anywhere}
.agents li:first-child{border-top:0}
.agents li.idle,.agents li.idle strong{color:var(--muted)}
.agents li strong{color:var(--fg);font-weight:600;font-variant-numeric:tabular-nums;min-width:1.5em;margin:0}
.agents .unread{color:var(--accent);font-weight:600}
.agents .name{flex:none;max-width:55%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.agents .meta{font-family:var(--sans);font-size:.8125rem;margin:0 0 0 auto;text-align:right;min-width:0}
.tabs{display:flex;gap:2px;padding:2px;margin:8px 0 16px;background:var(--fill);border-radius:12px}
.tabs a{flex:1 1 auto;min-width:0;white-space:nowrap;display:flex;align-items:center;justify-content:center;text-align:center;min-height:44px;padding:0 4px;border-radius:10px;text-decoration:none;color:var(--muted);font-size:clamp(.75rem,3.5vw,.875rem);font-weight:500;line-height:1.2;font-variant-numeric:tabular-nums}
.tabs a[aria-selected=true]{background:var(--seg);color:var(--fg);font-weight:600;box-shadow:var(--shadow),0 0 0 .5px var(--line)}
.kb-hint{display:none;margin:-8px 0 16px;color:var(--muted);font-size:.8125rem}
kbd{font-family:var(--mono);font-size:.75rem;padding:1px 6px;border:1px solid var(--line);border-bottom-width:2px;border-radius:6px;background:var(--card);color:var(--fg)}
.group-h{font-size:1.0625rem;font-weight:600;margin:16px 0 0}
.calm{color:var(--muted);font-size:.9375rem;margin:12px 0}
.job{padding:14px 16px}
.job h3{margin:0 0 4px;display:flex;flex-direction:column;align-items:flex-start;gap:6px;overflow-wrap:anywhere}
.job p{margin:4px 0;overflow-wrap:anywhere}
.job.job-alert{border-color:var(--red-soft);background:linear-gradient(var(--red-soft),var(--red-soft)),var(--card)}
.state{display:inline-flex;align-items:center;gap:6px;font-size:.75rem;font-weight:600;line-height:1.6;border-radius:999px;padding:0 8px 0 7px;background:var(--fill);color:var(--muted);letter-spacing:0}
.state::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
.state-running{background:var(--accent-soft2);color:var(--accent)}
.state-ok{background:var(--green-soft);color:var(--green-fg)}
.state-failed{background:var(--red-soft);color:var(--red-fg)}
.state-waiting{background:var(--orange-soft);color:var(--orange-fg)}
.state-paused{background:var(--fill);color:var(--muted)}
.job-alert .state-paused{color:var(--fg)}
.flag{font-size:.75rem;font-weight:600;color:var(--red-fg);margin-right:6px}
.job .do{font-size:1.0625rem;font-weight:600;line-height:1.35;margin:8px 0 2px}
a.open{display:inline-flex;align-items:center;justify-content:center;min-height:44px;margin:10px 0 2px;padding:0 18px;border-radius:12px;background:var(--accent-fill);color:var(--on-accent);font-size:.9375rem;font-weight:600;text-decoration:none}
.job details{margin:8px 0 0}
.job details>summary{font-size:.8125rem;font-weight:500;color:var(--muted);padding:6px 0;min-height:32px}
details.quiet{margin:20px 0 0}
details.quiet>summary{font-size:.9375rem;font-weight:600;color:var(--muted)}
.jrow{margin:0;border-top:1px solid var(--line)}
.jrow>summary{font-size:.9375rem;font-weight:500;padding:8px 0;min-height:44px}
.rowline{display:inline-flex;align-items:center;gap:8px;width:calc(100% - 1.6em);vertical-align:middle}
.jt{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.jn{flex:none;color:var(--muted);font-size:.75rem;font-variant-numeric:tabular-nums}
.jrow p{margin:4px 0 8px}
.jrow a.open{min-height:40px;margin:4px 0 8px}
.open-note{display:none;margin:-4px 0 8px;color:var(--muted);font-size:.8125rem;line-height:1.4}
@media (hover:none) and (pointer:coarse){.open-note{display:block}}
.jremove{margin:4px 0 8px}
.jremove button{min-height:40px;padding:0 14px;font-size:.875rem}
.conn-head{display:flex;align-items:flex-start;gap:12px}
.avatar{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;background:var(--fill);color:var(--fg);font-family:var(--mono);font-size:.875rem;font-weight:600;flex:none}
.conn-main{flex:1 1 0;min-width:0}
.conn-main h3{margin:0;font-size:1rem}
.conn-main .meta{margin:2px 0 0}
.conn-spark{flex:none;padding-top:4px}
.spark{color:var(--accent-fill);display:block}
.conn form{margin-top:12px}
footer{margin-top:32px;padding-top:12px;border-top:1px solid var(--line)}
footer .meta{margin:8px 0}
.sendbar{position:sticky;bottom:0;display:flex;gap:8px;align-items:stretch;margin:16px calc(-1*var(--pad)) 0;padding:8px var(--pad) max(8px,env(safe-area-inset-bottom));background:var(--bar);-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px);border-top:1px solid var(--line)}
.sendbar button{flex:1 1 0;min-width:0;margin:0;padding:6px 10px;min-height:48px;line-height:1.2;font-size:.9375rem}
.conn .sendbar{position:static;background:none;-webkit-backdrop-filter:none;backdrop-filter:none;border-top:0;margin:8px 0 0;padding:0}
.conn .sendbar button{flex:0 0 auto;padding:0 18px}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.sendbar{background:var(--bg)}}
@media (min-width:900px){main{max-width:44rem}.kb-hint{display:block}}
@media (prefers-reduced-motion:no-preference){button,.tabs a,fieldset label{transition:background-color .15s ease,border-color .15s ease,opacity .15s ease}button:active{transform:scale(.98)}}
`;

/**
 * `rootAttr` is the one seam of the static demo (`src/demo.ts`): it puts `data-pf-demo="1"` on the
 * root element, which the demo's own client script requires before it does anything. `htmlResponse`
 * below is the only way the Worker ever produces a page, and it never passes it, so no request to a
 * real deployment can render demo mode (tests/demo.test.ts asserts this).
 */
export function layout(lang: Lang, title: string, body: string, nonce: string, head = "", rootAttr = ""): string {
  return `<!doctype html>
<html lang="${lang}"${rootAttr}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f5f3ee" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0d0d0c" media="(prefers-color-scheme: dark)">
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
  lang: Lang,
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
  return new Response(layout(lang, title, body, nonce, options.head), { status: options.status ?? 200, headers });
}

export function errorPage(lang: Lang, status: number, message: string, backHref: string | null = "/inbox"): Response {
  const m = messagesFor(lang);
  const back = backHref ? `<p><a href="${esc(backHref)}">${esc(m.backToInbox)}</a></p>` : "";
  return htmlResponse(lang, m.errorTitle, `<h1>${esc(m.errorTitle)}</h1><p class="warn">${esc(message)}</p>${back}`, { status });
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
