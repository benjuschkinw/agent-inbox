---
title: "Referrer-Policy no-referrer makes the strict Origin CSRF check reject every real form POST"
date: 2026-12-07
category: security-issues
module: html security headers / csrf
problem_type: security_issue
component: authentication
symptoms:
  - "Live consent and answer forms returned 403 (\"bad origin\") in a real browser"
  - "All unit and integration tests passed, because they set the Origin header themselves"
root_cause: config_error
resolution_type: code_fix
severity: high
tags: [csrf, origin, referrer-policy, fetch-spec, cloudflare-workers, forms]
---

# Referrer-Policy no-referrer makes the strict Origin CSRF check reject every real form POST

## Problem
`securityHeaders()` in `src/html.ts` sent `Referrer-Policy: no-referrer`. `checkCsrf()` in `src/csrf.ts` requires `Origin === publicOrigin(env)`. In a real browser, every same-origin form POST (OAuth consent, inbox answer) was rejected. The OAuth flow could not be completed.

## Symptoms
- The first live OAuth consent submit returned 403.
- The test suite was green. The helpers set `Origin` explicitly, so the browser behaviour never ran.

## What Didn't Work
- Reading the server code alone. The check was correct; the faulty input came from the browser.

## Solution
Use `same-origin` instead of `no-referrer` (PR #2):

```ts
// src/html.ts, securityHeaders()
"Referrer-Policy": "same-origin",
```

`tests/xss.test.ts` now asserts `same-origin` and explains why `no-referrer` must not come back.

## Why This Works
The Fetch spec algorithm "append a request `Origin` header" serializes the origin as `null` for non-GET/HEAD requests whose mode is not `cors` (form navigations included) when the referrer policy is `no-referrer`. Requests in `cors` mode, such as a default `fetch()` POST, keep their origin, so script-driven requests can pass while plain forms fail. With `no-referrer`, a same-origin `<form method=post>` therefore sends `Origin: null`, and a strict equality check fails. `same-origin` keeps the real Origin on same-origin requests. It still sends no referrer to other sites, so the consent query string does not leak.

## Prevention
- Whenever the Referrer-Policy changes, or a strict Origin check is added, submit one real form in a real browser against the deployed or dev Worker. Request-level tests that set `Origin` by hand cannot catch this class of bug.

## Related Issues
- Fix: same-origin Referrer-Policy plus a regression assertion in the tests.
