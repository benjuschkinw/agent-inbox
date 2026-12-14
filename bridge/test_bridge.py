import os
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
from uuid import uuid4

import inbox


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory()
        self.addCleanup(self.home.cleanup)
        self.rows = []
        self.calls = []
        self.a, self.b = str(uuid4()), str(uuid4())
        self.bridge = inbox.Bridge(Path(self.home.name), self.rpc, True)
        self.addCleanup(self.bridge.db.close)

    def rpc(self, method, params):
        if method == 'inbox/pending':
            return [x.copy() for x in self.rows]
        if method == 'inbox/delivery':
            changed = []
            for row in self.rows:
                if row['id'] in params['ids'] and row['route'] == params['route']:
                    if row['state'] == ('waiting' if params['state'] == 'waking' else 'waking'):
                        row.update(state=params['state'])
                        changed.append(row['id'])
            return {'changed': changed}
        self.calls.append(params)
        route = params['_meta']['agent-inbox/route']
        if params['name'] == 'ask':
            self.rows.append(dict(id=str(uuid4()), route=route, state='open'))
        return {'content': [{'text': '{}'}]}

    def call(self, sid, name='ask', agent='codex'):
        return self.bridge.request(agent, sid, self.home.name, name, {})

    def test_only_origin_continues_and_batches_once(self):
        self.call(self.a)
        self.call(self.b)
        self.call(self.a)
        self.assertNotEqual(self.rows[0]['route'], self.rows[1]['route'])
        self.assertNotIn(self.a, str(self.calls))
        self.rows[0]['state'] = self.rows[2]['state'] = 'waiting'
        self.bridge.refresh()
        self.assertEqual(self.call(self.b, 'stop'), 'wait')
        self.assertEqual(self.call(self.a, 'stop'), 'wake')
        self.assertEqual(self.call(self.a, 'stop'), 'idle')
        self.assertEqual([x['state'] for x in self.rows], ['waking', 'open', 'waking'])
        self.call(self.a, 'check_answers')
        self.assertEqual(self.calls[-1]['_meta']['agent-inbox/route'], self.rows[0]['route'])

    def test_closed_recovery_and_failure(self):
        self.call(self.a, agent='claude')
        self.call(self.a, 'end', 'claude')
        self.rows[0]['state'] = 'waiting'
        with patch.object(inbox, 'resume', side_effect=OSError) as launch:
            self.bridge.refresh()
            self.bridge.refresh()
            launch.assert_called_once_with('claude', self.a, self.home.name)
        self.assertEqual(self.rows[0]['state'], 'failed')

    def test_no_unknown_or_disallowed_resume(self):
        self.bridge.resume_closed = False
        self.call(self.a)
        self.call(self.a, 'end')
        self.rows[0]['state'] = 'waiting'
        self.rows.append(dict(id=str(uuid4()), route='0'*64, state='waiting'))
        with patch.object(inbox, 'resume') as launch:
            self.bridge.refresh()
            launch.assert_not_called()
        self.assertEqual(self.rows[0]['state'], 'failed')
        self.assertEqual(self.rows[1]['state'], 'waiting')

    def test_abandoned_wake_is_visible_after_restart_and_never_duplicated(self):
        self.call(self.a)
        self.rows[0].update(state='waiting')
        self.bridge.refresh()
        self.assertEqual(self.call(self.a, 'stop'), 'wake')
        self.rows[0].update(stale=1)
        restarted = inbox.Bridge(Path(self.home.name), self.rpc, True)
        self.addCleanup(restarted.db.close)
        restarted.refresh()
        self.assertEqual(self.rows[0]['state'], 'failed')
        self.assertEqual(restarted.request('codex', self.a, self.home.name, 'stop', {}), 'idle')

    def test_missing_stop_hook_becomes_visible_and_does_not_spawn(self):
        self.call(self.a)
        self.rows[0].update(state='waiting')
        with patch.object(inbox.time, 'time', return_value=10**11), patch.object(inbox, 'resume') as launch:
            self.bridge.refresh()
            launch.assert_not_called()
        self.assertEqual(self.rows[0]['state'], 'failed')

    def test_daemon_first_after_sleep_or_restart(self):
        for restart in (False, True):
            with self.subTest(restart=restart):
                sid = str(uuid4())
                self.call(sid)
                self.assertEqual(self.call(sid, 'stop'), 'wait')
                self.rows[-1].update(state='waiting')
                with patch.object(inbox.time, 'time', return_value=10**11):
                    if restart:
                        self.bridge = inbox.Bridge(Path(self.home.name), self.rpc)
                        self.addCleanup(self.bridge.db.close)
                    self.bridge.refresh()
                    self.assertEqual(self.call(sid, 'stop'), 'wake')
                    self.assertEqual(self.call(sid, 'stop'), 'idle')

    def test_slow_resume_is_not_failed_until_process_exits(self):
        self.call(self.a)
        self.call(self.a, 'end')
        self.rows[0].update(state='waiting')
        with patch.object(inbox, 'resume') as launch:
            self.bridge.refresh()
            self.rows[0].update(stale=1)
            launch.return_value.poll.return_value = None
            self.bridge.refresh()
            self.assertEqual(self.rows[0]['state'], 'waking')
            launch.return_value.poll.return_value = 1
            self.bridge.refresh()
            self.assertEqual(self.rows[0]['state'], 'failed')
            launch.assert_called_once()

    def test_closed_session_cannot_be_claimed_by_an_old_waiter(self):
        self.call(self.a)
        self.rows[0].update(state='waiting')
        self.bridge.refresh()
        self.call(self.a, 'end')
        self.assertEqual(self.call(self.a, 'stop'), 'idle')
        self.assertEqual(self.rows[0]['state'], 'waiting')

    def test_session_identity_must_be_unambiguous(self):
        for env in [{}, {'CODEX_THREAD_ID':'--last'}, {'CODEX_THREAD_ID':self.a,'CLAUDE_CODE_SESSION_ID':self.b}]:
            with patch.dict(os.environ,env,clear=True), self.assertRaises(ValueError):
                inbox.identity()
        with patch.dict(os.environ,{'CLAUDE_CODE_SESSION_ID':self.a},clear=True):
            self.assertEqual(inbox.identity(),('claude',self.a))
