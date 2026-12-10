import { parseVapid } from "./config";
import { checkCsrf } from "./csrf";
import type { Env } from "./env";
import { securityHeaders } from "./html";
import { langOf, messagesFor, messagesOf, type Lang, type ScriptMessages } from "./i18n";
import { MAX_SUBSCRIPTIONS, decodeAuthSecret, decodeP256dh, deleteSubscription, isAllowedPushEndpoint, saveSubscription } from "./push";
import { readBoundedBytes, readBoundedText } from "./util";
import { dashboardVersion } from "./version";

/**
 * PWA assets and push subscription routes. All of them live under /inbox/ so the path-scoped
 * Cloudflare Access application covers them; the caller verifies Access before dispatching here.
 */

const MAX_SUBSCRIBE_BODY = 4 * 1024;
const ICON_SIZES = [180, 192, 512] as const;
/** 90 s of audio is well under 1.5 MB in Opus or AAC; 3 MB leaves room without letting the route be abused. */
const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 25_000;
/** Hard daily cap on Whisper calls (UTC day), enforced in D1 before inference: bounds cost if a session or token is abused. */
export const MAX_VOICE_PER_DAY = 200;
/** Verified against developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/ : `audio` is a base64 string, output has `text`. */
const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

/** Protected: the caller verifies Cloudflare Access first. */
export const PWA_PATHS = new Set(["/inbox/sw.js", "/inbox/push.js", "/inbox/voice.js", "/inbox/bulk.js", "/inbox/version", "/inbox/transcribe", "/inbox/push/subscribe", "/inbox/push/unsubscribe"]);

/**
 * Public by design (no Access check): iOS and Chrome may fetch the manifest and icons without
 * cookies, and they contain nothing sensitive. The Access application only covers /inbox, /inbox/*, /authorize.
 */
export const PUBLIC_PWA_PATHS = new Set(["/app/manifest.webmanifest", ...ICON_SIZES.map((size) => `/app/icon-${size}.png`)]);

function assetResponse(body: BodyInit, contentType: string, cache = "no-store"): Response {
  const headers = securityHeaders(null, { restrictFormAction: false });
  headers.set("Content-Type", contentType);
  headers.set("Cache-Control", cache);
  return new Response(body, { headers });
}

function json(status: number, value: unknown): Response {
  const headers = securityHeaders(null);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(value), { status, headers });
}

// ---------------------------------------------------------------- static assets

/** Served JS is generated per language (one language per deployment) from the dictionary; CSP stays script-src 'self'. */
const J = (text: string): string => JSON.stringify(text);

const manifest = (lang: Lang): string => {
  const m = messagesFor(lang);
  return JSON.stringify({
    name: m.appNameLong,
    short_name: m.appName,
    lang,
    start_url: "/inbox",
    scope: "/inbox", // no trailing slash: covers /inbox and /inbox/...
    display: "standalone",
    background_color: "#f5f5f7",
    theme_color: "#f5f5f7",
    icons: [
      { src: "/app/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/app/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  });
};

/** Service worker: shows the decrypted payload; a tap opens/focuses the inbox (same-origin URLs only). */
const serviceWorker = (js: ScriptMessages): string => `"use strict";
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  const title = typeof data.title === "string" && data.title ? data.title.slice(0, 100) : ${J(js.newQuestion)};
  const body = typeof data.body === "string" ? data.body.slice(0, 200) : "";
  const url = typeof data.url === "string" ? data.url : "/inbox";
  // iOS requires every push to show a notification, so this runs even when the payload is unreadable.
  event.waitUntil(self.registration.showNotification(title, { body: body, icon: "/app/icon-192.png", data: { url: url } }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let target = new URL("/inbox", self.location.origin);
  try {
    const wanted = new URL(String((event.notification.data && event.notification.data.url) || "/inbox"), self.location.origin);
    if (wanted.origin === self.location.origin && (wanted.pathname === "/inbox" || wanted.pathname.startsWith("/inbox/"))) target = wanted;
    // A new question is listed on the Offen tab only.
    // ...and ?focus keeps one beyond the page limit visible (derived from the validated hash only).
    if (target.pathname === "/inbox") {
      const m = /^#item-([A-Za-z0-9-]{1,64})$/.exec(target.hash);
      target.search = "?tab=offen" + (m ? "&focus=" + m[1] : "");
    }
  } catch (e) { /* keep the default */ }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      try {
        const current = new URL(client.url);
        if (current.origin !== self.location.origin) continue;
        await client.focus();
        if (current.pathname === "/inbox") {
          // The open inbox reloads itself (push.js): it keeps a started answer and waits for a
          // running recording. Navigating from here could do neither.
          client.postMessage({ type: "pf-open", hash: target.hash });
        } else if ("navigate" in client) {
          await client.navigate(target.href);
        }
        return;
      } catch (e) { /* try the next window */ }
    }
    await self.clients.openWindow(target.href);
  })());
});
`;

/** Client script for the inbox page. No inline script: the page passes its settings via data attributes. */
const pushScript = (js: ScriptMessages): string => `"use strict";
(function () {
  // The home-screen app has no reload gesture and iOS keeps it in memory, so a reopened app or a
  // tapped notification would show a stale list. Reload then; a started answer survives it.
  // A fresh query makes it a real load: a URL that differs only in its #fragment would not fetch.
  const loadedAt = Date.now();
  // voice.js sets data-pf-busy on <html> while recording or transcribing: reloading then would lose the take.
  const isBusy = () => document.documentElement.dataset.pfBusy === "1";
  // A started answer (option, text, Später/Zurückholen) is kept in sessionStorage across the reload and
  // put back into the questions that are still there. Every field name carries its question's id, so a
  // draft can never land on another question; both question tabs are in the page, so their drafts come back together.
  const DRAFT_KEY = "pf-draft";
  const DRAFT_FIELD = /^(choice|text|later|back)-[A-Za-z0-9-]{1,64}$/;
  // Offen and Später each have a form and both are in the page, shown or not.
  const draftFields = () => {
    const out = [];
    for (const form of document.querySelectorAll('form[action="/inbox/answers"]')) {
      for (const el of Array.from(form.elements)) if (DRAFT_FIELD.test(el.name || "")) out.push(el);
    }
    return out;
  };
  // A question on this page replaces ALL it had stored, also fields this tab does not show (back-<id>
  // stored on Später must not return once the question sits on Offen and was handled there).
  const questionOf = (name) => name.slice(name.indexOf("-") + 1);
  const forgetShown = (fields, own) => {
    const shown = new Set(own.map((el) => questionOf(el.name)));
    for (const name of Object.keys(fields)) if (shown.has(questionOf(name))) delete fields[name];
  };
  const readDraft = () => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null");
      return draft && draft.fields && typeof draft.fields === "object" ? draft.fields : {};
    } catch (e) {
      return {};
    }
  };
  const writeDraft = (fields) => {
    if (Object.keys(fields).length === 0) sessionStorage.removeItem(DRAFT_KEY);
    else sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ fields }));
  };
  // false: the started answer could not be stored (storage blocked or full), so the page must not reload
  // over it. The target is kept for the next try (return to the app, notification, end of a recording).
  const saveDraft = (except) => {
    const fields = readDraft();
    const own = draftFields().filter((el) => el.form !== except);
    forgetShown(fields, own); // this page's state replaces what was stored for its questions
    let started = false;
    for (const el of own) {
      const value = el.type === "radio" || el.type === "checkbox" ? (el.checked ? el.value : null) : el.value.trim() !== "" ? el.value : null;
      if (value !== null) { fields[el.name] = value; started = true; }
    }
    try {
      writeDraft(fields);
      return true;
    } catch (e) {
      return !started;
    }
  };
  // Sending one tab's form navigates away: what was started in the OTHER form (Offen vs. Später) is kept
  // for the page that follows; the sent form's own answers are gone with the send.
  const heldForms = new Set();
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!form || !form.matches || !form.matches('form[action="/inbox/answers"]')) return;
    let kept = false;
    try { kept = saveDraft(form); } catch (e) { /* storage unusable */ }
    if (kept) return;
    // The started answer in the other panel cannot be stored: show it once instead of losing it unseen. Nothing
    // is sent yet; a form held back once sends on the next try, so two unstorable drafts cannot block each other.
    if (heldForms.has(form)) return;
    heldForms.add(form);
    event.preventDefault();
    const other = draftFields().find((el) => el.form !== form && (el.type === "radio" || el.type === "checkbox" ? el.checked : el.value.trim() !== ""));
    const panel = other && other.closest ? other.closest('[role="tabpanel"]') : null;
    if (panel && panel.hidden && showTab(panel.dataset.tab)) syncUrl(panel.dataset.tab, false);
  });
  const restoreDraft = () => {
    const fields = readDraft();
    const own = draftFields();
    if (own.length === 0) return;
    for (const el of own) {
      if (!Object.prototype.hasOwnProperty.call(fields, el.name)) continue;
      const value = String(fields[el.name]);
      if (el.type === "radio") { if (el.value === value) el.checked = true; }
      else if (el.type === "checkbox") el.checked = true;
      else if (el.value === "") el.value = el.maxLength > 0 ? value.slice(0, el.maxLength) : value;
    }
    forgetShown(fields, own); // back on the page; the next reload stores it afresh
    try { writeDraft(fields); } catch (e) { /* nothing to clean up then */ }
  };
  // Tabs: all four panels are in the page; a click on a tab link only switches them (no request).
  // The links keep working as plain navigation without this script, and for modified clicks.
  const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));
  const tabLinks = Array.from(document.querySelectorAll('.tabs [role="tab"]'));
  const currentTab = () => {
    const shown = panels.find((p) => !p.hidden);
    return shown ? shown.dataset.tab : null;
  };
  const showTab = (key) => {
    if (!panels.some((p) => p.dataset.tab === key)) return false;
    for (const p of panels) p.hidden = p.dataset.tab !== key;
    for (const a of tabLinks) {
      const on = a.dataset.tab === key;
      a.setAttribute("aria-selected", on ? "true" : "false");
    }
    const again = document.querySelector("a[data-pf-refresh]");
    if (again) again.setAttribute("href", "/inbox?tab=" + key);
    return true;
  };
  // The address follows the tab, so a reload or a shared link opens the same one. The cache-busting
  // query of a refresh goes; the hash too (it pointed at a question of the previous tab).
  const syncUrl = (key, keepHash) => {
    try {
      const params = new URLSearchParams(location.search);
      params.delete("t");
      params.set("tab", key);
      history.replaceState(null, "", location.pathname + "?" + params.toString() + (keepHash ? location.hash : ""));
    } catch (e) { /* the address stays; the shown tab is what refresh() uses */ }
  };
  const activate = (key) => {
    if (!showTab(key)) return false;
    syncUrl(key, false);
    return true;
  };
  for (const a of tabLinks) {
    a.addEventListener("click", (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      if (activate(a.dataset.tab)) event.preventDefault();
    });
    a.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const at = tabLinks.indexOf(a);
      const step = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabLinks.length - 1 }[event.key];
      if (step === undefined) return;
      const target = tabLinks[(step + tabLinks.length) % tabLinks.length];
      if (activate(target.dataset.tab)) { target.focus(); event.preventDefault(); }
    });
  }
  // #item-<id> (notification, deep link): switch to the panel that holds the question, then put focus on it.
  const revealHash = () => {
    const m = /^#item-([A-Za-z0-9-]{1,64})$/.exec(location.hash);
    const el = m ? document.getElementById("item-" + m[1]) : null;
    const panel = el ? el.closest('[role="tabpanel"]') : null;
    if (!el || !panel) return;
    if (panel.hidden) { showTab(panel.dataset.tab); syncUrl(panel.dataset.tab, true); }
    el.scrollIntoView({ block: "nearest" });
    el.focus({ preventScroll: true });
  };
  window.addEventListener("hashchange", revealHash);
  revealHash();
  restoreDraft();
  // A refresh during a recording waits for its end (pf-busy from voice.js); the latest notification
  // wins over an earlier one and over a background refresh, which only fills an empty slot.
  let pending = null;
  // gotoOffen: a tapped notification points at a NEW question, which only the Offen tab shows.
  // Background/visibility refreshes stay on the current tab (Offen, Später, ...).
  const refresh = (hash, gotoOffen) => {
    if (isBusy()) {
      if (hash) location.hash = hash;
      pending = gotoOffen ? { hash: hash || "", gotoOffen: true } : pending || { hash: hash || "", gotoOffen: false };
      return;
    }
    if (pending && pending.gotoOffen && !gotoOffen) {
      hash = pending.hash;
      gotoOffen = true;
    }
    if (!saveDraft()) {
      if (hash) location.hash = hash;
      pending = { hash: hash || "", gotoOffen: !!gotoOffen };
      return;
    }
    pending = null;
    const params = new URLSearchParams(location.search);
    const tab = gotoOffen ? "offen" : currentTab() || params.get("tab");
    // A notification sets the focus from its hash; a background refresh keeps the focus it already
    // has, or a question beyond the first 50 would drop out of the form again.
    const fromHash = gotoOffen ? /^#item-([A-Za-z0-9-]{1,64})$/.exec(hash || "") : null;
    const kept = gotoOffen ? null : params.get("focus"); // a notification never inherits an old focus
    const focus = fromHash ? fromHash[1] : kept && /^[A-Za-z0-9-]{1,64}$/.test(kept) ? kept : null;
    location.replace("/inbox?t=" + Date.now() + (tab && /^[a-z]{1,10}$/.test(tab) ? "&tab=" + tab : "") + (focus ? "&focus=" + focus : "") + (hash || ""));
  };
  document.addEventListener("pf-busy", () => {
    if (pending && !isBusy()) refresh(pending.hash, pending.gotoOffen);
  });
  // Reload only when something changed: the server stamps the page with a fingerprint of its data
  // (meta pf-version) and /inbox/version returns the current one. A failed check (offline, expired
  // Access session) does nothing; the next one tries again.
  const meta = document.querySelector('meta[name="pf-version"]');
  const knownVersion = meta ? meta.getAttribute("content") || "" : "";
  let checking = false;
  const checkVersion = async () => {
    if (document.visibilityState !== "visible" || checking) return;
    // A refresh that had to wait (recording, or the draft could not be stored) is retried here; it
    // reloads once the obstacle is gone, whether or not the data changed (a tapped notification wants its question).
    if (pending) {
      if (!isBusy()) refresh(pending.hash, pending.gotoOffen);
      return;
    }
    if (!knownVersion) return;
    checking = true;
    try {
      const response = await fetch("/inbox/version", { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
      if (!response.ok) return;
      const data = await response.json();
      if (data && typeof data.v === "string" && data.v !== "" && data.v !== knownVersion) refresh(location.hash);
    } catch (e) {
      /* offline or signed out: keep the page as it is */
    } finally {
      checking = false;
    }
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    // Relative times ("5 min ago") go stale, so a page left for a long time reloads even when the data is the same.
    if (Date.now() - loadedAt >= 600000) refresh(location.hash);
    else checkVersion();
  });
  setInterval(checkVersion, 15000);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      const data = event.data;
      if (!data || data.type !== "pf-open") return;
      refresh(typeof data.hash === "string" && /^#item-[A-Za-z0-9-]{1,64}$/.test(data.hash) ? data.hash : "", true);
    });
    // addEventListener alone does not start the message queue in every browser.
    if (typeof navigator.serviceWorker.startMessages === "function") navigator.serviceWorker.startMessages();
  }

  const box = document.getElementById("push-controls");
  if (!box) return;
  const button = document.getElementById("push-toggle");
  const status = document.getElementById("push-status");
  const vapidKey = box.dataset.vapid || "";
  const csrf = box.dataset.csrf || "";
  const say = (text) => { status.textContent = text; };

  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    say(${J(js.pushUnsupported)});
    return;
  }

  function keyBytes(text) {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }

  async function post(path, payload) {
    const response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify(payload),
    });
    if (response.ok) return;
    let message = ${J(js.serverRejected)};
    try { const data = await response.json(); if (data && typeof data.error === "string") message = data.error; } catch (e) { /* keep default */ }
    throw new Error(message);
  }

  async function registration() {
    const reg = await navigator.serviceWorker.register("/inbox/sw.js", { scope: "/inbox/" });
    // The page itself (/inbox) is outside the worker scope (/inbox/), so serviceWorker.ready would never resolve.
    const worker = reg.installing || reg.waiting || reg.active;
    if (worker && worker.state !== "activated") {
      await new Promise((resolve) => {
        const check = () => { if (worker.state === "activated") { worker.removeEventListener("statechange", check); resolve(); } };
        worker.addEventListener("statechange", check);
        check();
      });
    }
    return reg;
  }

  async function current() {
    const reg = await navigator.serviceWorker.getRegistration("/inbox/");
    return reg ? reg.pushManager.getSubscription() : null;
  }

  function render(subscribed) {
    button.hidden = false;
    button.textContent = subscribed ? ${J(js.pushDisable)} : ${J(js.pushEnable)};
    button.dataset.state = subscribed ? "on" : "off";
    say(subscribed ? ${J(js.pushOn)} : "");
  }

  async function enable() {
    const permission = await Notification.requestPermission();
    if (permission === "denied") { say(${J(js.pushBlocked)}); return; }
    if (permission !== "granted") { say(${J(js.pushNotAllowedYet)}); return; }
    const reg = await registration();
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidKey) });
    try {
      await post("/inbox/push/subscribe", sub.toJSON());
    } catch (error) {
      await sub.unsubscribe();
      throw error;
    }
    render(true);
  }

  async function disable() {
    const sub = await current();
    if (sub) {
      await post("/inbox/push/unsubscribe", { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    render(false);
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      if (button.dataset.state === "on") await disable(); else await enable();
    } catch (error) {
      say(${J(js.errorPrefix)} + (error && error.message ? error.message : ${J(js.unknown)}));
    } finally {
      button.disabled = false;
    }
  });

  current().then((sub) => render(!!sub), () => render(false));
})();
`;


/**
 * Voice button client (separate from push.js so it also works when push is not configured).
 * Records with MediaRecorder, posts the audio to /inbox/transcribe, appends the transcript to the
 * item's textarea. Never submits; the owner reviews and sends the normal form.
 */
const voiceScript = (js: ScriptMessages): string => `"use strict";
(function () {
  const blocks = Array.from(document.querySelectorAll(".voice"));
  if (blocks.length === 0) return;
  // Hidden (the markup default) where the browser cannot record.
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function" || typeof MediaRecorder === "undefined") return;

  const MAX_MS = 90000;
  const root = document.documentElement;
  // Tells push.js not to reload the page under a running recording or upload.
  // pf-busy tells push.js the lock changed (a refresh that waited for the recording can run now).
  const setBusy = (on) => {
    if (on) root.dataset.pfBusy = "1"; else delete root.dataset.pfBusy;
    document.dispatchEvent(new Event("pf-busy"));
  };
  const pickType = () => {
    if (typeof MediaRecorder.isTypeSupported !== "function") return "";
    return ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
  };
  // One shared lock for the whole page: taken BEFORE the permission prompt (getUserMedia can stay
  // pending for a long time), so a second button can never start a second recorder meanwhile.
  let locked = false;
  const liveStreams = new Set();
  const buttons = () => document.querySelectorAll(".voice button");
  const lock = () => {
    locked = true;
    setBusy(true);
    for (const b of buttons()) b.disabled = true;
  };
  const unlock = () => {
    locked = false;
    setBusy(false);
    for (const b of buttons()) { b.disabled = false; b.textContent = ${J(js.speak)}; b.dataset.state = "idle"; }
  };

  function setup(block) {
    const button = block.querySelector("button");
    const status = block.querySelector(".voice-status");
    // One shared form holds every question: the text field is the one of this block's own item.
    const item = block.closest("article");
    const field = item && item.querySelector("textarea");
    const csrf = block.dataset.csrf || "";
    if (!button || !status || !field) return;
    const say = (text) => { status.textContent = text; };
    let stopMine = null; // set only while THIS button's recorder is running
    button.hidden = false;

    async function transcribe(blob) {
      const type = (blob.type || "audio/mp4").split(";")[0];
      // Client deadline (upload + server timeout + slack): a stalled request must not keep the page
      // locked forever. Aborting rejects fetch() and a pending response.json() alike.
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 45000);
      try {
        const response = await fetch("/inbox/transcribe", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": type, "X-CSRF-Token": csrf },
          body: blob,
          signal: controller.signal,
        });
        let data = null;
        try { data = await response.json(); } catch (e) {
          if (controller.signal.aborted) throw e;
        }
        if (!response.ok) throw new Error(data && typeof data.error === "string" ? data.error : ${J(js.serverRejected)});
        return data && typeof data.text === "string" ? data.text.trim() : "";
      } catch (error) {
        if (controller.signal.aborted) throw new Error(${J(js.timeout)});
        throw error;
      } finally {
        clearTimeout(deadline);
      }
    }

    async function start() {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (error) {
        say(error && error.name === "NotAllowedError" ? ${J(js.micDenied)} : ${J(js.noMic)});
        unlock();
        return;
      }
      liveStreams.add(stream);
      const releaseStream = () => {
        for (const track of stream.getTracks()) track.stop();
        liveStreams.delete(stream);
      };
      const type = pickType();
      let recorder;
      try {
        recorder = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined);
      } catch (error) {
        releaseStream();
        say(${J(js.recordingUnsupported)});
        unlock();
        return;
      }
      const chunks = [];
      // Everything below belongs to this recorder only (closure variables, no shared state).
      const timer = setTimeout(() => finish(), MAX_MS);
      const finish = () => { if (recorder.state !== "inactive") recorder.stop(); };
      recorder.addEventListener("dataavailable", (event) => { if (event.data && event.data.size > 0) chunks.push(event.data); });
      recorder.addEventListener("stop", async () => {
        clearTimeout(timer);
        releaseStream();
        stopMine = null;
        button.disabled = true;
        button.textContent = ${J(js.speak)};
        say(${J(js.converting)});
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType || type || "audio/mp4" });
          if (blob.size === 0) throw new Error(${J(js.nothingRecorded)});
          const text = await transcribe(blob);
          if (text === "") {
            say(${J(js.noSpeech)});
          } else {
            const old = field.value;
            const joined = old.trim() === "" ? text : old + (/\\s$/.test(old) ? "" : " ") + text;
            field.value = field.maxLength > 0 ? joined.slice(0, field.maxLength) : joined;
            say(${J(js.inserted)});
          }
        } catch (error) {
          say(${J(js.errorPrefix)} + (error && error.message ? error.message : ${J(js.unknown)}));
        } finally {
          unlock();
        }
      });
      stopMine = finish;
      button.disabled = false; // the only enabled button: it ends this recording
      button.textContent = ${J(js.stopRecording)};
      button.dataset.state = "recording";
      say(${J(js.recording)});
      try {
        recorder.start();
      } catch (error) {
        // start() can throw synchronously (e.g. NotSupportedError); no "stop" event follows then,
        // so release everything here or the page stays locked with the microphone open.
        clearTimeout(timer);
        stopMine = null;
        releaseStream();
        say(${J(js.recordingFailed)});
        unlock();
      }
    }

    button.addEventListener("click", async () => {
      if (button.dataset.state === "recording") { if (stopMine) stopMine(); return; }
      if (locked || button.disabled) return;
      lock(); // before any await
      await start();
    });
  }

  blocks.forEach(setup);
  // Leaving the page must not leave the microphone open.
  window.addEventListener("pagehide", () => { for (const stream of liveStreams) for (const track of stream.getTracks()) track.stop(); });
})();
`;

/**
 * Bulk form helper (hidden controls are revealed only here, so they never show without JS):
 * "Accept all suggestions" selects the recommended option of every question that has none selected yet;
 * "Clear selection" clears the radios of one question. Neither submits. The form renders at most as many
 * questions as the server accepts per submit, so selecting suggestions cannot exceed that limit.
 */
const BULK_SCRIPT = `"use strict";
(function () {
  // One form per panel (open, later): a button acts on the questions of its own form only.
  for (const all of document.querySelectorAll("button.take-suggestions")) {
    all.hidden = false;
    all.addEventListener("click", () => {
      const form = all.closest("form");
      if (!form) return;
      for (const item of form.querySelectorAll("article.item")) {
        if (item.querySelector("input[type=radio]:checked")) continue;
        const suggested = item.querySelector("input[type=radio][data-rec]");
        if (suggested) suggested.checked = true;
      }
    });
  }
  for (const clear of document.querySelectorAll("button.clear-choice")) {
    clear.hidden = false;
    clear.addEventListener("click", () => {
      const item = clear.closest("article");
      if (!item) return;
      for (const radio of item.querySelectorAll("input[type=radio]")) radio.checked = false;
    });
  }
  // Keyboard shortcuts, active only while focus is inside a question (WCAG 2.1.4: no page-global
  // character keys): J/K move focus to the next/previous question, 1-9 pick its Nth option.
  const TEXT_INPUT = /^(text|search|email|url|tel|number|password)$/;
  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const t = event.target;
    if (!t || t.nodeType !== 1) return;
    const tag = t.tagName;
    if (tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable || (tag === "INPUT" && TEXT_INPUT.test(t.type || "text"))) return;
    const host = t.closest("article.item");
    if (!host) return;
    const key = event.key.toLowerCase();
    if (key === "j" || key === "k") {
      // Only the questions of the panel in view: hidden panels hold questions too.
      const panel = host.closest("[role=tabpanel]") || document;
      const list = Array.from(panel.querySelectorAll("article.item"));
      const next = list[list.indexOf(host) + (key === "j" ? 1 : -1)];
      if (!next) return;
      host.classList.remove("kb-focus");
      next.classList.add("kb-focus");
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: "nearest" });
      event.preventDefault();
    } else if (/^[1-9]$/.test(key)) {
      const radio = host.querySelectorAll("input[type=radio]")[Number(key) - 1];
      if (!radio) return;
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
      event.preventDefault();
    }
  });
  document.addEventListener("focusout", (event) => {
    const item = event.target && event.target.closest ? event.target.closest("article.item") : null;
    if (item && !item.contains(event.relatedTarget)) item.classList.remove("kb-focus");
  });
})();
`;

// ---------------------------------------------------------------- generated icon (no binary asset in the repo)

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function deflate(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate")); // zlib container, as PNG requires
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const iconCache = new Map<number, Promise<Uint8Array>>();

/** Solid blue square with a white "inbox tray" block; RGB, 8 bit. Compresses to a few hundred bytes. */
function buildIcon(size: number): Promise<Uint8Array> {
  let cached = iconCache.get(size);
  if (!cached) {
    cached = (async () => {
      const stride = size * 3 + 1;
      const raw = new Uint8Array(stride * size);
      const lo = Math.floor(size * 0.28);
      const hi = Math.ceil(size * 0.72);
      for (let y = 0; y < size; y++) {
        raw[y * stride] = 0; // filter: none
        for (let x = 0; x < size; x++) {
          const inside = x >= lo && x < hi && y >= lo && y < hi;
          const o = y * stride + 1 + x * 3;
          raw[o] = inside ? 255 : 0x1f;
          raw[o + 1] = inside ? 255 : 0x5f;
          raw[o + 2] = inside ? 255 : 0x8b;
        }
      }
      const header = new Uint8Array(13);
      const view = new DataView(header.buffer);
      view.setUint32(0, size);
      view.setUint32(4, size);
      header[8] = 8; // bit depth
      header[9] = 2; // colour type: RGB
      const parts = [
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk("IHDR", header),
        pngChunk("IDAT", await deflate(raw)),
        pngChunk("IEND", new Uint8Array(0)),
      ];
      const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let offset = 0;
      for (const part of parts) {
        png.set(part, offset);
        offset += part.length;
      }
      return png;
    })();
    iconCache.set(size, cached);
  }
  return cached;
}

// ---------------------------------------------------------------- routes

function methodNotAllowed(allow: string): Response {
  const headers = securityHeaders(null);
  headers.set("Allow", allow);
  return new Response("Method Not Allowed", { status: 405, headers });
}

/** Public assets (manifest, icons): no Access check, strict security headers, long cache. */
export async function handlePublicPwa(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
  if (path === "/app/manifest.webmanifest") {
    // Language-dependent (UI_LANG): revalidate on every fetch so a language switch shows up at once;
    // the page also links it with ?lang= so caches keyed on the old URL are bypassed.
    return assetResponse(manifest(langOf(env)), "application/manifest+json; charset=utf-8", "public, no-cache");
  }
  const size = ICON_SIZES.find((s) => path === `/app/icon-${s}.png`);
  if (size) return assetResponse(await buildIcon(size), "image/png", "public, max-age=604800");
  return json(404, { error: messagesOf(env).notFound });
}

/** Caller has already verified Access. */
export async function handlePwa(request: Request, env: Env, path: string): Promise<Response> {
  if (path === "/inbox/push/subscribe" || path === "/inbox/push/unsubscribe") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return path.endsWith("/subscribe") ? postSubscribe(request, env) : postUnsubscribe(request, env);
  }
  if (path === "/inbox/transcribe") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return postTranscribe(request, env);
  }
  if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
  const js = messagesOf(env).js;
  // Per-language source, served no-store (assetResponse default): a language switch takes effect immediately.
  switch (path) {
    case "/inbox/sw.js":
      return assetResponse(serviceWorker(js), "text/javascript; charset=utf-8");
    case "/inbox/push.js":
      return assetResponse(pushScript(js), "text/javascript; charset=utf-8");
    case "/inbox/voice.js":
      return assetResponse(voiceScript(js), "text/javascript; charset=utf-8");
    case "/inbox/bulk.js":
      return assetResponse(BULK_SCRIPT, "text/javascript; charset=utf-8");
    case "/inbox/version":
      return assetResponse(JSON.stringify({ v: await dashboardVersion(env) }), "application/json; charset=utf-8");
  }
  return json(404, { error: messagesOf(env).notFound });
}

type JsonBody = { ok: true; value: Record<string, unknown> } | { ok: false; response: Response };

async function readJsonBody(request: Request, env: Env): Promise<JsonBody> {
  const m = messagesOf(env);
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") return { ok: false, response: json(415, { error: m.invalidRequest }) };
  // CSRF: strict Origin check plus the double-submit token, which fetch() sends as a header.
  if (checkCsrf(request, env, request.headers.get("X-CSRF-Token"))) {
    return { ok: false, response: json(403, { error: m.csrfReload }) };
  }
  const body = await readBoundedText(request, MAX_SUBSCRIBE_BODY);
  if (!body.ok) return { ok: false, response: json(body.status === 413 ? 413 : 400, { error: m.invalidRequest }) };
  try {
    const value: unknown = JSON.parse(body.text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return { ok: true, value: value as Record<string, unknown> };
  } catch {
    /* fall through */
  }
  return { ok: false, response: json(400, { error: m.invalidRequest }) };
}

async function postSubscribe(request: Request, env: Env): Promise<Response> {
  const m = messagesOf(env);
  if (!parseVapid(env)) return json(503, { error: m.pushNotAvailable });
  const parsed = await readJsonBody(request, env);
  if (!parsed.ok) return parsed.response;
  const { endpoint, keys } = parsed.value;
  const k = typeof keys === "object" && keys !== null && !Array.isArray(keys) ? (keys as Record<string, unknown>) : {};
  if (!isAllowedPushEndpoint(endpoint)) return json(400, { error: m.pushServiceUnsupported });
  if (!decodeP256dh(k.p256dh) || !decodeAuthSecret(k.auth)) return json(400, { error: m.subscriptionKeysInvalid });
  const result = await saveSubscription(env.DB, { endpoint, p256dh: k.p256dh as string, auth: k.auth as string });
  if (!result.ok) {
    return json(409, { error: m.deviceLimit(MAX_SUBSCRIPTIONS) });
  }
  return json(200, { ok: true });
}

async function postUnsubscribe(request: Request, env: Env): Promise<Response> {
  const m = messagesOf(env);
  const parsed = await readJsonBody(request, env);
  if (!parsed.ok) return parsed.response;
  const { endpoint } = parsed.value;
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 1000) {
    return json(400, { error: m.invalidRequest });
  }
  await deleteSubscription(env.DB, endpoint);
  return json(200, { ok: true });
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Voice answer: raw audio in, transcript out. Same protection as the push routes (Access verified by
 * the caller, Origin + double-submit token). Neither audio nor transcript is stored or logged.
 */
async function postTranscribe(request: Request, env: Env): Promise<Response> {
  const lang = langOf(env);
  const m = messagesFor(lang);
  if (!env.AI) return json(503, { error: m.voiceNotConfigured });
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!/^audio\/[a-z0-9.+-]+$/.test(type)) return json(415, { error: m.audioOnly });
  if (checkCsrf(request, env, request.headers.get("X-CSRF-Token"))) {
    return json(403, { error: m.csrfReload });
  }
  const audio = await readBoundedBytes(request, MAX_AUDIO_BYTES);
  if (!audio.ok) return json(audio.status, { error: audio.status === 413 ? m.recordingTooLong : m.invalidRequest });
  if (audio.bytes.length === 0) return json(400, { error: m.nothingRecordedServer });

  // One atomic statement: counts this request and refuses it once the day's budget is used up.
  // Only the date and a counter are stored, never audio or text.
  const day = new Date().toISOString().slice(0, 10);
  const slot = await env.DB.prepare(
    "INSERT INTO voice_usage(day, count) VALUES(?1, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1 WHERE voice_usage.count < ?2 RETURNING count",
  )
    .bind(day, MAX_VOICE_PER_DAY)
    .first<{ count: number }>();
  if (!slot) return json(429, { error: m.voiceDailyLimit });
  await env.DB.prepare("DELETE FROM voice_usage WHERE day < date(?1, '-30 days')").bind(day).run();

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // No cancellation: Workers AI run() options offer no AbortSignal, so a timed-out call finishes unobserved.
    const run = env.AI.run(WHISPER_MODEL, { audio: toBase64(audio.bytes), language: lang } as never) as Promise<unknown>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), TRANSCRIBE_TIMEOUT_MS);
    });
    const result = await Promise.race([run, timeout]);
    const text = typeof (result as { text?: unknown } | null)?.text === "string" ? (result as { text: string }).text.trim() : "";
    return json(200, { text });
  } catch (error) {
    const timedOut = error instanceof Error && error.message === "timeout";
    console.warn(`transcribe failed: ${timedOut ? "timeout" : "model error"}`); // never the audio or any text
    return timedOut
      ? json(504, { error: m.transcribeTimeout })
      : json(502, { error: m.transcribeFailed });
  } finally {
    clearTimeout(timer);
  }
}
