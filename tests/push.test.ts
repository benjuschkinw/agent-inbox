import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import { BRAND_COLORS } from "../src/brand-icons";
import { parseVapid } from "../src/config";
import { MAX_SUBSCRIPTIONS, encryptPayload, isAllowedPushEndpoint, vapidAuthorization } from "../src/push";
import { ICON_VERSION } from "../src/pwa";
import type { Env as AppEnv } from "../src/env";
import { base64urlDecode, base64urlEncode } from "../src/util";
import {
  ORIGIN,
  call,
  cookieHeader,
  cookiePairs,
  installFetchMock,
  makeStaticToken,
  ownerHeaders,
  pushRequests,
  pushState,
  staticEnv,
  tool,
} from "./helpers";

const enc = new TextEncoder();
const b64 = (text: string) => base64urlDecode(text.replace(/\s+/g, ""));

beforeAll(() => {
  installFetchMock();
});

// ---------------------------------------------------------------- crypto

describe("RFC 8291 encryption (Appendix A test vector)", () => {
  it("produces the exact body of the RFC example", async () => {
    const body = await encryptPayload(
      b64("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
      b64("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
      b64("BTBZMqHH6r4Tts7J_aSIgg"),
      {
        senderKey: {
          publicKey: b64("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"),
          privateD: b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
        },
        salt: b64("DGv6ra1nlYgDCS1FRnbzlw"),
      },
    );
    // Section 5 / Appendix A: 86-octet header + ciphertext.
    // The two parts are separate base64url strings in the RFC (86 octets is not a multiple of 3), so join the bytes.
    const header = b64("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
    const ciphertext = b64("8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ");
    expect(header.length).toBe(86);
    expect([...body]).toEqual([...header, ...ciphertext]);
  });
});

async function makeVapid() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return {
    pair,
    env: {
      VAPID_PUBLIC_KEY: base64urlEncode(raw),
      VAPID_PRIVATE_KEY: jwk.d!,
      VAPID_SUBJECT: "mailto:owner@example.com",
    },
  };
}

describe("VAPID (RFC 8292)", () => {
  it("builds an ES256 JWT that verifies with the public key", async () => {
    const vapid = await makeVapid();
    const config = parseVapid(vapid.env)!;
    expect(config).not.toBeNull();
    const now = Math.floor(Date.now() / 1000);
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", config, now);
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)!;
    expect(match).not.toBeNull();
    const [, h, p, sig, k] = match as unknown as string[];
    expect(k).toBe(config.publicKey);
    expect(JSON.parse(new TextDecoder().decode(base64urlDecode(h!)))).toEqual({ typ: "JWT", alg: "ES256" });
    const claims = JSON.parse(new TextDecoder().decode(base64urlDecode(p!)));
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.sub).toBe("mailto:owner@example.com");
    expect(claims.exp).toBeGreaterThan(now);
    expect(claims.exp).toBeLessThanOrEqual(now + 12 * 3600);
    const signature = base64urlDecode(sig!);
    expect(signature.length).toBe(64);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, vapid.pair.publicKey, signature, enc.encode(`${h}.${p}`));
    expect(ok).toBe(true);
  });

  it("is disabled for missing or malformed configuration", async () => {
    const good = (await makeVapid()).env;
    expect(parseVapid({})).toBeNull();
    expect(parseVapid({ ...good, VAPID_SUBJECT: "ftp://x" })).toBeNull();
    expect(parseVapid({ ...good, VAPID_SUBJECT: "http://example.com" })).toBeNull();
    expect(parseVapid({ ...good, VAPID_PRIVATE_KEY: "short" })).toBeNull();
    expect(parseVapid({ ...good, VAPID_PUBLIC_KEY: base64urlEncode(new Uint8Array(65)) })).toBeNull(); // not 0x04
    expect(parseVapid({ ...good, VAPID_SUBJECT: "https://example.com/contact" })).not.toBeNull();
  });
});

// ---------------------------------------------------------------- endpoint allowlist

describe("push endpoint allowlist (SSRF)", () => {
  it("accepts known push services only", () => {
    for (const ok of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QAbc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://api.push.apple.com/3/device/abc",
    ]) {
      expect(isAllowedPushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.com/x",
      "https://evilfcm.googleapis.com.evil.com/x",
      "https://notify.windows.com/x",
      "https://evil.com/fcm.googleapis.com",
      "https://fcm.googleapis.com@evil.com/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://169.254.169.254/latest/meta-data",
      "https://xpush.apple.com/x",
      "javascript:alert(1)",
      "not a url",
      "",
      42,
      null,
    ]) {
      expect(isAllowedPushEndpoint(bad), String(bad)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------- routes

async function makeUa() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, p256dh: base64urlEncode(raw), authSecret: auth, auth: base64urlEncode(auth), raw };
}

async function subscriptionBody(endpoint: string) {
  const ua = await makeUa();
  return { ua, body: { endpoint, keys: { p256dh: ua.p256dh, auth: ua.auth } } };
}

interface PushSession {
  csrf: string;
  cookies: Record<string, string>;
  html: string;
  response: Response;
  env: Record<string, unknown>;
}

async function pushSession(vapidEnv: Record<string, unknown>): Promise<PushSession> {
  const response = await call("/inbox", { headers: await ownerHeaders() }, vapidEnv);
  const html = await response.text();
  const csrf = /data-csrf="([^"]+)"/.exec(html)?.[1] ?? "";
  return { csrf, cookies: cookiePairs(response), html, response, env: vapidEnv };
}

function postJson(
  path: string,
  s: PushSession,
  body: unknown,
  overrides: { origin?: string | null; csrf?: string | null; access?: boolean; type?: string; raw?: string } = {},
) {
  return ownerHeaders().then((owner) => {
    const headers: Record<string, string> = {
      "Content-Type": overrides.type ?? "application/json",
      Cookie: cookieHeader(s.cookies),
      ...(overrides.access === false ? {} : owner),
    };
    if (overrides.origin !== null) headers.Origin = overrides.origin ?? ORIGIN;
    if (overrides.csrf !== null) headers["X-CSRF-Token"] = overrides.csrf ?? s.csrf;
    return call(path, { method: "POST", headers, body: overrides.raw ?? JSON.stringify(body) }, s.env);
  });
}

const FCM = "https://fcm.googleapis.com/fcm/send/";

async function count(): Promise<number> {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first<{ n: number }>())!.n;
}

let vapidEnv: Record<string, unknown>;
beforeAll(async () => {
  vapidEnv = (await makeVapid()).env;
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM push_subscriptions").run();
  pushRequests.length = 0;
  pushState.responder = () => new Response(null, { status: 201 });
});

describe("subscribe / unsubscribe routes", () => {
  it("subscribes, is idempotent per endpoint, and unsubscribes", async () => {
    const s = await pushSession(vapidEnv);
    const { body } = await subscriptionBody(`${FCM}one`);
    expect((await postJson("/inbox/push/subscribe", s, body)).status).toBe(200);
    expect((await postJson("/inbox/push/subscribe", s, body)).status).toBe(200);
    expect(await count()).toBe(1);
    expect((await postJson("/inbox/push/unsubscribe", s, { endpoint: `${FCM}one` })).status).toBe(200);
    expect(await count()).toBe(0);
  });

  it("requires Cloudflare Access (401 without a JWT)", async () => {
    const s = await pushSession(vapidEnv);
    const { body } = await subscriptionBody(`${FCM}x`);
    expect((await postJson("/inbox/push/subscribe", s, body, { access: false })).status).toBe(401);
    expect((await postJson("/inbox/push/unsubscribe", s, { endpoint: `${FCM}x` }, { access: false })).status).toBe(401);
    for (const path of ["/inbox/sw.js", "/inbox/push.js"]) {
      expect((await call(path, {}, vapidEnv)).status, path).toBe(401);
    }
    expect(await count()).toBe(0);
  });

  it("requires the CSRF Origin and token", async () => {
    const s = await pushSession(vapidEnv);
    expect(s.csrf).not.toBe("");
    const { body } = await subscriptionBody(`${FCM}csrf`);
    for (const origin of [null, "https://evil.example", `${ORIGIN}.evil.example`]) {
      expect((await postJson("/inbox/push/subscribe", s, body, { origin })).status, String(origin)).toBe(403);
    }
    expect((await postJson("/inbox/push/subscribe", s, body, { csrf: null })).status).toBe(403);
    expect((await postJson("/inbox/push/subscribe", s, body, { csrf: "A".repeat(43) })).status).toBe(403);
    expect((await postJson("/inbox/push/unsubscribe", s, { endpoint: `${FCM}csrf` }, { csrf: null })).status).toBe(403);
    expect(await count()).toBe(0);
  });

  it("rejects endpoints outside the allowlist and malformed keys", async () => {
    const s = await pushSession(vapidEnv);
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/a",
      "https://fcm.googleapis.com.evil.com/fcm/send/a",
      "https://127.0.0.1/x",
      "https://example.com/x",
    ]) {
      const { body } = await subscriptionBody(endpoint);
      expect((await postJson("/inbox/push/subscribe", s, body)).status, endpoint).toBe(400);
    }
    const { ua } = await subscriptionBody(`${FCM}k`);
    const good = { endpoint: `${FCM}k`, keys: { p256dh: ua.p256dh, auth: ua.auth } };
    expect((await postJson("/inbox/push/subscribe", s, { ...good, keys: { ...good.keys, auth: base64urlEncode(new Uint8Array(15)) } })).status).toBe(400);
    expect((await postJson("/inbox/push/subscribe", s, { ...good, keys: { ...good.keys, p256dh: base64urlEncode(new Uint8Array(64)) } })).status).toBe(400);
    expect((await postJson("/inbox/push/subscribe", s, { ...good, keys: { ...good.keys, p256dh: base64urlEncode(new Uint8Array(65)) } })).status).toBe(400);
    expect((await postJson("/inbox/push/subscribe", s, { endpoint: good.endpoint })).status).toBe(400);
    expect((await postJson("/inbox/push/subscribe", s, null, { raw: "[1]" })).status).toBe(400);
    expect((await postJson("/inbox/push/subscribe", s, null, { raw: "{nope" })).status).toBe(400);
    expect((await postJson("/inbox/push/subscribe", s, null, { type: "text/plain", raw: JSON.stringify(good) })).status).toBe(415);
    expect((await postJson("/inbox/push/subscribe", s, { ...good, pad: "x".repeat(5000) })).status).toBe(413);
    expect(await count()).toBe(0);
  });

  it("caps subscriptions with a German message, but still updates existing ones", async () => {
    const s = await pushSession(vapidEnv);
    for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
      const { body } = await subscriptionBody(`${FCM}cap${i}`);
      expect((await postJson("/inbox/push/subscribe", s, body)).status).toBe(200);
    }
    const extra = await postJson("/inbox/push/subscribe", s, (await subscriptionBody(`${FCM}extra`)).body);
    expect(extra.status).toBe(409);
    expect(((await extra.json()) as { error: string }).error).toContain("bereits 10 Geräte");
    expect((await postJson("/inbox/push/subscribe", s, (await subscriptionBody(`${FCM}cap0`)).body)).status).toBe(200);
    expect(await count()).toBe(MAX_SUBSCRIPTIONS);
  });

  it("refuses to subscribe while push is not configured", async () => {
    const s = await pushSession(vapidEnv);
    const { body } = await subscriptionBody(`${FCM}nc`);
    const response = await postJson("/inbox/push/subscribe", { ...s, env: {} }, body);
    expect(response.status).toBe(503);
  });
});

// ---------------------------------------------------------------- inbox page + assets

describe("inbox page and PWA assets", () => {
  it("shows the controls, manifest links and a minimal CSP when push is configured", async () => {
    const s = await pushSession(vapidEnv);
    expect(s.html).toContain('id="push-toggle"');
    expect(s.html).toContain(`data-vapid="${vapidEnv.VAPID_PUBLIC_KEY}"`);
    expect(s.html).toContain('<script src="/inbox/push.js" defer></script>');
    expect(s.html).toContain(">Aktualisieren</a>");
    expect(s.html).toContain('rel="manifest"');
    expect(s.html).toContain('<link rel="apple-touch-icon" href="/app/apple-touch-icon.png">');
    expect(s.html).toContain('<link rel="icon" href="/app/favicon.svg" type="image/svg+xml">');
    expect(s.html).toContain('<link rel="icon" href="/app/favicon-32.png" sizes="32x32" type="image/png">');
    expect(s.html).not.toMatch(/<script(?![^>]*\bsrc=)/); // no inline scripts
    const csp = s.response.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("img-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
  });

  it("says push is not configured, but still loads the script that refreshes the page", async () => {
    const s = await pushSession({});
    expect(s.html).toContain("nicht eingerichtet");
    expect(s.html).toContain('<script src="/inbox/push.js" defer></script>'); // returning to the app still refreshes
    expect(s.html).not.toContain('id="push-toggle"');
  });

  it("serves manifest and icons publicly (no Access JWT), with strict headers (manifest revalidated, icons long-cached)", async () => {
    const manifest = await call("/app/manifest.webmanifest");
    expect(manifest.headers.get("Cache-Control")).toBe("public, no-cache");
    expect(manifest.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(manifest.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect((await manifest.json() as any).scope).toBe("/inbox");
    for (const path of ["/app/apple-touch-icon.png", "/app/icon-192.png", "/app/icon-512.png", "/app/icon-maskable-512.png", "/app/favicon-32.png", "/app/favicon.svg", "/app/favicon.ico", "/favicon.ico"]) {
      const icon = await call(path);
      expect(icon.status, path).toBe(200);
      expect(icon.headers.get("Cache-Control")).toContain("max-age=604800");
      expect(icon.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
    expect((await call("/app/icon-180.png")).status).toBe(404); // replaced by /app/apple-touch-icon.png
    expect((await call("/app/nope")).status).toBe(404);
    expect((await call("/app/manifest.webmanifest", { method: "POST" })).status).toBe(405);
    // The old protected locations are gone.
    expect((await call("/inbox/manifest.webmanifest", { headers: await ownerHeaders() })).status).toBe(404);
  });

  it("serves service worker, script, manifest and a valid PNG icon", async () => {
    const manifest = await call("/app/manifest.webmanifest");
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("Content-Type")).toContain("application/manifest+json");
    expect(await manifest.json()).toMatchObject({
      name: "Agent-Postfach",
      start_url: "/inbox",
      scope: "/inbox",
      display: "standalone",
    });
    for (const path of ["/inbox/sw.js", "/inbox/push.js"]) {
      const response = await call(path, { headers: await ownerHeaders() });
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toContain("text/javascript");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      const source = await response.text();
      // Found live: tapping a notification only changed the #fragment of an open inbox and the
      // reopened home-screen app kept its old list, so a new question stayed invisible.
      if (path === "/inbox/sw.js") {
        expect(source).toContain('client.postMessage({ type: "pf-open"'); // the page decides, never over a draft
      } else {
        expect(source).toContain('addEventListener("visibilitychange"');
        expect(source).toContain('location.replace("/inbox?t="'); // real load, not a fragment jump
        expect(source).toContain("if (!saveDraft()) {"); // a started answer is stored, not lost
      }
    }
    // PNG: signature, IHDR size, colour type (2 = RGB, opaque; 6 = RGBA). iOS shows transparency in a
    // home-screen icon as black, so the apple-touch-icon and the maskable icon must be opaque.
    const pngs: [string, number, number][] = [
      ["/app/apple-touch-icon.png", 180, 2],
      ["/app/icon-maskable-512.png", 512, 2],
      ["/app/icon-192.png", 192, 6],
      ["/app/icon-512.png", 512, 6],
      ["/app/favicon-32.png", 32, 6],
    ];
    for (const [path, size, colourType] of pngs) {
      const icon = await call(path);
      expect(icon.headers.get("Content-Type")).toBe("image/png");
      const bytes = new Uint8Array(await icon.arrayBuffer());
      expect([...bytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const view = new DataView(bytes.buffer);
      expect(view.getUint32(16), path).toBe(size); // IHDR width
      expect(view.getUint32(20), path).toBe(size); // IHDR height
      expect(bytes[25], path).toBe(colourType);
      expect(bytes.length).toBeLessThan(40_000);
    }
    const svg = await call("/app/favicon.svg");
    expect(svg.headers.get("Content-Type")).toBe("image/svg+xml");
    const svgText = await svg.text();
    expect(svgText).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svgText).not.toMatch(/<script|href=|on[a-z]+=/i); // served from our origin: nothing active in it
    for (const path of ["/app/favicon.ico", "/favicon.ico"]) {
      const ico = await call(path);
      expect(ico.headers.get("Content-Type")).toBe("image/x-icon");
      expect([...new Uint8Array(await ico.arrayBuffer()).slice(0, 4)]).toEqual([0, 0, 1, 0]); // ICONDIR, type 1 = icon
    }
    const m = (await (await call("/app/manifest.webmanifest")).json()) as { icons: { src: string; purpose: string }[]; theme_color: string; background_color: string };
    // Every icon URL carries the cache-busting ?v=, and the route itself ignores the query.
    expect(m.icons).toContainEqual(expect.objectContaining({ src: `/app/icon-maskable-512.png?v=${ICON_VERSION}`, sizes: "512x512", purpose: "maskable" }));
    expect(m.icons).toContainEqual(expect.objectContaining({ src: `/app/icon-192.png?v=${ICON_VERSION}`, sizes: "192x192", purpose: "any" }));
    expect(m.icons.every((i) => i.src.endsWith(`?v=${ICON_VERSION}`))).toBe(true);
    const versioned = await call(`/app/icon-192.png?v=${ICON_VERSION}`);
    expect(versioned.status).toBe(200);
    expect(versioned.headers.get("Content-Type")).toBe("image/png");
    expect(m.theme_color).toBe(BRAND_COLORS.bg);
    expect(m.background_color).toBe(BRAND_COLORS.bg);
    expect((await call("/inbox/nope.js", { headers: await ownerHeaders() })).status).toBe(404);
  });

  it("anchors every open item so a notification can link to it", async () => {
    const t = await makeStaticToken();
    const created = await tool(t.token, "ask", { question: "Anker?", context: "c" }, staticEnv(t));
    const s = await pushSession(vapidEnv);
    expect(s.html).toContain(`<article class="item" id="item-${created.data.id}" tabindex="-1">`);
  });
});

// ---------------------------------------------------------------- sending from ask

async function decryptBody(body: Uint8Array, ua: Awaited<ReturnType<typeof makeUa>>): Promise<string> {
  const salt = body.slice(0, 16);
  const idLen = body[20]!;
  const asPublic = body.slice(21, 21 + idLen);
  const ciphertext = body.slice(21 + idLen);
  const jwk = (await crypto.subtle.exportKey("jwk", ua.pair.privateKey)) as JsonWebKey;
  const priv = await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const asKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: base64urlEncode(asPublic.slice(1, 33)), y: base64urlEncode(asPublic.slice(33)), ext: true },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey } as any, priv, 256));
  const hk = async (s: Uint8Array, ikm: Uint8Array, info: Uint8Array, n: number) =>
    new Uint8Array(
      await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: s, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), n * 8),
    );
  const keyInfo = new Uint8Array([...enc.encode("WebPush: info\0"), ...ua.raw, ...asPublic]);
  const ikm = await hk(ua.authSecret, ecdh, keyInfo, 32);
  const cek = await hk(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hk(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext));
  expect(plain[plain.length - 1]).toBe(2);
  return new TextDecoder().decode(plain.slice(0, -1));
}

async function subscribeDirect(endpoint: string) {
  const { ua, body } = await subscriptionBody(endpoint);
  await env.DB.prepare("INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?1, ?2, ?3, ?4)")
    .bind(endpoint, body.keys.p256dh, body.keys.auth, Date.now())
    .run();
  return ua;
}

describe("push on ask", () => {
  const ask = async (question = "Soll ich v2 deployen? (geheim)") => {
    const t = await makeStaticToken();
    const args = { question, context: "Kontext" };
    const first = await tool(t.token, "ask", args, { ...staticEnv(t), ...vapidEnv });
    return { t, args, first };
  };

  it("sends exactly one push per subscription for a new item, with headers and a text-free payload", async () => {
    const ua1 = await subscribeDirect(`${FCM}a`);
    await subscribeDirect(`${FCM}b`);
    const { t, first } = await ask();
    expect(first.data.deduplicated).toBe(false);
    expect(pushRequests.map((r) => r.url).sort()).toEqual([`${FCM}a`, `${FCM}b`]);

    const request = pushRequests.find((r) => r.url === `${FCM}a`)!;
    const headers = new Headers(request.init.headers);
    expect(request.init.method).toBe("POST");
    expect(headers.get("Content-Encoding")).toBe("aes128gcm");
    expect(headers.get("TTL")).toBe("86400");
    expect(headers.get("Urgency")).toBe("high");
    expect(headers.get("Authorization")).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    expect(request.init.redirect).toBe("manual");
    expect(request.init.signal).toBeDefined();

    const plain = JSON.parse(await decryptBody(request.init.body as Uint8Array, ua1));
    expect(plain).toEqual({ title: `${t.label} fragt dich`, body: "Tippen zum Antworten.", url: `/inbox#item-${first.data.id}` });
    expect(JSON.stringify(plain)).not.toContain("deployen");
  });

  it("titles an urgent question 'Dringend: <label> fragt dich' and still carries no question text, tag or reason", async () => {
    const ua = await subscribeDirect(`${FCM}urgent`);
    const t = await makeStaticToken();
    const created = await tool(
      t.token,
      "ask",
      { question: "Geheime Frage", context: "Kontext", urgent: true, tag: "Geheim-Tag", why: "Geheim-Warum", recommendation: "r", recommendation_reason: "Geheim-Grund" },
      { ...staticEnv(t), ...vapidEnv },
    );
    expect(created.isError).toBe(false);
    const request = pushRequests.find((r) => r.url === `${FCM}urgent`)!;
    const plain = JSON.parse(await decryptBody(request.init.body as Uint8Array, ua));
    expect(plain).toEqual({ title: `Dringend: ${t.label} fragt dich`, body: "Tippen zum Antworten.", url: `/inbox#item-${created.data.id}` });
    expect(JSON.stringify(plain)).not.toMatch(/Geheim/);
  });

  it("stays silent for an idempotent replay, and when push is not configured", async () => {
    await subscribeDirect(`${FCM}replay`);
    const { t, args, first } = await ask();
    expect(pushRequests.length).toBe(1);
    const again = await tool(t.token, "ask", args, { ...staticEnv(t), ...vapidEnv });
    expect(again.data.id).toBe(first.data.id);
    expect(again.data.deduplicated).toBe(true);
    expect(pushRequests.length).toBe(1);

    const t2 = await makeStaticToken();
    await tool(t2.token, "ask", { question: "ohne vapid", context: "c" }, staticEnv(t2));
    expect(pushRequests.length).toBe(1);
  });

  it("removes a subscription the push service reports as gone (410, 404) but keeps it on 500", async () => {
    await subscribeDirect(`${FCM}gone`);
    await subscribeDirect(`${FCM}missing`);
    await subscribeDirect(`${FCM}flaky`);
    pushState.responder = (url) => new Response(null, { status: url.endsWith("gone") ? 410 : url.endsWith("missing") ? 404 : 500 });
    const { first } = await ask();
    expect(first.isError).toBe(false);
    const left = (await env.DB.prepare("SELECT endpoint FROM push_subscriptions").all<{ endpoint: string }>()).results.map((r) => r.endpoint);
    expect(left).toEqual([`${FCM}flaky`]);
  });

  it("does not let push failures affect the ask result", async () => {
    await subscribeDirect(`${FCM}boom`);
    pushState.responder = () => {
      throw new Error("network down");
    };
    const { first } = await ask("Fehlertest");
    expect(first.isError).toBe(false);
    expect(first.data.status).toBe("open");
    expect(await count()).toBe(1);
    const row = await env.DB.prepare("SELECT status FROM items WHERE id = ?1").bind(first.data.id).first<{ status: string }>();
    expect(row?.status).toBe("open");
  });

  it("never fetches a stored endpoint that is not allowlisted", async () => {
    await env.DB.prepare("INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES ('https://evil.example/x', 'a', 'b', 1)").run();
    await ask("ssrf");
    expect(pushRequests.length).toBe(0);
    expect(await count()).toBe(0);
  });
});

// ---------------------------------------------------------------- daily reminder (cron)

describe("daily reminder push", () => {
  /** 08:00 Europe/Berlin: 07:00 UTC in winter (CET), 06:00 UTC in summer (CEST). */
  const WINTER_8 = Date.UTC(2026, 11, 11, 7, 0, 0);
  const SUMMER_8 = Date.UTC(2026, 6, 11, 6, 0, 0);
  /** 08:00 Berlin before any item of this file exists, so nothing has waited yet. */
  const EARLY_8 = Date.UTC(2026, 0, 8, 7, 0, 0);

  async function waiting(question: string, createdAt: number): Promise<void> {
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO items (id, connection_id, label, question, context, fingerprint, status, created_at)
       VALUES (?1, 'static-reminder', 'reminder', ?2, 'c', ?1, 'open', ?3)`,
    )
      .bind(id, question, createdAt)
      .run();
  }

  async function runCron(cron: string, scheduledTime: number): Promise<void> {
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ cron, scheduledTime }), { ...env, ...vapidEnv } as unknown as AppEnv, ctx);
    await waitOnExecutionContext(ctx);
  }

  it("sends one push at 08:00 Berlin in winter and in summer, and never an hour off", async () => {
    const ua = await subscribeDirect(`${FCM}reminder`);
    await waiting("GEHEIM Winterfrage", WINTER_8 - 30 * 3_600_000);
    await waiting("GEHEIM Sommerfrage", SUMMER_8 - 30 * 3_600_000);

    await runCron("0 7 * * *", WINTER_8);
    expect(pushRequests.length).toBe(1);
    const plain = JSON.parse(await decryptBody(pushRequests[0]!.init.body as Uint8Array, ua));
    expect(plain.url).toBe("/inbox");
    expect(plain.title).toMatch(/^\d+ Fragen warten auf dich$/);
    expect(plain.body).toMatch(/^Älteste seit (\w{2}\.|\d{2}\.\d{2}\.) · Tippen zum Antworten\.$/);
    expect(JSON.stringify(plain)).not.toMatch(/GEHEIM/);

    // The other cron of the same winter day runs at 06:00 UTC, which is 07:00 in Berlin: no second push.
    await runCron("0 6 * * *", WINTER_8 - 3_600_000);
    expect(pushRequests.length).toBe(1);
    // Summer: 06:00 UTC is the one that is 08:00 in Berlin, 07:00 UTC is already 09:00.
    await runCron("0 7 * * *", SUMMER_8 + 3_600_000);
    expect(pushRequests.length).toBe(1);
    await runCron("0 6 * * *", SUMMER_8);
    expect(pushRequests.length).toBe(2);
  });

  it("sends only once per Berlin day even if the same cron is delivered twice", async () => {
    // A week after the day the test above already claimed, still winter (08:00 Berlin = 07:00 UTC).
    const day = WINTER_8 + 7 * 24 * 3_600_000;
    await subscribeDirect(`${FCM}twice`);
    await waiting("wartet", day - 30 * 3_600_000);
    await runCron("0 7 * * *", day);
    expect(pushRequests.length).toBe(1);
    await runCron("0 7 * * *", day + 1000);
    expect(pushRequests.length).toBe(1);
    // The next Berlin day is a new claim.
    await runCron("0 7 * * *", day + 24 * 3_600_000);
    expect(pushRequests.length).toBe(2);
  });

  it("stays silent when nothing has waited long enough, and the retention cron never pushes", async () => {
    await subscribeDirect(`${FCM}quiet`);
    await waiting("neu", EARLY_8 - 3_600_000);
    await runCron("0 7 * * *", EARLY_8);
    expect(pushRequests.length).toBe(0);
    await runCron("17 3 * * *", WINTER_8);
    expect(pushRequests.length).toBe(0);
  });
});
