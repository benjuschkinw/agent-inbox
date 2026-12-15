# Security

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting ("Security" tab, "Report a vulnerability") instead of a public
issue. Include the affected path or tool, steps to reproduce and the impact you expect.

## What the design protects

- **The inbox is only yours.** `/inbox` and `/authorize` sit behind a Cloudflare Access application, and the Worker
  verifies the Access JWT again (RS256 signature against your team's certs, issuer, audience, expiry, e-mail
  allow-list). A missing or misconfigured value keeps the inbox closed; it never falls open.
- **Agents are separated.** Each connection only sees and changes its own questions and jobs. Agent credentials never
  work on human routes, and Access cookies never grant MCP access.
- **Agent access expires, and can be cut.** An access token lives one hour, a grant 90 days without use and at most
  **180 days from the consent that created it** — a refresh cannot slide that horizon, so a leaked refresh token
  cannot be kept alive indefinitely. Refresh tokens rotate on every refresh. Clients can revoke their own tokens
  (RFC 7009, at the token endpoint), and "Disconnect" in the inbox revokes everything a connection holds. See
  [README: Token lifetimes and revocation](README.md#token-lifetimes-and-revocation).
- **An answer is not a permission.** There is no tool that answers on your behalf, and every tool description tells the
  agent that an answer never authorizes sending, deleting, merging, deploying or any other irreversible action.
- **Agent text is untrusted.** Everything an agent sends is length-limited, rejected if it contains control or
  bidirectional-override characters, and HTML-escaped. Pages run with a strict Content Security Policy (no inline
  script, nonce-only styles).
- **Forms are CSRF-protected** (Origin check plus a double-submit token).
- **Push notifications show no question text** on the lock screen, only which agent asks.
- **Voice input is not stored**: audio passes through memory to Workers AI and is discarded.

## What it does not protect

- Your questions are stored unencrypted in your own D1 database; anyone with access to your Cloudflare account can
  read them. Agents should not put secrets (passwords, tokens, keys, full account numbers) into questions.
- Dynamic client registration (`/oauth/register`) is open by design, because connectors need it. Consider a Cloudflare
  rate-limit rule on that path.
- A revoked or expired grant does not retroactively hide what the agent already read. Revocation and the 180-day
  horizon cut future access; they are not a confidentiality guarantee about past answers.
- Replaying an older refresh token is not treated as a breach signal: the OAuth library answers `invalid_grant` but
  does not revoke the grant, so a stolen-token race is not detected, only limited by rotation and the horizon.
- The OAuth and MCP endpoints reflect the request's `Origin` in `Access-Control-Allow-Origin` and never send
  `Access-Control-Allow-Credentials`. Bearer tokens are not ambient credentials: a browser attaches none by itself, so
  a page can only reach `/mcp` with a token it already holds, and reflection gives it nothing it could not do with a
  direct request. Set `MCP_ALLOWED_ORIGINS` if you want `/mcp` to refuse browser requests from other origins anyway.
- The workers.dev hostname keeps Cloudflare's Browser Integrity Check on; it cannot be turned off there.

## Cloud answer events

Event delivery is opt-in. OAuth connections can subscribe only to their own ordinary questions.
A static token cannot register callbacks. The original consent, grant, question and expiry are
checked before dispatch. Disconnecting removes the connection and its subscriptions. Cloudflare KV
can take time to propagate token changes. Requests already in flight cannot be recalled.

Only HTTPS callbacks on `chatgpt.com`, `openai.com` and their subdomains are accepted. Keep the
Worker's public-only fetch policy enabled. The Worker rejects redirects, requires a signed
challenge exchange and signs each event. No question text, answer, token or local session ID
is sent in the event. The receiving chat reads the answer separately using its OAuth connection.
Multiple chats on the same connection share its permissions. A question ID is a filter, not an
additional authorization boundary.

D1 holds subscription and retry metadata. Callback URLs and provider-issued signing secrets are
short-lived protocol state in the existing OAuth KV binding under separate random keys. They expire
with the subscription (five-minute minimum, seven-day maximum per renewal). Restrict administrator
access to both stores. Never log webhook requests, responses or connector credentials.
