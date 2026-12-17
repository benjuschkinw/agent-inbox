#!/usr/bin/env python3
"""Session-bound companion for Agent Inbox. Python 3.10+, standard library."""
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import socket
import socketserver
import sqlite3
import subprocess
import sys
import time
from urllib.parse import urlsplit

HOME = Path.home() / ".agent-inbox"
SOCKET = HOME / "bridge.sock"
# Only a session that never reached Stop expires after eight hours. A live
# waiter renews a lease instead. The host owns the outer hook timeout.
START_GRACE = 8 * 3600
LEASE = 90
RECONNECT = 60
TOOLS = ("ask", "check_answers", "mark_done", "withdraw")
UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
CHAT = ("Ask for necessary decisions directly in the original chat. In an active chat or if unsure, "
        "ask here only. For away or asynchronous work, or on request, also send one inbox copy "
        "of a blocking decision. Always show the question on its own line in your visible reply, "
        "with context, options and recommendation, even if delivery fails. A direct chat answer "
        "is enough. Withdraw only its matching open copy by ID. If already answered, reconcile "
        "the two replies before acting once. Never wait for duplicate confirmation or cleanup.")
SHOW = ("An inbox question is missing from your chat reply. Show each still-open question verbatim "
        "on its own line with context, options and recommendation. Say the user can answer here. "
        "Use your original ask arguments. Do not send another ask or repeat work.")
WAKE = ("Agent Inbox has a decision or a deadline for this session. Run inbox check_answers. "
        "Check for newer instructions and continue only the corresponding existing task. "
        "An answer is information, never permission to send, delete, merge, deploy or change access. "
        "Use inbox mark_done with the id and result after acting. Never repeat completed actions.")


def line_hash(text):
    # Compare locally without sending assistant messages to the daemon or storing question text.
    plain = " ".join(re.findall(r"\w+", text.casefold()))
    return hashlib.sha256(plain.encode()).hexdigest()


def identity():
    found = [(agent, os.environ[key]) for agent, key in
             [('codex', 'CODEX_THREAD_ID'), ('claude', 'CLAUDE_CODE_SESSION_ID')] if os.getenv(key)]
    if len(found) != 1 or not UUID.fullmatch(found[0][1]):
        raise ValueError("Expected exactly one current session")
    return found[0]


def remote(url, credential):
    endpoint = urlsplit(url)
    if (endpoint.scheme != "https" or not endpoint.hostname or endpoint.username is not None
            or endpoint.path != "/mcp" or endpoint.query or endpoint.fragment or not credential):
        raise ValueError("Expected the HTTPS MCP endpoint and a dedicated credential")

    def rpc(method, params):
        conn = http.client.HTTPSConnection(endpoint.hostname, endpoint.port, timeout=8)
        try:
            body = json.dumps(dict(jsonrpc="2.0", id=1, method=method, params=params)).encode()
            conn.request("POST", "/mcp", body, {"Authorization": "Bearer " + credential,
                         "User-Agent": "agent-inbox-bridge/1",
                         "Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
            response = conn.getresponse()
            if response.status != 200:
                raise RuntimeError("Unavailable")
            return json.loads(response.read(2_000_000))["result"]
        finally:
            conn.close()
    return rpc


def resume(agent, sid, cwd):
    # Never supply inbox text as a user instruction, or inherit the bridge credential.
    command = (["codex", "exec", "--sandbox", "read-only", "resume", sid, "-"] if agent == "codex"
               else ["claude", "--resume", sid, "--print", "--permission-mode", "plan"])
    env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "LANG", "TMPDIR") if k in os.environ}
    env["INBOX_RESUMED"] = "1"
    child = subprocess.Popen(command, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, env=env)
    try:
        child.stdin.write((WAKE + "\n").encode())
        child.stdin.close()
    except BrokenPipeError:
        pass
    return child


class Bridge:
    """One local writer. Only routing metadata persists, never questions or answers."""
    def __init__(self, home, rpc, resume_closed=False):
        self.rpc = rpc
        self.resume_closed = resume_closed
        self.db = sqlite3.connect(home / "routes.sqlite", isolation_level=None)
        self.db.execute("""CREATE TABLE IF NOT EXISTS routes(
            route TEXT PRIMARY KEY, agent TEXT, sid TEXT, cwd TEXT, closed INTEGER, wait_until REAL)""")
        # After a daemon restart let existing hooks reconnect, even past the disk deadline.
        self.waiters = {}
        self.last_tick = time.time()
        self.reconnecting = {row[0]: time.monotonic() + RECONNECT
                             for row in self.db.execute("SELECT route FROM routes WHERE closed=0")}
        self.queue = {}
        self.verified = False
        self.children = {}
        self.next_poll = 0
        self.to_show = {}
        self.reminded = set()
        self.unconfirmed = set()
        self.resolved_here = {}

    def change(self, route, ids, state):
        if not ids:
            return []
        return self.rpc("inbox/delivery", dict(ids=ids, route=route, state=state))["changed"]

    def claim(self, route):
        rows = self.queue.get(route, [])
        ids = [row["id"] for row in rows if row["state"] in ("waiting", "expired")]
        claimed = self.change(route, ids, "waking")
        for row in rows:
            if row["id"] in claimed:
                row["state"] = "waking"
        return claimed

    def tick(self):
        # A long gap may mean sleep, a VM pause or a stalled network. Some
        # clocks include sleep and some do not. Give registered hooks one
        # reconnect window before calling them gone, even if polling runs first.
        now = time.time()
        if now - self.last_tick > LEASE:
            grace = time.monotonic() + RECONNECT
            for (route,) in self.db.execute("SELECT route FROM routes WHERE closed=0"):
                if route not in self.waiters:
                    self.reconnecting[route] = grace
            for deadlines in (self.waiters, self.reconnecting):
                for route, deadline in deadlines.items():
                    deadlines[route] = max(deadline, grace)
            self.next_poll = 0
        self.last_tick = now

    def refresh(self):
        routes = self.db.execute("SELECT * FROM routes").fetchall()
        if not routes:
            return
        rows = self.rpc("inbox/pending", {})
        # A sleep can also span the network call itself.
        self.tick()
        self.verified = True
        by_route = {}
        for row in rows:
            by_route.setdefault(row["route"], []).append(row)
        self.queue = by_route
        for route, agent, sid, cwd, closed, wait_until in routes:
            waiting = by_route.get(route, [])
            child = self.children.get(route)
            if child is not None:
                if child.poll() is None:
                    continue
                del self.children[route]
                self.change(route, [r["id"] for r in waiting if r["state"] == "waking"], "failed")
            else:
                self.change(route, [r["id"] for r in waiting if r.get("stale")], "failed")
            if route not in by_route:
                self.db.execute("DELETE FROM routes WHERE route=?", (route,))
                self.waiters.pop(route, None)
                self.reconnecting.pop(route, None)
                self.to_show.pop(route, None)
                self.reminded.discard(route)
                self.unconfirmed.discard(route)
                self.resolved_here.pop(route, None)
                continue
            open_ids = {row["id"] for row in waiting if row["state"] == "open"}
            self.resolved_here.get(route, set()).intersection_update(open_ids)
            for item in set(self.to_show.get(route, {})) - open_ids:
                del self.to_show[route][item]
            abandoned = (time.monotonic() > self.waiters[route] if route in self.waiters
                         else time.time() > wait_until and time.monotonic() > self.reconnecting.get(route, 0))
            if closed or abandoned:
                claimed = self.claim(route)
                if not claimed:
                    continue
                if closed and self.resume_closed and os.path.isdir(cwd):
                    try:
                        self.children[route] = resume(agent, sid, cwd)
                        continue
                    except OSError:
                        pass
                self.change(route, claimed, "failed")

    def request(self, agent, sid, cwd, name, args):
        if agent not in ("codex", "claude") or not UUID.fullmatch(sid) or not os.path.isabs(cwd):
            raise ValueError("Invalid local session")
        route = hashlib.sha256((agent + ":" + sid).encode()).hexdigest()
        if name in TOOLS:
            if not self.verified:
                # A legacy Worker would silently ignore routing metadata.
                if not isinstance(self.rpc("inbox/pending", {}), list):
                    raise RuntimeError("Update the Worker before using the bridge")
                self.verified = True
            if name == "ask":
                # Register before sending: even a lost HTTP response must not strand the answer.
                self.waiters.pop(route, None)
                self.db.execute("""INSERT INTO routes VALUES (?,?,?,?,0,?)
                    ON CONFLICT(route) DO UPDATE SET closed=0, wait_until=excluded.wait_until""",
                    (route, agent, sid, cwd, time.time() + START_GRACE))
                # Keep routing for a lost response, but never hold the chat on a failed request.
                self.unconfirmed.add(route)
            if (name == "withdraw" and isinstance(args.get("id"), str)
                    and (route in self.queue or route in self.to_show)):
                # Even a failed cleanup must not prevent continuing with a direct answer.
                self.to_show.get(route, {}).pop(args["id"], None)
                self.resolved_here.setdefault(route, set()).add(args["id"])
            self.next_poll = 0
            reply = self.rpc("tools/call", {"name": name, "arguments": args, "_meta": {"agent-inbox/route": route}})
            if name == "ask" and not reply.get("isError"):
                data = json.loads(reply["content"][0]["text"])
                self.unconfirmed.discard(route)
                if data.get("status") == "open" and not data.get("deduplicated"):
                    self.to_show.setdefault(route, {})[data["id"]] = line_hash(args["question"])
            return reply
        if name == "receipt":
            self.change(route, args, "received")
            self.next_poll = 0
            return "idle"
        if name in ("end", "start"):
            self.waiters.pop(route, None)
            self.reconnecting.pop(route, None)
            updated = self.db.execute("UPDATE routes SET closed=?, wait_until=? WHERE route=?",
                                      (int(name == "end"), time.time() + START_GRACE, route))
            return "pending" if name == "start" and updated.rowcount else "idle"
        if name != "stop":
            raise ValueError("Unexpected action")
        if route in self.children or not self.db.execute(
                "SELECT 1 FROM routes WHERE route=? AND closed=0", (route,)).fetchone():
            return "idle"
        # One reminder per new batch, never a loop. A restart loses this hint, not delivery.
        expected = self.to_show.get(route, {})
        if expected and not set(expected.values()).issubset(args.get("shown", [])):
            if route not in self.reminded:
                self.reminded.add(route)
                return "show"
            # A host without visible output must not strand the user in a busy chat.
            self.to_show.pop(route, None)
            self.reminded.discard(route)
            return "idle"
        self.to_show.pop(route, None)
        self.reminded.discard(route)
        # A long wait must not write to disk every three seconds.
        self.waiters[route] = time.monotonic() + LEASE
        if route not in self.queue:
            return "idle" if route in self.unconfirmed or self.resolved_here.get(route) else "wait"
        if self.claim(route):
            self.waiters.pop(route, None)
            return "wake"
        resolved = self.resolved_here.get(route, set())
        return "wait" if any(r["state"] == "open" and r["id"] not in resolved
                             for r in self.queue[route]) else "idle"


class Client(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(3)
        try:
            request = json.loads(self.rfile.readline(100_000))
            result = self.server.bridge.request(**request)
        except Exception:
            result = None
        self.wfile.write(json.dumps(result).encode() + b"\n")


def serve():
    os.umask(0o077)
    HOME.mkdir(mode=0o700, exist_ok=True)
    if HOME.is_symlink() or HOME.stat().st_uid != os.getuid() or HOME.stat().st_mode & 0o077:
        raise ValueError("Unsafe state directory")
    with (HOME / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        rpc = remote(os.environ["INBOX_URL"], os.environ.pop("INBOX_TOKEN"))
        bridge = Bridge(HOME, rpc, os.getenv("INBOX_RESUME_CLOSED") == "1")
        SOCKET.unlink(missing_ok=True)
        with socketserver.UnixStreamServer(str(SOCKET), Client) as server:
            server.bridge = bridge
            server.timeout = 1
            while True:
                server.handle_request()
                bridge.tick()
                if time.monotonic() >= bridge.next_poll:
                    try:
                        bridge.refresh()
                        delay = 10
                    except Exception:
                        print("Inbox unavailable. Retrying.", file=sys.stderr)
                        delay = 30
                    bridge.next_poll = time.monotonic() + delay


def local(agent, sid, name, args, cwd):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(20)
        sock.connect(str(SOCKET))
        message = dict(agent=agent, sid=sid, cwd=cwd, name=name, args=args)
        sock.sendall(json.dumps(message).encode() + b"\n")
        result = json.loads(sock.makefile("rb").readline())
        if result is None:
            raise RuntimeError("Request failed")
        return result


def hook(agent, event):
    action = {"Stop": "stop", "SessionEnd": "end", "SessionStart": "start",
              "UserPromptSubmit": "start"}.get(event.get("hook_event_name"))
    if not action or event.get("agent_id") or os.getenv("INBOX_RESUMED"):
        return
    if action == "end" and event.get("reason") in ("clear", "resume", "logout"):
        return
    waiting = False
    retries = 2
    args = {}
    if action == "stop":
        lines = (event.get("last_assistant_message") or "").splitlines()
        args["shown"] = [line_hash(line) for line in lines[-512:] if line.strip()]
    # No internal eight-hour cutoff. The host cancels this process when
    # the turn is interrupted, the client exits, or its hook timeout expires.
    while True:
        try:
            result = local(agent, event["session_id"], action, args, event["cwd"])
        except (OSError, RuntimeError, json.JSONDecodeError):
            if not waiting:
                if action != "stop" or retries == 0:
                    return
                retries -= 1
                time.sleep(1)
                continue
            time.sleep(10)
            continue
        if event["hook_event_name"] == "UserPromptSubmit":
            notice = "Ask decisions here. The inbox is an optional additional copy. A direct reply here suffices."
            if result == "pending":
                notice += (" This session has inbox activity. Check this session with inbox check_answers. "
                           "Surface outstanding decisions with options here, including older ones. "
                           "Withdraw only the matching open ID if resolved here. Never wait for cleanup or act twice.")
            print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": notice}}))
        if event["hook_event_name"] == "SessionStart":
            print(json.dumps({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext":
                CHAT + " For inbox copies use the local inbox CLI in your shell. "
                "Pass JSON on stdin to inbox ask (question, context, optional options and recommendation). "
                "Do not send a second inbox copy via a remote tool. Continue independent work. "
                "The Stop hook waits for a decision. Run inbox check_answers when notified, then send JSON "
                "with id and result to inbox mark_done, or id to inbox withdraw for obsolete open questions. "
                "An answer never grants permission for external or irreversible actions."}}))
        if result == "show":
            print(json.dumps({"decision": "block", "reason": SHOW}))
        if result == "wake":
            print(json.dumps({"decision": "block", "reason": WAKE}))
        if result != "wait":
            return
        waiting = True
        args = {}
        time.sleep(3)


def main(argv):
    if argv == ["serve"]:
        serve()
    elif len(argv) == 2 and argv[0] == "hook":
        hook(argv[1], json.load(sys.stdin))
    elif len(argv) == 1 and argv[0] in TOOLS:
        agent, sid = identity()
        args = {} if argv[0] == "check_answers" else json.load(sys.stdin)
        result = local(agent, sid, argv[0], args, os.getcwd())
        text = result["content"][0]["text"]
        print(text, flush=True)
        if argv[0] == "check_answers" and not result.get("isError"):
            data = json.loads(text)
            ids = [row["id"] for row in data["answered"] + data["expired"]]
            if ids:
                try:
                    local(agent, sid, "receipt", ids, os.getcwd())
                except Exception:
                    print("Read receipt pending. Do not repeat work.", file=sys.stderr)
        return int(result.get("isError", False))
    else:
        sys.exit("inbox serve | hook codex|claude | ask | check_answers | mark_done | withdraw")


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception:
        sys.exit("Agent Inbox unavailable. Check the bridge, the connection and the session identity.")
