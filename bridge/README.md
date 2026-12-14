# Continue the chat that asked

This optional companion is for a trusted, single-user Mac running Codex or Claude Code. The existing remote
MCP connection still works independently. Only questions sent via **`inbox ask`** use this path. ChatGPT,
Dots, scheduled agents and ordinary MCP calls still need to check for answers themselves.

## What happens

1. A SessionStart hook teaches the agent the local commands. The CLI reads the current session ID from
   `CODEX_THREAD_ID` or `CLAUDE_CODE_SESSION_ID`. Missing or ambiguous identity fails closed. A private
   Unix socket connects it to the daemon. The daemon records the session ID, agent and working directory
   locally. The Worker receives a hash of the agent and session, never the path or raw session ID.
2. While there are outstanding routes the daemon polls `inbox/pending` about every ten seconds. One
   request covers all sessions. The response carries only IDs and states. No model is called to poll.
   A network outage leaves questions in the database. While the Mac sleeps, delivery waits.
3. At the end of the turn, the synchronous Stop hook waits up to eight hours for outstanding questions.
   The chat may look busy. Other chats are independent. When answers arrive, the daemon atomically claims
   the ready questions in that session. The hook returns a fixed continuation asking the same chat to run
   `inbox check_answers`. It never inserts your answer into a command or a new user prompt.
4. The CLI prints the result and sends an item-specific receipt. History separates waiting, notification,
   retrieval and the result recorded by `inbox mark_done`. Retrieval means the CLI returned the answer,
   not that the model applied it. An expired question wakes the chat for its stated fallback.
5. The daemon does not replay uncertain launches. After five minutes without a receipt the next successful
   poll marks the attempt failed unless a tracked resume process is still running. Continue that chat and run `inbox check_answers` to recover. The same
   command works after an interruption or hook timeout. Use the original provider and session.

## Setup

Apply the D1 migrations through `0009_delivery.sql` before updating the Worker. Use a new static connection
for this daemon only, following the [static token instructions](../README.md#configuration).
To leave existing connections untouched, choose an unused `inbox-bridge` label and set the separate
`BRIDGE_TOKEN_HASH` Worker secret to the lowercase SHA-256 hex of a newly generated token. Do not
also add it to `STATIC_TOKEN_HASHES`. A conflicting hash or label disables all static connections.
Remove `BRIDGE_TOKEN_HASH` to revoke this connection. The daemon needs the original token.
Keep the credential in your secret manager. Only the daemon needs it. Sessions on this computer share
one trust boundary. Routing prevents accidental mix-ups, not malicious local processes or misuse by
anyone with the same credential. Use a separate device credential and OS account for a different owner.

Install the executable on your PATH. Use Python 3.10 or later. No Python packages are needed.

```sh
install -d -m 700 ~/.agent-inbox
install -d ~/.local/bin
install -m 700 bridge/inbox.py ~/.local/bin/inbox
```

Have your secret manager run `inbox serve` with `INBOX_URL` (the full HTTPS URL ending in `/mcp`)
and `INBOX_TOKEN` in the environment. The daemon stores local routing metadata in
`~/.agent-inbox/routes.sqlite`. It listens only on `~/.agent-inbox/bridge.sock`.

For login startup on macOS, use [the LaunchAgent template](local.agent-inbox.plist).
Replace `/ABSOLUTE/PATH/TO/launcher` with your own trusted executable that starts the daemon in the
foreground via your secret manager. Give it a PATH containing Python, inbox and your agent clients.
The launcher must not log credentials or start an interactive login. For example, with 1Password CLI
and an already configured identity, its final command can be
`exec op run --env-file="$HOME/.agent-inbox/bridge.env" -- "$HOME/.local/bin/inbox" serve`.
The environment file holds the public URL and only an `op://` reference for the credential.
Keep it out of the repo. Install the customized plist in `~/Library/LaunchAgents` and load it with
`launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.agent-inbox.plist"`.
Use `launchctl bootout "gui/$(id -u)/local.agent-inbox"` to stop it.

Merge these entries into the existing hook arrays in `~/.codex/hooks.json`. In
`~/.claude/settings.json` use the same entries with `hook claude` in each command instead of
`hook codex`. Preserve existing hooks and review any trust prompt in the client. The agent's shell
needs access to the local socket and `inbox` on PATH. No approval or sandbox setting needs to be
disabled. If the client cannot access the socket, keep using the normal remote workflow.

```json
{
  "hooks": {
    "SessionStart": [{"hooks":[{"type":"command","command":"~/.local/bin/inbox hook codex","timeout":5}]}],
    "UserPromptSubmit": [{"hooks":[{"type":"command","command":"~/.local/bin/inbox hook codex","timeout":5}]}],
    "Stop": [{"hooks":[{"type":"command","command":"~/.local/bin/inbox hook codex","timeout":29100}]}],
    "SessionEnd": [{"hooks":[{"type":"command","command":"~/.local/bin/inbox hook codex","timeout":3}]}]
  }
}
```

**Closed sessions** stay closed by default. Optional `INBOX_RESUME_CLOSED=1` on the daemon enables a
restricted CLI resume following SessionEnd. This may incur model usage. Codex uses read-only mode and
Claude Code uses plan mode. These modes can limit further work or prevent access to the socket.
Neither adapter can guarantee that a desktop window will refresh. Codex can send the same end event
for closing, archiving and deleting a thread. Leave this option off if those must stay distinct.
A missing project, unsuccessful resume or unconfirmed receipt requires manual pickup in the original
chat. A force-quit without an end event leaves the question waiting. The bridge never selects the most
recent chat. It does not grant permission to send, merge, delete or deploy.

## Local verification

Run `python3 -B -m unittest discover -s bridge` and `npm test` from the repository root.
A minimal question from an agent shell is:

```sh
printf '%s\n' '{"question":"Which test should I fix first?","context":"Two tests are flaky.","options":["Checkout","Search"]}' | inbox ask
```

After retrieval use `inbox mark_done` with a JSON object containing `id` and `result` on stdin.
Use `inbox withdraw` with `id` for an obsolete open question. Never put secrets into questions or answers.
