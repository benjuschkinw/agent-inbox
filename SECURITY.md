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
- The workers.dev hostname keeps Cloudflare's Browser Integrity Check on; it cannot be turned off there.
