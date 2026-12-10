import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import worker from "../src/index";
import type { Env as AppEnv } from "../src/env";
import { base64urlEncode, sha256Hex } from "../src/util";

export const ORIGIN = "https://postfach.test";
export const TEAM = "test-team.cloudflareaccess.com";
export const AUD = "test-audience-tag";
export const OWNER = "owner@example.com";
const KID = "test-kid-1";

const enc = new TextEncoder();

// ---------------------------------------------------------------- Access JWT + injected test JWKS

interface TestKey {
  privateKey: CryptoKey;
  jwk: JsonWebKey;
}

async function makeKey(): Promise<TestKey> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  return { privateKey: pair.privateKey, jwk: (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey };
}

export const trustedKey = await makeKey();
export const foreignKey = await makeKey();

const b64json = (value: unknown) => base64urlEncode(enc.encode(JSON.stringify(value)));

export async function signJwt(
  claims: Record<string, unknown> = {},
  options: { key?: TestKey; kid?: string; alg?: string; header?: Record<string, unknown> } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: options.alg ?? "RS256", kid: options.kid ?? KID, typ: "JWT", ...options.header };
  const payload = {
    iss: `https://${TEAM}`,
    aud: [AUD],
    email: OWNER,
    iat: now,
    nbf: now - 5,
    exp: now + 600,
    ...claims,
  };
  const signingInput = `${b64json(header)}.${b64json(payload)}`;
  const key = options.key ?? trustedKey;
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, enc.encode(signingInput)));
  return `${signingInput}.${base64urlEncode(signature)}`;
}

const realFetch = globalThis.fetch.bind(globalThis);
export const cimdDocuments = new Map<string, unknown>();
/** Per-domain JWKS behaviour overrides and a request log, for the cache/backoff tests. */
export const jwksOverrides = new Map<string, () => Promise<Response>>();
export const jwksRequests: string[] = [];

/** Web Push endpoints on allowlisted hosts are intercepted: logged and answered by `pushState.responder`. */
export const pushRequests: { url: string; init: RequestInit }[] = [];
export const pushState: { responder: (url: string) => Promise<Response> | Response } = { responder: () => new Response(null, { status: 201 }) };
const PUSH_URL = /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;

/** Serves any team's JWKS (test key only) and registered CIMD documents; everything else passes through. */
export function installFetchMock() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    const jwks = /^https:\/\/([a-z0-9-]+\.cloudflareaccess\.com)\/cdn-cgi\/access\/certs$/.exec(url);
    if (jwks) {
      jwksRequests.push(jwks[1]!);
      const override = jwksOverrides.get(jwks[1]!);
      if (override) return override();
      return Response.json({ keys: [{ ...trustedKey.jwk, kid: KID, use: "sig", alg: "RS256" }] });
    }
    if (PUSH_URL.test(url)) {
      pushRequests.push({ url, init: init ?? {} });
      return pushState.responder(url);
    }
    const doc = cimdDocuments.get(url);
    if (doc) return new Response(JSON.stringify(doc), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    return realFetch(input as RequestInfo, init);
  });
}

export async function ownerHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  return { "Cf-Access-Jwt-Assertion": await signJwt(), ...extra };
}

// ---------------------------------------------------------------- calling the worker

export async function call(path: string, init: RequestInit = {}, envOverrides: Record<string, unknown> = {}): Promise<Response> {
  const request = new Request(`${ORIGIN}${path}`, init);
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, { ...env, ...envOverrides } as unknown as AppEnv, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

/** Shifts Date.now() (used by the Worker for expiry and cache ages). Returns a restore function. */
export function shiftTime(ms: number): () => void {
  const real = Date.now.bind(Date);
  const spy = vi.spyOn(Date, "now").mockImplementation(() => real() + ms);
  return () => spy.mockRestore();
}

export function uniqueLabel(prefix = "t"): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

// ---------------------------------------------------------------- static tokens

export interface StaticToken {
  label: string;
  token: string;
  hash: string;
}

export async function makeStaticToken(label = uniqueLabel("cli")): Promise<StaticToken> {
  const token = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  return { label, token, hash: await sha256Hex(token) };
}

export { staticConnectionId } from "../src/util";

export function staticEnv(...tokens: StaticToken[]): Record<string, unknown> {
  return { STATIC_TOKEN_HASHES: JSON.stringify(Object.fromEntries(tokens.map((t) => [t.label, t.hash]))) };
}

// ---------------------------------------------------------------- MCP client

let rpcId = 0;

export async function rpc(
  token: string,
  method: string,
  params?: unknown,
  envOverrides: Record<string, unknown> = {},
): Promise<Response> {
  return call(
    "/mcp",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    },
    envOverrides,
  );
}

export interface ToolOutcome {
  isError: boolean;
  text: string;
  data: any;
}

export async function tool(
  token: string,
  name: string,
  args: unknown = {},
  envOverrides: Record<string, unknown> = {},
): Promise<ToolOutcome> {
  const response = await rpc(token, "tools/call", { name, arguments: args }, envOverrides);
  if (response.status !== 200) throw new Error(`tools/call HTTP ${response.status}`);
  const body = (await response.json()) as any;
  if (body.error) throw new Error(`tools/call error ${JSON.stringify(body.error)}`);
  const text: string = body.result.content[0].text;
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* plain-text error */
  }
  return { isError: body.result.isError === true, text, data };
}

// ---------------------------------------------------------------- human side

export async function inboxPage(headers?: Record<string, string>, tab?: string): Promise<{ response: Response; html: string }> {
  const response = await call(tab ? `/inbox?tab=${tab}` : "/inbox", { headers: headers ?? (await ownerHeaders()) });
  return { response, html: await response.text() };
}

export function cookiePairs(response: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const index = pair!.indexOf("=");
    out[pair!.slice(0, index)] = pair!.slice(index + 1);
  }
  return out;
}

export function cookieHeader(...jars: Record<string, string>[]): string {
  return Object.entries(Object.assign({}, ...jars))
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

export function formBody(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}

/** Loads /inbox as the owner and returns csrf token + cookie jar for posting. */
export async function csrfSession(): Promise<{ csrf: string; cookies: Record<string, string>; html: string }> {
  // The token is embedded in the answer forms, so make sure at least one open item is rendered.
  const seed = await makeStaticToken();
  await tool(seed.token, "ask", { question: "csrf seed", context: "seed" }, staticEnv(seed));
  const { response, html } = await inboxPage();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  if (!csrf) throw new Error("no csrf token on page");
  return { csrf, cookies: cookiePairs(response), html };
}

type Session = Awaited<ReturnType<typeof csrfSession>>;

/** Posts the bulk form. `fields` are the raw form fields (choice-<id>, text-<id>, later-<id>, back-<id>, tab, csrf). */
export async function postBulk(
  fields: Record<string, string>,
  session?: Session,
  overrides: { origin?: string | null; headers?: Record<string, string>; body?: string } = {},
): Promise<Response> {
  const s = session ?? (await csrfSession());
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Cookie: cookieHeader(s.cookies),
    ...(await ownerHeaders()),
    ...overrides.headers,
  };
  if (overrides.origin !== null) headers.Origin = overrides.origin ?? ORIGIN;
  return call("/inbox/answers", { method: "POST", headers, body: overrides.body ?? formBody({ csrf: s.csrf, ...fields }) });
}

/** Answers one item through the bulk form. `fields` may hold `choice`, `text`, `later`, `back` (per item) and `csrf`/`tab`. */
export async function postAnswer(
  itemId: string,
  fields: Record<string, string>,
  session?: Session,
  overrides: { origin?: string | null; headers?: Record<string, string> } = {},
): Promise<Response> {
  const { csrf, tab, ...perItem } = fields;
  const raw: Record<string, string> = {};
  if (csrf !== undefined) raw.csrf = csrf;
  if (tab !== undefined) raw.tab = tab;
  for (const [key, value] of Object.entries(perItem)) raw[`${key}-${itemId}`] = value;
  return postBulk(raw, session, overrides);
}

// ---------------------------------------------------------------- OAuth (DCR + PKCE)

export async function registerClient(name = "Test Client", redirect = "https://client.example/cb"): Promise<string> {
  const response = await call("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (response.status !== 201 && response.status !== 200) throw new Error(`register failed ${response.status}: ${await response.text()}`);
  return ((await response.json()) as { client_id: string }).client_id;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export async function makePkce(): Promise<Pkce> {
  const verifier = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64urlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))));
  return { verifier, challenge };
}

export function authorizeUrl(clientId: string, pkce: Pkce, redirect = "https://client.example/cb", state = "state-123"): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    scope: "mcp",
    state,
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  return `/authorize?${params}`;
}

export interface ConsentPage {
  response: Response;
  html: string;
  handle: string;
  csrf: string;
  cookies: Record<string, string>;
}

export async function openConsent(url: string, headers?: Record<string, string>): Promise<ConsentPage> {
  const response = await call(url, { headers: headers ?? (await ownerHeaders()) });
  const html = await response.text();
  return {
    response,
    html,
    handle: /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? "",
    csrf: /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "",
    cookies: cookiePairs(response),
  };
}

export async function submitConsent(
  page: ConsentPage,
  fields: Record<string, string>,
  overrides: { origin?: string | null; csrf?: string; env?: Record<string, unknown> } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Cookie: cookieHeader(page.cookies),
    ...(await ownerHeaders()),
  };
  if (overrides.origin !== null) headers.Origin = overrides.origin ?? ORIGIN;
  return call(
    "/authorize",
    {
      method: "POST",
      headers,
      body: formBody({ handle: page.handle, csrf: overrides.csrf ?? page.csrf, decision: "approve", mode: "new", ...fields }),
    },
    overrides.env,
  );
}

export async function connectionIdFor(label: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM connections WHERE label = ?1").bind(label).first<{ id: string }>();
  if (!row) throw new Error(`no connection ${label}`);
  return row.id;
}

export async function exchangeCode(clientId: string, code: string, verifier: string, redirect = "https://client.example/cb"): Promise<Response> {
  return call("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    }),
  });
}

/** Full OAuth code + PKCE flow as the owner; returns the access token. */
export async function connectOAuth(
  label: string,
  clientName = "Test Client",
  fields: Record<string, string> = { mode: "new", label },
): Promise<{ token: string; refresh: string; clientId: string }> {
  const clientId = await registerClient(clientName);
  const pkce = await makePkce();
  const page = await openConsent(authorizeUrl(clientId, pkce));
  if (page.response.status !== 200) throw new Error(`consent page ${page.response.status}: ${page.html.slice(0, 200)}`);
  const approved = await submitConsent(page, fields);
  if (approved.status !== 302) throw new Error(`consent submit ${approved.status}: ${(await approved.text()).slice(0, 300)}`);
  const location = new URL(approved.headers.get("Location")!);
  const code = location.searchParams.get("code");
  if (!code) throw new Error(`no code in ${location.href}`);
  const tokenResponse = await exchangeCode(clientId, code, pkce.verifier);
  if (tokenResponse.status !== 200) throw new Error(`token exchange ${tokenResponse.status}: ${await tokenResponse.text()}`);
  const body = (await tokenResponse.json()) as { access_token: string; refresh_token: string };
  return { token: body.access_token, refresh: body.refresh_token, clientId };
}

/** The inner HTML of one tab panel of the inbox page (all four panels are always rendered; panels do not nest). */
export function panelOf(html: string, key: string): string {
  const match = new RegExp(`<section role="tabpanel" id="panel-${key}"[^>]*>([\\s\\S]*?)\\n</section>`).exec(html);
  if (!match) throw new Error(`no panel ${key}`);
  return match[1]!;
}
