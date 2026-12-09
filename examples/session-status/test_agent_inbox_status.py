import importlib.machinery
import importlib.util
import io
import json
import os
import stat
import tempfile
import unittest
import urllib.error
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
loader = importlib.machinery.SourceFileLoader("agent_inbox_status", os.path.join(HERE, "agent-inbox-status"))
spec = importlib.util.spec_from_loader("agent_inbox_status", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)

TOKEN = "a" * 64


class Titles(unittest.TestCase):
    def test_plain_prompt(self):
        self.assertEqual(m.make_title("", "fix the build", "app"), "app: fix the build")

    def test_secret_words_and_shapes_fall_back_to_project(self):
        for prompt in ["my password is hunter2", "use token abc", "Zugangsdaten prüfen", "call 123456789",
                       "value Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4", "abcd-efgh-ijkl"]:
            self.assertEqual(m.make_title("", prompt, "app"), "app", prompt)

    def test_injected_tag_blocks_skipped(self):
        prompt = "<system-reminder>token secret\nmore</system-reminder>\n<command-name>x\nreal task here"
        self.assertEqual(m.make_title("", prompt, "app"), "app: real task here")

    def test_only_tags_gives_project(self):
        self.assertEqual(m.make_title("", "<a>hello</a>", "app"), "app")

    def test_forbidden_characters_removed(self):
        self.assertEqual(m.make_title("", "fix \u202etxet\u0007 now", "ap\u0000p"), "app: fix txet now")
        self.assertEqual(m.clean("a\ufeffb\x7fc \t d"), "abc d")

    def test_truncated(self):
        self.assertEqual(len(m.make_title("", "word " * 100, "app")), m.TITLE_MAX)


class Transitions(unittest.TestCase):
    def fresh(self):
        return {"jobs": {}, "clear": [], "reports": []}

    def ev(self, name, sid="s1", **kw):
        return dict(hook_event_name=name, session_id=sid, _title="app: t", _project="app", **kw)

    def test_run_stop_end(self):
        s = self.fresh()
        m.record("claude", self.ev("UserPromptSubmit"), s, 1000)
        key = m.job_key("claude", "s1")
        self.assertEqual(s["jobs"][key]["state"], "running")
        m.record("claude", self.ev("Stop"), s, 1010)
        self.assertEqual(s["jobs"][key]["state"], "waiting")
        m.record("claude", self.ev("SessionEnd"), s, 1020)
        self.assertNotIn(key, s["jobs"])
        self.assertEqual(s["clear"], [key])

    def test_stop_without_start_is_ignored(self):
        s = self.fresh()
        m.record("claude", self.ev("Stop"), s, 1000)
        self.assertEqual(s["jobs"], {})

    def test_resume_cancels_queued_removal(self):
        s = self.fresh()
        key = m.job_key("claude", "s1")
        s["clear"].append(key)
        m.record("claude", self.ev("UserPromptSubmit"), s, 1000)
        self.assertEqual(s["clear"], [])

    def test_expiry(self):
        s = self.fresh()
        m.record("claude", self.ev("UserPromptSubmit", sid="a"), s, 0)
        m.record("claude", self.ev("UserPromptSubmit", sid="b"), s, 0)
        m.record("claude", self.ev("Stop", sid="b"), s, 0)
        m.record("claude", self.ev("UserPromptSubmit", sid="c"), s, m.IDLE_HOURS * 3600 + 1)
        ka, kb = m.job_key("claude", "a"), m.job_key("claude", "b")
        self.assertIn(ka, s["jobs"])  # running: lives 48 h
        self.assertNotIn(kb, s["jobs"])  # waiting: 12 h
        self.assertIn(kb, s["clear"])
        m.record("claude", self.ev("Stop", sid="c"), s, m.RUNNING_HOURS * 3600 + 2)
        self.assertNotIn(ka, s["jobs"])

    def test_max_jobs(self):
        s = self.fresh()
        for i in range(m.MAX_JOBS + 3):
            m.record("codex", self.ev("UserPromptSubmit", sid=f"s{i}"), s, 100 + i)
        self.assertEqual(len(s["jobs"]), m.MAX_JOBS)
        self.assertEqual(len(s["clear"]), 3)

    def test_pending(self):
        s = self.fresh()
        m.record("claude", self.ev("UserPromptSubmit"), s, 1000)
        self.assertTrue(m.pending(s))
        e = next(iter(s["jobs"].values()))
        e["synced"] = [e["title"], e["state"]]
        self.assertFalse(m.pending(s))


def resp(obj):
    r = mock.MagicMock()
    r.read.return_value = json.dumps(obj).encode() if not isinstance(obj, bytes) else obj
    r.__enter__.return_value = r
    return r


GOOD = {"jsonrpc": "2.0", "id": 1, "result": {"content": []}}


class Envelope(unittest.TestCase):
    def call(self, payload):
        with mock.patch.object(m.OPENER, "open", return_value=resp(payload)) as op:
            m.call("https://x.example/mcp", TOKEN, "report_status", {"job": "j"})
            return op

    def test_good(self):
        op = self.call(GOOD)
        req = op.call_args[0][0]
        self.assertEqual(req.get_header("Authorization"), "Bearer " + TOKEN)

    def test_bad_envelopes(self):
        bad = [
            {**GOOD, "jsonrpc": "1.0"}, {**GOOD, "id": 2}, {**GOOD, "id": True}, {**GOOD, "id": "1"},
            {"jsonrpc": "2.0", "id": 1, "result": {"content": [], "isError": True}},
            {"jsonrpc": "2.0", "id": 1, "result": {}}, {"jsonrpc": "2.0", "id": 1, "result": {"content": "x"}},
            {**GOOD, "error": {"code": -32000, "message": "x"}}, [], {},
        ]
        for payload in bad:
            with self.assertRaises(m.Rejected, msg=str(payload)):
                self.call(payload)

    def test_invalid_json_raises(self):
        with self.assertRaises(ValueError):
            self.call(b"")

    def test_error_text_not_logged(self):
        with self.assertRaises(m.Rejected) as cm:
            self.call({**GOOD, "error": {"code": -32000, "message": "echo " + TOKEN}})
        self.assertNotIn(TOKEN, str(cm.exception))
        self.assertEqual(m.describe(urllib.error.HTTPError("u", 403, "m" + TOKEN, {}, None)), "HTTP 403")
        self.assertEqual(m.describe(ValueError(TOKEN)), "ValueError")


class Config(unittest.TestCase):
    def test_endpoint(self):
        for url, want in [("https://inbox.example.com", "https://inbox.example.com/mcp"),
                          ("https://inbox.example.com/", "https://inbox.example.com/mcp"),
                          ("http://inbox.example.com", ""), ("", ""), ("https://u:p@h.example", ""),
                          ("https://h.example/?q=1", ""), ("https://h.example:99999", "")]:
            with mock.patch.dict(os.environ, {"AGENT_INBOX_URL": url}):
                self.assertEqual(m.endpoint(), want, url)

    def test_token_file_mode(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "t")
            with open(p, "w") as f:
                f.write(TOKEN + "\n")
            os.chmod(p, 0o644)
            with self.assertRaises(m.Rejected):
                m.token_from_file(p)
            os.chmod(p, 0o600)
            self.assertEqual(m.token_from_file(p), TOKEN)
            link = os.path.join(d, "l")
            os.symlink(p, link)
            with self.assertRaises(OSError):
                m.token_from_file(link)


class Sync(unittest.TestCase):
    def test_sync_reports_then_marks_synced_and_sends_paused(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(m, "STATE_DIR", d):
            tf = os.path.join(d, "tok")
            with open(tf, "w") as f:
                f.write(TOKEN)
            os.chmod(tf, 0o600)
            env = {"AGENT_INBOX_URL": "https://x.example", "AGENT_INBOX_TOKEN_FILE": tf}
            with mock.patch.dict(os.environ, env):
                m.update_state("claude", lambda s: m.record(
                    "claude", {"hook_event_name": "UserPromptSubmit", "session_id": "s", "_title": "p: t", "_project": "p"}, s, 1))
                m.update_state("claude", lambda s: m.record("claude", {"hook_event_name": "Stop", "session_id": "s"}, s, 2))
                with mock.patch.object(m.OPENER, "open", return_value=resp(GOOD)) as op:
                    self.assertTrue(m.sync_once("claude"))
                    sent = json.loads(op.call_args[0][0].data)["params"]["arguments"]
                self.assertEqual(sent["state"], "paused")
                self.assertIn("continue in Claude Code", sent["note"])
                state = m.update_state("claude", lambda s: None)
                self.assertFalse(m.pending(state))
                self.assertEqual(len(state["reports"]), 1)

    def test_failure_keeps_pending_and_logs_category_only(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(m, "STATE_DIR", d):
            tf = os.path.join(d, "tok")
            with open(tf, "w") as f:
                f.write(TOKEN)
            os.chmod(tf, 0o600)
            env = {"AGENT_INBOX_URL": "https://x.example", "AGENT_INBOX_TOKEN_FILE": tf}
            with mock.patch.dict(os.environ, env):
                m.update_state("codex", lambda s: m.record(
                    "codex", {"hook_event_name": "UserPromptSubmit", "session_id": "s", "_title": "p: t", "_project": "p"}, s, 1))
                with mock.patch.object(m.OPENER, "open", side_effect=urllib.error.HTTPError("u", 500, TOKEN, {}, None)):
                    self.assertFalse(m.sync_once("codex"))
                self.assertTrue(m.pending(m.update_state("codex", lambda s: None)))
                with open(os.path.join(d, "errors.log")) as fh:
                    log = fh.read()
                self.assertIn("HTTP 500", log)
                self.assertNotIn(TOKEN, log)

    def test_config_failure_does_not_burn_budget(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(m, "STATE_DIR", d):
            with mock.patch.dict(os.environ, {"AGENT_INBOX_URL": ""}):
                m.update_state("claude", lambda s: m.record(
                    "claude", {"hook_event_name": "UserPromptSubmit", "session_id": "s", "_title": "p: t", "_project": "p"}, s, 1))
                for _ in range(5):
                    self.assertFalse(m.sync_once("claude"))
                state = m.update_state("claude", lambda s: None)
                self.assertEqual(state["reports"], [])
                self.assertTrue(m.pending(state))

    def test_invalid_token_not_sent(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(m, "STATE_DIR", d):
            tf = os.path.join(d, "tok")
            with open(tf, "w") as f:
                f.write("not-a-token")
            os.chmod(tf, 0o600)
            env = {"AGENT_INBOX_URL": "https://x.example", "AGENT_INBOX_TOKEN_FILE": tf}
            with mock.patch.dict(os.environ, env):
                m.update_state("claude", lambda s: m.record(
                    "claude", {"hook_event_name": "UserPromptSubmit", "session_id": "s", "_title": "p: t", "_project": "p"}, s, 1))
                with mock.patch.object(m.OPENER, "open") as op:
                    self.assertFalse(m.sync_once("claude"))
                    op.assert_not_called()


if __name__ == "__main__":
    unittest.main()
