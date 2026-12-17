# agent-inbox

**Your AI agents ask. You answer from your phone.**

Answer in the chat that asked. When you're away, you can also get the same question on your phone
and reply with a tap, text or voice. One answer is enough.
Codex and Claude Code can wait overnight and continue in the original chat after your Mac wakes.
An eligible ChatGPT cloud chat or Dot can subscribe to its question and continue even while the Mac sleeps.
Claude and other MCP clients can pick up individual answers when the conversation continues.

[![A phone answer goes back to the original Codex chat](launch/out/launch.gif)](launch/out/launch-16x9.mp4)

[Watch the 35-second trailer](launch/out/launch-16x9.mp4) · [Vertical video](launch/out/launch-9x16.mp4) · [Try the demo](https://benjuschkinw.github.io/agent-inbox/)

The trailer shows a local bridge session choosing which flaky test to fix first. Phone screens use the real UI with sample data. The terminal is illustrative.

### What happens after you answer?

| Where you asked | How the answer gets back |
| --- | --- |
| Codex or Claude Code on your Mac | The [local bridge](bridge/README.md) notifies the waiting chat. Keep the session open. The example allows up to 21 days and reconnects after sleep. |
| ChatGPT cloud chat or Dot with MCP Events | [Subscribe to one question](#chatgpt-and-dots) in that chat. The Worker sends a signed notification containing its ID. No Mac is needed. |
| Claude on the web or desktop, including Cowork | Connect the [remote MCP server](#claude-and-other-mcp-clients). Ask the same conversation to check its question when you return. |
| Other MCP clients and scheduled jobs | Call `check_answers` on the next turn or scheduled run. |

### [Try the demo →](https://benjuschkinw.github.io/agent-inbox/)

The real inbox with sample questions, in your browser — no account, no Cloudflare, nothing to install
([auf Deutsch](https://benjuschkinw.github.io/agent-inbox/de/)). It is a static page built from the same renderer as
the app (`npm run demo`): answering, parking and removing happen in the page itself, nothing is sent anywhere, nothing
is stored, and a reload brings the sample data back. Push notifications and voice input need your own deployment. The History tab includes a sample bridge receipt. The demo never contacts a real agent.

[Quickstart](#quickstart) · [How it works](#how-it-works) · [Connecting agents](#connecting-agents) · [Security](SECURITY.md)

### Why

Agents working in the background sometimes need a decision about a deploy window, a license or a meeting.
The question stays in its original chat. Agent Inbox adds a mobile copy so you can answer while away.

### Highlights

- **One inbox for all your agents**, each as its own named connection (OAuth 2.1 consent, or a static token for CLIs).
- **Built for the phone**: push notifications, context written to be read without the original chat, "Why I'm asking",
  a recommendation with its reason, and one-tap options. Voice input if you prefer talking.
- **Answer many at once**, park questions for later, and see what each agent is running right now.
- **Safe by design**: there is no answer tool, and the server instructions, `ask` and `check_answers` all state that an
  answer is information, never authorization to send, delete, merge or deploy. The inbox sits behind Cloudflare Access *and* verifies the Access JWT itself.
- **Runs on your own Cloudflare account**, on the free tiers at personal volume: one Worker, D1, KV, optional Workers AI
  (speech-to-text). No third-party service sees your questions. (Cloudflare Zero Trust asks for a payment method even on
  its free plan.)

### What makes it different

It is not a chat bridge or a desktop notifier. Agents send structured decisions (context, options, a recommendation),
you answer them in a real inbox with push notifications and bulk answers, and each answer is available only to the
connection that asked. It is built for people who run several agents at once.

<p align="center"><img src="docs/hero.png" width="760" alt="agent-inbox on desktop (light mode) and on a phone (dark mode): the desktop shows three open questions, the agents with when each last checked for answers, and an urgent question from claude-code; the phone shows a codex question with a Due chip and the line 'Without an answer: I ship today and list the Safari issue as known'"></p>
<p align="center"><sub>Demo data. The app follows your system's light or dark mode.</sub></p>

| Answering a question | Questions with a deadline |
| --- | --- |
| <img src="docs/inbox.png" width="400" alt="A question card: urgent label, what happened, why the agent asks, a recommendation with its reason, option cards with one marked Recommended"> | <img src="docs/deadline.png" width="400" alt="A codex question with a Due chip and the line 'Without an answer: I ship today and list the Safari issue as known', above its context and two options"> |
| **Seeing what agents run** | **What happened to your answers** |
| <img src="docs/running.png" width="400" alt="The Running tab: 'Needs you' with a waiting job that asks to approve a pull request and a failed nightly audit, then 'Runs without you' with a running and a succeeded job, and 'Resting' folded"> | <img src="docs/history.png" width="400" alt="The History tab: an answer waiting to be picked up, one picked up with its result pending, an expired question with the agent's fallback, a done question with what the agent did, and a withdrawn one"> |

The web app is in English by default; set the Worker var `UI_LANG = "de"` (see `wrangler.example.jsonc`) for German labels, push texts and voice transcription. One language per deployment, no per-request negotiation. UI labels are quoted in English below; the German texts are in `src/i18n.ts`. Everything agents receive (MCP tool results, errors, instructions) is always English; the code and docs are English too.

## How it works

```mermaid
sequenceDiagram
    participant A as Agent
    participant W as Worker (/mcp, D1)
    participant P as Your phone (/inbox)
    A->>W: ask (question, context, options, recommendation)
    W-->>P: Web Push "codex is asking you"
    P->>W: answer: tap an option, type or speak (behind Cloudflare Access)
    alt Local bridge for Codex or Claude Code
        Note over A,W: A waiting session reconnects after sleep
    else Subscribed ChatGPT cloud chat or Dot
        W-->>A: Signed inbox.answered event with question_id
    else Other clients
        Note over A,W: Check on the next turn
    end
    A->>W: check_answers
    W-->>A: your answer
    A->>W: mark_done
```

Tools: `ask`, `check_answers`, `mark_done`, `withdraw`, `report_status`, `clear_status`.

| Path | Who | Auth |
| --- | --- | --- |
| `/mcp` | agents | OAuth 2.1 (DCR/CIMD, PKCE) or optional static bearer token |
| `/.well-known/*`, `/oauth/token` (tokens + RFC 7009 revocation), `/oauth/register` | agent connectors | public (OAuth protocol) |
| `/inbox`, `/inbox/answers`, `/authorize` | you | Cloudflare Access, **verified again in the Worker** |

Every item belongs to a *connection*. A connection has an internal id (stored in the OAuth grant, used for all data
access) and a unique display label. On the consent screen you either create a **new** connection (the label must not
belong to any existing connection or static token) or explicitly **take over an existing OAuth connection** from a
list. Static-token connections (`static-<label>`) can never be taken over via OAuth. A connection sees and changes
only its own items. Agent credentials never work on human routes; Access headers never grant MCP access.

## Quickstart

You need a Cloudflare account, Node.js 22 or newer, and Cloudflare Zero Trust (free plan; Cloudflare asks for a payment
method when you activate it, even on the free plan).

```sh
git clone https://github.com/benjuschkinw/agent-inbox && cd agent-inbox
npm ci
npx wrangler login
npm run setup            # optional: -- --name my-inbox --email you@example.com
```

`npm run setup` creates the D1 database and KV namespace, writes `wrangler.jsonc` (gitignored, so `git pull` never
conflicts with your ids), applies the migrations, deploys, and stores `PUBLIC_ORIGIN`, `ACCESS_ALLOWED_EMAILS` and a
fresh Web Push key pair as Worker secrets. Secret values are handed to wrangler on stdin and never printed. Set
`CLOUDFLARE_ACCOUNT_ID` first to pin the account in `wrangler.jsonc`. Running it again is safe: existing resources and
secrets are reused and kept (change a secret with `npx wrangler secret put NAME`).

Then, by hand:

1. **Protect the inbox** with a Cloudflare Access application ([Cloudflare Access setup](#cloudflare-access-setup)) and
   store its two values: `npx wrangler secret put ACCESS_TEAM_DOMAIN` and `npx wrangler secret put ACCESS_AUD`.
   Until then the inbox stays closed (it fails closed, it does not fall open).
2. **Check:** `https://<host>/inbox` asks for the Access login; `curl -i https://<host>/mcp` returns 401 with a
   `WWW-Authenticate` header.
3. **Install the app on your phone:** open `/inbox`, add it to the home screen, tap "Turn on notifications"
   ([details](#push-notifications)).
4. **Connect your agents** ([below](#connecting-agents)).

**Updating:** `git pull && npm ci && npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`. Always apply
migrations before deploying, otherwise new code meets an old schema and answers 500.
`wrangler.jsonc` is yours and `npm run setup` keeps it, so compare it with `wrangler.example.jsonc` after a pull and
copy new bindings by hand. Since the security update this means the `ratelimits` entry (`OAUTH_RATE_LIMITER`); without
it the Worker runs but skips the per-IP limit.
The UI language is chosen by `UI_LANG` (`vars` in `wrangler.jsonc`, default `en`). Nothing is required on update, but a
missing `UI_LANG` means English: if your existing deployment was German, add `"vars": { "UI_LANG": "de" }` to your
`wrangler.jsonc` or its UI, push texts and voice transcription switch to English on the next deploy.

## Connecting agents

Any MCP client that supports remote (streamable HTTP) servers with OAuth works: add `https://<host>/mcp` as a connector.
The consent screen opens in your browser behind Access; there you name the connection (e.g. "chatgpt", "laptop-claude").

- **Claude Code:** `claude mcp add --transport http inbox https://<host>/mcp`, then authenticate via `/mcp`.
- **Codex CLI:** `codex mcp add inbox --url https://<host>/mcp`, then `codex mcp login inbox`. If you also added the
  inbox as a ChatGPT app, Codex can reach it through that app too, and its questions then show up under the ChatGPT
  connection. To keep Codex on its own connection, disable that app for Codex in `~/.codex/config.toml`
  (`[apps.<app id>]` with `enabled = false`).
- **ChatGPT and Dots:** add `https://<host>/mcp` as a custom plugin with OAuth and follow
  [the event setup](#chatgpt-and-dots) if you want automatic delivery.
- **Claude:** add the same URL as a [custom connector](#claude-and-other-mcp-clients).
- **Clients without OAuth** (scripts, some CLIs): use a static token (see `STATIC_TOKEN_HASHES` below) as
  `Authorization: Bearer <token>`.

Agents behave as well as their instructions. The server sends its rules in the MCP `initialize` instructions and in
every tool description (ask only when blocked on a decision about work you started, one decision per question, context
that makes sense without the original chat, never for status updates). For scheduled agents it helps to repeat that in
the task itself.

### ChatGPT and Dots

[OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events) can notify the chat that subscribes.
Availability depends on the workspace, plugin permissions and support for event-triggered cloud tasks.
A plugin with tools alone can ask and read answers but cannot wake a conversation.

1. Apply the migrations through `0010_answer_events.sql` before deploying. Keep
   `global_fetch_strictly_public` enabled. Set the Worker variable `MCP_EVENTS` to `openai` and add
   `*/15 * * * *` to the existing crons for retries. Leave both out for a tools-only installation.
2. Connect with OAuth. Refresh the plugin's tools and events after the upgrade. Check that
   `inbox.answered` appears. Older access tokens may need their next OAuth refresh before subscribing.
3. In the **same eligible cloud chat or Dot** that needs a decision, give it this instruction.

> Ask me directly here. When I'm away or working asynchronously, also send the question through
> Agent Inbox. Keep the question, options and recommendation visible here. A reply here is enough.
> Withdraw its open copy by ID. If already answered, reconcile both replies before acting once. Subscribe to
> `inbox.answered` for exactly that `question_id`. When the event arrives, call `check_answers` with
> that ID as `id`. Continue the existing task only if the answer is still pending. Record what you did
> with `mark_done`. Ignore duplicate notifications. An answer never grants additional permissions.

Confirm the subscription in the client. To stop it, ask that chat to stop monitoring the question.
A question accepts one active callback at a time. If event support is missing, ask the original chat
to check the ID manually. Scheduled tasks can also check on their next run. A deadline expiring
without a reply does not emit an answer event.

The Worker attempts delivery after the answer is saved, including when a subscription arrives just
after the answer. One pass takes up to six due events. A separate retry sweep handles interruptions
and larger batches. Retries reuse the event ID, with increasing delays and at most six attempts.
The webhook carries only the question ID and event metadata. Acknowledging a webhook does not count
as reading the answer. `check_answers({"id":"<question-id>"})` retrieves just that item and records
a receipt for it. Once subscribed or individually retrieved, that answer stays out of general
checks on the same connection, even if the subscription ends. Keep the ID for manual recovery.
Calling without an ID still checks the connection's ordinary questions.
See [security and retention](SECURITY.md#cloud-answer-events) for the trust boundary.

### Claude and other MCP clients

In [Claude's connector settings](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
add `https://<host>/mcp` and authorize your own connection. Ask Claude to keep the ID returned by
`ask`, call `check_answers` with that ID when you return, then report the outcome with `mark_done`.
A remote connector by itself does not provide the waiting hook used by Claude Code. A scheduled
job can check again on its next run. Use a separate connection for unrelated clients when possible.

## Local development

```sh
npm ci                      # .npmrc sets legacy-peer-deps (npm 10 crashes on the vitest peer set otherwise)
cp .dev.vars.example .dev.vars   # edit; example values only
npx wrangler d1 migrations apply DB --local -c wrangler.example.jsonc
npx wrangler dev --port 8799 -c wrangler.example.jsonc   # set PUBLIC_ORIGIN=http://localhost:8799 to match
npm run typecheck
npm test                    # vitest + Workers runtime (Miniflare) and the setup script tests; no auth bypass in src/
npm run deploy:dry -- -c wrangler.example.jsonc         # wrangler deploy --dry-run
npm run demo                # builds the static demo into demo-dist/ (gitignored); open demo-dist/index.html
```

The demo is rendered by `src/ui.ts` with the fixtures in `src/demo-fixtures.ts`, so it cannot drift from the app.
`.github/workflows/demo.yml` publishes it to GitHub Pages on every push to `main` that touches `src/`, the build
script or the dependencies. Nothing in `src/index.ts` imports the demo modules, and no request to a deployed Worker
can render demo mode (`tests/demo.test.ts`).

On a clean clone there is no `wrangler.jsonc`, so pass `-c wrangler.example.jsonc` (placeholder ids, fine locally);
once `npm run setup` has written your own `wrangler.jsonc`, drop the flag. Tests pick the template automatically.
Do not copy the template to `wrangler.jsonc` yourself: setup refuses a config with placeholder ids.
Locally there is no Cloudflare Access in front, so `/inbox` and `/authorize` return 401 (the Worker only trusts
Access certificates). The tests cover these pages with a test key and a mocked certificate endpoint (`tests/helpers.ts`).

## Configuration

Nothing deployment-specific is committed. Set these as Worker secrets (`wrangler secret put NAME`) or in `.dev.vars`:

| Name | Meaning |
| --- | --- |
| `PUBLIC_ORIGIN` | `https://<host>` (no path). Must be the hostname clients use. |
| `ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | Audience tag of the Access application |
| `ACCESS_ALLOWED_EMAILS` | Exact e-mail addresses, comma/space separated. Empty = nobody (fail closed). |
| `BRIDGE_TOKEN_HASH` | Optional SHA-256 hex of the local device token. Reserves `inbox-bridge`. Delete this secret to disconnect. Invalid or conflicting entries disable all static tokens. |
| `STATIC_TOKEN_HASHES` | Optional JSON `{"label":"<sha256 hex of token>"}` for CLI agents. Invalid, short, placeholder or duplicate entries disable **all** static tokens. |
| `MCP_ALLOWED_ORIGINS` | Optional. If set, `/mcp` requests with another `Origin` header get 403. |
| `VAPID_PUBLIC_KEY` | Optional (Web Push). base64url of the raw 65-byte P-256 public key. |
| `VAPID_PRIVATE_KEY` | Optional (Web Push). base64url of the 32-byte private scalar. Secret. |
| `VAPID_SUBJECT` | Optional (Web Push). `mailto:you@example.com` or an `https:` URL; push services use it to reach you. |

Push is enabled only when all three VAPID values are present and valid; otherwise the inbox says "Notifications are not set up on the server."
and everything else works as before.

Static token: `TOKEN=$(openssl rand -hex 32); printf %s "$TOKEN" | shasum -a 256`. Store the token in your password
manager / CLI config, put only the hash into `STATIC_TOKEN_HASHES`. Use it as `Authorization: Bearer <token>`.
A static token must carry at least 32 random bytes, e.g. `openssl rand -base64 32` (the hash is an unsalted SHA-256).

Example: [`examples/session-status`](examples/session-status/README.md) is a Claude Code / Codex hook that shows your
interactive sessions on the Running tab using such a static token.

## Token lifetimes and revocation

| | Value | Who ends it |
| --- | --- | --- |
| Access token (`Bearer` on `/mcp`) | 1 hour | expires on its own; `revoke` cuts it earlier |
| Refresh token / grant, idle | 90 days without use | expires on its own |
| Grant, absolute | **180 days after the consent**, whatever happens in between | the agent must authorize again through Access |
| Static token (`STATIC_TOKEN_HASHES`) | no expiry | you, by removing the entry and setting the secret again |

The library slides a grant's expiry forward on every refresh, so the idle limit alone would let anyone holding a
refresh token keep it alive forever (one refresh every 90 days). The Worker therefore caps every refresh at an
absolute horizon (`LIFETIMES.maxGrant` in `src/grant-lifetime.ts`), counted from the `createdAt` of the grant record
the library itself wrote. A refresh past the horizon is answered with `invalid_grant` and **revokes** the grant and its
tokens; the connection, its history and its label stay, so the agent can authorize again and take the connection over
("take over an existing connection" on the consent screen). Because the library also caps an access token at the
grant's remaining lifetime, no token issued from a grant outlives its horizon. It may end up to about a minute
*before* it: a refresh is only useful if it can hand out a token for Cloudflare KV's minimum window of 60 seconds, so
inside the last minute the grant ends instead of being renewed.

The ceiling cannot be slid: the creation time is read from KV on every refresh, never taken from the client or from the
grant's props, and anything unusable in its place ends the grant rather than lifting the limit. A refresh whose KV read
fails is refused instead of falling back to the unbounded lifetime — the check itself answers `temporarily_unavailable`
with `Retry-After`, and a failure of the library's own earlier read surfaces as a server error; neither issues a token
and neither changes the grant, so the client simply retries.

**Refresh token rotation** is always on: every refresh returns a new refresh token, and the one used for it stays valid
until its replacement is itself used for a refresh. A client whose token response was lost can therefore retry with the
token it already has; that retry issues yet another token and invalidates the replacement it never saw. Older
generations are gone, and the library answers a replay of one with `invalid_grant` without treating it as a breach
signal.

**Revocation (RFC 7009)** is served by the token endpoint, which the authorization-server metadata advertises as
`revocation_endpoint` (`https://<host>/oauth/token`). `POST` it `token=<access or refresh token>` (optionally
`token_type_hint`) plus the client's own credentials:

```sh
curl -s -X POST https://<host>/oauth/token \
  -d token=<refresh token> -d token_type_hint=refresh_token -d client_id=<client id>
```

Revoking an **access token** invalidates only that token; revoking a **refresh token** revokes the whole grant
(all access tokens included). A client may only revoke its own tokens; a token that belongs to another client, is
unknown or malformed is answered with `200` and nothing happens (RFC 7009 §2.2). Public clients identify themselves
with `client_id`, confidential clients must authenticate with the method they registered — an unknown client or a wrong
secret gets `401 invalid_client`. The endpoint shares the body cap (16 KiB) and the per-IP rate limit of the token
endpoint.

### Cutting an agent off

1. **Normal way:** "Disconnect" in `/inbox/connections` (next section) — revokes every grant and token of that
   connection, withdraws its open questions and deletes the connection.
2. **From the agent's side:** the client revokes its refresh token as shown above.
3. **Static token:** remove its entry from `STATIC_TOKEN_HASHES` and set the secret again (`wrangler secret put`).
4. **Operator fallback** (UI unavailable): delete the `connections` row in D1 — that alone cuts all OAuth access for
   that connection, because `/mcp` requires the row to exist — and optionally the `grant:<connectionId>:*` and
   `token:<connectionId>:*` keys in `OAUTH_KV`.

## Disconnecting an agent

`/inbox/connections` (Access-protected) lists all connections with their last pickup. "Disconnect" on an OAuth connection
(with confirmation checkbox) revokes all its grants, withdraws its open questions, clears its jobs and deletes the
connection; already issued access tokens stop working immediately because `/mcp` requires the connection to exist.
Static-token connections have no button: remove their entry from `STATIC_TOKEN_HASHES` and set the secret again.
If revoking fails partway the page says "Disconnect incomplete"; the connection stays and a retry revokes the remaining grants.
Operator fallback if the UI is unavailable: delete the `connections` row in D1 (this alone cuts all OAuth access for that
connection) and optionally the `grant:<connectionId>:*` keys in the `OAUTH_KV` namespace.

## Push notifications

A new question (not an identical re-ask) sends a Web Push to every subscribed device: title "<connection label> is asking you"
("Urgent: <label> is asking you" for `urgent` questions), body "Tap to answer." (German with `UI_LANG = "de"`: "<label> fragt dich", "Dringend: ", "Tippen zum Antworten."). The question text is deliberately not part of it (lock screen). Tapping opens `/inbox`
at that item. Once a day at 08:00 Europe/Berlin a reminder goes out if something has been waiting (see "Deadlines").

The installed app reloads the list when you return to it (once the page is at least 30 s old) and when you tap a
notification. A started answer (a selected option, a ticked box, typed text) survives the reload: it is kept in the
tab's `sessionStorage` and put back into its own question if that question is still there. A running voice recording
is never interrupted; the reload waits until it ends. This works without push configured, too.

1. `npm run setup` stores a key pair. By hand: `npm run vapid` prints the three values (nothing is stored); set them with
   `npx wrangler secret put VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. Never commit real keys. Changing the
   keys later disconnects every subscribed device.
2. iPhone (iOS 16.4 or newer): open `/inbox` in Safari, Share, "Add to Home Screen", open the new app icon, tap
   "Turn on notifications" and allow. Push only works in the installed home-screen app, not in a Safari tab.
   Desktop browsers work directly from the page.
3. At most 10 devices; "Turn off notifications" removes the device. Subscriptions the push service reports as gone (404/410) are
   deleted automatically.

Implementation notes: RFC 8291 encryption and RFC 8292 VAPID are done with WebCrypto only (no dependency). The service
worker (`/inbox/sw.js`, registration scope `/inbox/`) and the client script (`/inbox/push.js`) are served by the Worker
behind Access, like the subscribe routes. The manifest (scope `/inbox`, start `/inbox`) and the icons live at
`/app/manifest.webmanifest`, `/app/apple-touch-icon.png`, `/app/icon-{192,512}.png`, `/app/icon-maskable-512.png`,
`/app/favicon.{svg,ico}`, `/app/favicon-32.png` and `/favicon.ico` (bytes in `src/brand-icons.ts`, generated by
`launch/render.mjs`) and are **public by design** (no Access check): iOS and
Chrome may fetch them without cookies and they contain nothing sensitive. The manifest lists its icons with a
cache-busting `?v=` (`ICON_VERSION` in `src/pwa.ts`; the routes themselves ignore the query), because icons are
served with a one-week cache and an installed home-screen app keeps its tile far longer. Bump that value whenever
the artwork changes, and never go back to a value that was used before. Subscriptions are accepted only for https
endpoints on known push services (`fcm.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com`,
`*.notify.windows.com`, `*.push.apple.com`), because the Worker later fetches that URL. The inbox CSP adds only
`script-src`, `worker-src`, `manifest-src`, `connect-src`, `img-src` (all `'self'`); there is still no inline script.

## Voice input (voice button)

Each open question has a "Speak" button next to the answer field: tap, speak, tap "Done" (auto-stop after 90 s).
The browser records with `MediaRecorder`, posts the audio to `POST /inbox/transcribe`, the Worker transcribes it with
Workers AI (`@cf/openai/whisper-large-v3-turbo`, language `en` or `de` following `UI_LANG`) and the text is appended to that item's textarea. It
never submits: you review/edit and press "Send answers" yourself. The button is hidden where `MediaRecorder` or
`getUserMedia` is missing, and not rendered at all when the `AI` binding is absent (the route then answers 503).

- Same protection as the push routes: Access owner check, Origin check and the double-submit CSRF token; only `audio/*`
  bodies up to 3 MB (bounded read, 413 beyond), 25 s server timeout. It sits under `/inbox/`, so the existing Access
  path `/inbox/*` covers it. The script is `/inbox/voice.js`.
- Audio and transcript are **not stored or logged** (no D1, KV, R2, log lines): the audio only passes through memory.
- `Permissions-Policy` allows `microphone=(self)` on the inbox page only (`()` everywhere else). The CSP is unchanged.
- Daily budget: at most 200 transcriptions per UTC day, counted atomically in D1 (`voice_usage`: a date and a number,
  nothing else) before the model is called; beyond that the route answers 429. Rows older than 30 days are pruned.
- No secret needed. The `AI` binding is declared in `wrangler.jsonc`. Cost: Workers AI bills
  Whisper per audio minute against the account's free daily allocation (10,000 Neurons/day); at personal volume
  that should not be reached, but check the current Workers AI pricing page. Tests mock `env.AI` and never call Workers AI.
- iPhone: only works in Safari or the installed home-screen app after allowing the microphone once.

## Job status ("Running" tab)

Agents report long-running or recurring work themselves, so you see what runs in parallel.

- `report_status` `{job, title, state, schedule?, note?, next_run_at?, action?, url?}`: upsert by a stable `job` key (1-64 chars of
  `A-Za-z0-9._-`). `state` is `running`, `ok`, `failed`, `waiting` or `paused`; `schedule` is free text (e.g. "daily 7:00");
  `next_run_at` is an ISO 8601 date-time with offset. Each call replaces the whole entry (omitted optional fields are cleared).
  No push notification is sent. Agents call it at the start and end of each run (the MCP `initialize` instructions say so).
- `action` (max 200) is one sentence saying what **you** must do yourself, and `url` (max 500) is where to do it.
  Agents set them only when you are actually needed; a later report without them clears them. `url` is checked against a strict
  allow-list: an `https://` URL (valid, no credentials, host written as it is parsed), `codex://threads/<[0-9a-f-]{36}>`
  (a Codex agent's own thread: session id = thread id) or `claude://code/...` / `claude://claude.ai/...`. Everything else
  (`javascript:`, `data:`, `http:`, another host after `claude://`, non-ASCII, `"`, `<`, `>`, backslash, inner spaces) is
  rejected with a tool error; surrounding whitespace is trimmed first, as for every other text field.
  A `codex://threads/...` link opens that thread in the Codex desktop app. On an iPhone, ChatGPT has been reported to
  open the same thread through Codex remote access to the computer
  ([openai/codex#48668](https://github.com/openai/codex/issues/48668)); there is no documented mobile link format, and
  without that access it may stop at the Codex overview. On touch devices the inbox says so under the button.
- `clear_status` `{job}`: removes one of the caller's own jobs. A connection can only ever read, change or clear its own jobs.
- Limits: 30 distinct jobs per connection (further new keys get a tool error until one is cleared), 600 reports per
  connection and clock hour (counted in `job_report_usage`: numbers only). Jobs without a report for 7 days (and no run still ahead) are deleted
  by the daily Cron Trigger (an agent that reports again simply recreates the entry).
- The "Running" tab has three groups instead of one list per agent. **Needs you** (top, full cards) holds every job with an
  `action`, plus failed and overdue ones; each card shows the state badge, the title, the action sentence (fallback without
  one: "Failed – look into the agent's chat" / "Run is overdue – check whether the agent is still running"), a link button
  when `url` is set ("Open in Codex" / "Open in Claude" / "Open", `rel="noopener"` on https) and the agent's note
  collapsed under "Details". **Runs without you** (below, a `<details>` collapsed by default with the count) lists everything
  else as one line per job (badge, title, next run or last report), each a `<details>` revealing agent, note and link.
  With nothing to do, the top reads "No job needs you right now." No script is needed for either group.
  A job is marked **overdue** when `next_run_at` is more than 1 hour in the past.
  **Resting (N)** (last, collapsed) holds what needs no human and is silent: an entry is resting when it is `paused` and has
  not reported for more than 12 hours, **or** has not reported for more than 24 hours and has no `next_run_at` in the
  future (a state of `running` does not exempt it: a run that stopped reporting is gone). Its rows say **silent for X hr**
  (below 48 h) or **silent for X days**. One rule in `src/version.ts` (`isResting`), shared by the page, `listJobs` and
  the page version, so an open page refreshes when an entry starts resting by time alone. Anything in "Needs you" never rests.
  The tab counter `Running (N)` counts "Needs you" plus "Runs without you", not "Resting".
  Rows in "Runs without you" and "Resting" have a **Remove** button (`POST /inbox/jobs/remove`, behind Access `/inbox/*`, same
  Origin check and CSRF token as the other forms): it deletes that `(connection, job)` entry; if the agent reports again the
  entry reappears. The same ranking (action first, then failed/overdue, then active before resting, then by
  recency) decides which jobs survive the bound of 500 rows in `listJobs`: a job with an `action` is only ever displaced
  by newer jobs that also carry one, never by failures or by healthy ones.
- The history of answered/closed questions is on its own tab.

## Inbox: bulk answers, Later, dashboard

`ask` takes optional fields next to `question`, `context` (shown as "What happened"), `options` and `recommendation`:

| Field | Meaning |
| --- | --- |
| `why` (max 1000) | shown as "Why I'm asking" |
| `recommendation_reason` (max 500) | reason for the recommendation; needs `recommendation`. Shown in the box "How I would answer" |
| `tag` (max 60) | short label, e.g. "Acme · Intro call" |
| `urgent` (boolean) | only for real time pressure: sorts first, labelled "Urgent", push title "Urgent: ..." (still no question text) |

Identical re-asks stay idempotent within a connection and, for local bridge calls, within a session. An `ask` without the new fields keeps the fingerprint it had before, so open items
created earlier still deduplicate; any new field makes a different question.

`/inbox` is one page with tabs (all four panels are in the page, so switching is instant; `?tab=offen|spaeter|laeuft|verlauf`; the URL keys are German in both languages, counts
in each tab) and a dashboard header: a KPI strip (Open, Urgent, Later) and one row per connected agent with its open count
and "last checked for answers X ago" plus a highlighted "N answers not read yet" when answers were given after its last check (the last `check_answers` call of that connection, kept in `connection_pickups`; rows unused
for 90 days are purged by the daily Cron Trigger). Bridge questions and single-ID reads instead use a receipt for each answer. A different chat checking in cannot clear them. Agents with nothing open are listed too, greyed out with 0, so you can
see at a glance which agents are connected at all (the list is bounded: idle rows come from at most 200 OAuth connections
plus the static-token connections, and once 200 agents have open (not parked) questions, idle ones are left out rather than shown
with a possibly wrong 0). Each question card shows a dot next to the agent label
(orange for urgent questions) and, when the agent sent them, the "Urgent" pill, context, "Why I'm asking", the
recommendation with its reason, and the matching option marked "Recommended".
`/inbox/connections` shows each connection with an 8-week sparkline of its questions.

- **Keyboard:** while focus is inside a question, `J`/`K` move to the next/previous question and `1`–`9` pick an option.
  The keys do nothing in text fields or outside a question, so they never fire while you type.

- **Bulk answering:** all questions of a tab are one form posting to `POST /inbox/answers` ("Send answers", sticky at the
  bottom). Per question: option radios, free text, voice button. Untouched questions are skipped. "Accept all
  suggestions" (JS, `/inbox/bulk.js`) selects the recommended option where the recommendation equals an option and nothing is
  selected yet; it never submits. Everything is validated first (one bad item changes nothing); answers are then written by
  conditional UPDATEs, so answers stay immutable and questions already answered or withdrawn are only reported in the
  summary. At most 50 filled-in questions and 1 MiB per request. The old single-answer endpoint `/inbox/answer` is gone.
- **Later:** the checkbox "Later" parks a question (`items.snoozed_at`); "Bring back" on the Later tab brings it back.
  The status stays `open`, so agents are unaffected; `check_answers` marks such items with `snoozed: true`. A parked
  question can still be answered. Parked questions count only in the Later KPI, not in Open, Urgent or the per-agent counts.

## Deadlines: questions expire, and a daily reminder

`ask` takes two more optional fields so a question cannot rot silently:

| Field | Meaning |
| --- | --- |
| `deadline` | ISO 8601 date-time **with offset or Z** (`2026-12-11T14:00:00+01:00`). Must be in the future and at most 60 days ahead. |
| `if_no_answer` (max 200) | one sentence: what the agent does without an answer by then. Needs `deadline`. |

- **Expired is derived, not stored** (`status = 'open' AND deadline_at <= now`), so nothing has to run when a deadline
  passes: an expired question leaves "Open"/"Later" and appears in "History" as **Expired** with its deadline and the
  `if_no_answer` sentence. You can no longer answer it, park it or bring it back — the page does not offer it and
  the writes refuse it, so a page rendered before the deadline cannot answer afterwards (the summary then says "1
  question had passed its deadline").
- The open card shows "Due: Fri 11/12, 14:00" and "Without an answer: …"; a deadline within 24 hours is
  emphasised. Both the expiry and that 24-hour threshold are part of the `/inbox/version` fingerprint, so an open page
  reloads by itself when a question expires or its deadline moves close.
- For the agent: `check_answers` returns expired questions in their own `expired` list (`status: "expired"`, `deadline`,
  `if_no_answer`) plus a note. `withdraw` closes them as usual. `mark_done` also works, but a question that expired
  unanswered can never become `done` (the table ties `done` to an answer): the note is stored as the result and the
  question is withdrawn, so you see under "What the agent did with it" what happened; the tool answers
  `status: "withdrawn", expired: true`. Until the agent closes them they keep counting against the 50 open-or-answered
  items per connection. The deadline is **not** part of the dedupe fingerprint: an identical re-ask returns the queued
  question with its stored deadline instead of asking you twice.
- **Daily reminder:** one push at 08:00 Europe/Berlin when at least one question has been waiting longer than 20 hours
  (open, not parked, not expired): title "3 questions are waiting for you", body "Oldest since Mon · Tap to answer." —
  counts and a weekday only, no question text. The two Cron Triggers `0 6 * * *` and `0 7 * * *` cover summer and winter;
  the Worker sends only when the Berlin hour is 8, so exactly one of them is the right one each day. Cron Triggers are
  delivered at least once, so the Berlin day is additionally claimed in `reminder_log` before sending (rows older than a
  week are deleted by the same code path); a repeated delivery stays silent.
- **The reminder clock is Europe/Berlin, hard-coded**, whatever `UI_LANG` is: the two UTC crons only add up to 08:00
  local in a UTC+1/UTC+2 zone. Another time zone therefore means changing `REMINDER_HOUR_BERLIN`/`src/time.ts`
  **and** the crons in `wrangler.jsonc` together; a configurable hour with unchanged crons would silently send at the
  wrong time. Displayed times follow the dictionary (`Messages.timeFormat` in `src/i18n.ts`), which is Berlin for both
  languages.

## Manual deploy (instead of `npm run setup`)

1. `cp wrangler.example.jsonc wrangler.jsonc`, then `npx wrangler d1 create agent-inbox` and
   `npx wrangler kv namespace create agent-inbox-oauth`; put the printed ids into `wrangler.jsonc`.
2. `npx wrangler d1 migrations apply DB --remote`, then `npx wrangler deploy` (until the secrets exist the Worker
   answers 503, i.e. it is closed). It is served on `https://<name>.<your-subdomain>.workers.dev`; a custom domain also
   works, then use that hostname everywhere.
3. Set the secrets from the [Configuration](#configuration) table with `npx wrangler secret put NAME`.
4. Continue with the manual steps of the [Quickstart](#quickstart).

## Cloudflare Access setup

Do **not** use the Worker-level "Cloudflare Access" switch (Worker settings, Domains & Routes): it protects the whole
Worker, which would lock out `/mcp` and `/oauth/*`. Use a path-scoped self-hosted Access application instead. The
Workers docs list "a specific hostname — can be `workers.dev`, a Custom Domain, or a path" as a target, and a hostname or
path app takes precedence over Worker-level rules:
<https://developers.cloudflare.com/workers/configuration/cloudflare-access/>. The docs show no explicit workers.dev path
example, so check after setup that `/inbox` asks for the Access login and `/mcp` does not.

- Self-hosted applications: <https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/>.
- workers.dev keeps Browser Integrity Check on (it cannot be turned off there); unusual client User-Agents may be
  blocked before the Worker runs: <https://developers.cloudflare.com/workers/configuration/routing/workers-dev/>.
- Path/wildcard semantics (`host/alpha/*` does not cover `host/alpha`; child paths inherit parent rules; no query
  strings): <https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/>.

Steps (Zero Trust dashboard, Access controls, Applications, Add, Self-hosted):

1. Destinations (all on your Worker hostname): `<host>/inbox`, `<host>/inbox/*`,
   `<host>/authorize` (`<host>` = the workers.dev hostname). Do **not** protect `/mcp`, `/oauth/*`, `/.well-known/*`,
   and not `/app/*`: the PWA manifest and icons there are public by design.
2. Policy: Allow, include only your e-mail address(es).
3. Copy the application's AUD tag and your team domain (`<team>.cloudflareaccess.com`) into the secrets.
4. The Worker verifies `Cf-Access-Jwt-Assertion` itself (RS256 signature against
   `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, issuer, audience, `exp`/`nbf`, e-mail allow-list), as
   recommended in <https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/>.
   If Access is misconfigured or bypassed, the inbox stays closed.

## Notes and limits

- Dynamic client registration (`/oauth/register`) is open by design (connectors need it). It only writes KV records
  that expire. Bodies on `/oauth/register` and `/oauth/token` are capped at 16 KiB and registrations at 5 redirect URIs
  (512 chars each) and a 100-char client name; Limits in the Worker (Cloudflare WAF rules need your own zone and do not apply on workers.dev): 50 registrations per UTC day globally (each writes a KV key; Workers Free allows 1,000 KV writes/day), and 20 requests/min per IP on both paths via the `OAUTH_RATE_LIMITER` Rate Limiting binding (429 + Retry-After; skipped if the binding is missing).
- Limits: 64 KiB request body, question 500 / context 6000 / option 200 / recommendation 300 / recommendation_reason 500 / why 1000 / tag 60 / if_no_answer 200 / result 2000 chars,
  max 8 options, deadline at most 60 days ahead, max 50 open-or-answered items per connection, max 200 new items per connection per rolling 24 hours
  (identical re-asks do not count). Answer form: 4000 characters.
- Cron Triggers (`wrangler.jsonc`): `17 3 * * *` retention — deletes done/withdrawn items older than 90 days and jobs
  without a report for 7 days and no run still ahead; `0 6 * * *` and `0 7 * * *` the daily reminder (see "Deadlines"). The optional `*/15 * * * *` schedule retries cloud answer events. Other schedules run retention.
  Open and answered items are never purged. KV records expire by TTL.
- The Access JWKS is cached for 10 minutes, refreshed single-flight with exponential backoff, and never used when
  older than 6 hours (the inbox then fails closed until the certs endpoint is reachable again).
- `/authorize` deliberately omits a strict Cross-Origin-Opener-Policy so connector popups keep `window.opener`;
  all other human pages send `same-origin`.

## Contributing and security

Issues and pull requests are welcome; CI runs the type check, all tests and a secret scan. Please report security
problems privately as described in [SECURITY.md](SECURITY.md), not in a public issue.

## License

[MIT](LICENSE)
