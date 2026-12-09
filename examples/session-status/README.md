# Session status hook (Running tab)

`agent-inbox-status` is a small hook for **Claude Code** and **Codex** that lists your *interactive* sessions on the
inbox's "Running" tab, so you can see from your phone which sessions are working and which finished their turn.
It uses the inbox's own MCP tools `report_status` / `clear_status` over a static token
(see "Static token" in the main README). Python 3, standard library only, macOS or Linux.

| Event | What the Running tab shows |
| --- | --- |
| `UserPromptSubmit` | the session as **running** ("working") |
| `Stop` | the session as **paused**: "turn finished – continue in Claude Code, not here" (answering happens in the agent, not in the inbox) |
| `SessionEnd` | the entry is removed |

Housekeeping: paused sessions disappear after 12 h without activity, running ones after 48 h, at most 25 sessions are
listed (the server allows 30 jobs per connection). Headless Claude runs (`claude -p`, SDK; `CLAUDE_CODE_ENTRYPOINT`
starting with `sdk`) are skipped. The hook always exits 0 and never blocks or fails a session.

## Privacy: what ends up in a title

The server sees one title per session: `<main repo name>: <session title>`, where the session title is Claude Code's own
custom title from the transcript, else the first non-empty line of your prompt (injected `<tag>...</tag>` blocks are
skipped). A line that mentions something secret-like (password, token, key, OTP, IBAN, ... plus German equivalents)
or contains a long token-like string or number is never sent; the title is then just the repo name. This is a
best-effort filter, not a guarantee: **titles are derived from your prompts, so only point this at an inbox you trust**.
Nothing else from the session (no transcript, no file contents) is sent.

## Install

1. Mint a static token and put **only its hash** into the server's `STATIC_TOKEN_HASHES` (one label per agent, e.g.
   `claude-sessions` and `codex-sessions`; see the main README) and redeploy:

   ```sh
   umask 077
   mkdir -p ~/.config/agent-inbox
   openssl rand -hex 32 | tr -d '\n' > ~/.config/agent-inbox/claude.token
   shasum -a 256 < ~/.config/agent-inbox/claude.token   # -> the value for STATIC_TOKEN_HASHES
   ```

   Repeat with `codex.token` for Codex. The hook only accepts a token of exactly 64 lowercase hex characters (that is
   what `openssl rand -hex 32` prints) in a regular file you own with **mode 0600**; anything else is refused.
   Use `AGENT_INBOX_TOKEN_FILE` to point elsewhere. On macOS you may instead set `AGENT_INBOX_KEYCHAIN_SERVICE` and store
   the token as a generic password (service = that value, account = `claude` or `codex`).

2. Copy the script somewhere stable and make it executable:

   ```sh
   install -m 755 examples/session-status/agent-inbox-status ~/.local/bin/agent-inbox-status
   ```

3. Tell it where your inbox lives (https only). Put it in the environment your agent starts with, e.g. in your shell
   profile: `export AGENT_INBOX_URL=https://inbox.example.com`

4. Register the hooks.

   **Claude Code**, `~/.claude/settings.json`:

   ```json
   {
     "hooks": {
       "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "~/.local/bin/agent-inbox-status --agent claude", "timeout": 3 }] }],
       "Stop":             [{ "hooks": [{ "type": "command", "command": "~/.local/bin/agent-inbox-status --agent claude", "timeout": 3 }] }],
       "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "~/.local/bin/agent-inbox-status --agent claude", "timeout": 3 }] }]
     }
   }
   ```

   **Codex**, `~/.codex/hooks.json`:

   ```json
   {
     "hooks": {
       "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "~/.local/bin/agent-inbox-status --agent codex", "timeout": 3 }] }],
       "Stop":             [{ "hooks": [{ "type": "command", "command": "~/.local/bin/agent-inbox-status --agent codex", "timeout": 3 }] }]
     }
   }
   ```

   Codex asks you to **trust new hooks** the first time it sees them; approve it once, otherwise the hook never runs.
   Adjust the snippets if your agent version uses a different hooks schema, and merge them with hooks you already have.

## How it works

The hook itself only records the wanted state in `~/.local/state/agent-inbox-status/` under a file lock (bounded 1.5 s
wait) and starts a detached worker (`--flush`, fresh interpreter, hard 60 s deadline). One worker at a time syncs one item
per pass and saves the result immediately; an item is marked unsynced *before* it is sent, so a lost response is
re-sent. A local budget of 400 reports per hour stays below the server's 600. Requests use https only, never follow
redirects, ignore proxy settings and accept a response only if it is a valid JSON-RPC 2.0 result (`id` 1, `result.content`
list, no `isError`). `errors.log` in the state directory holds fixed categories only (never the token or server text).

## Test

```sh
python3 -m unittest discover -s examples/session-status -p 'test_*.py'
```
