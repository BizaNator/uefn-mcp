import importlib.util
from pathlib import Path
import threading
import unittest

spec = importlib.util.spec_from_file_location('lifecycle', Path(__file__).parents[2] / 'client/relay-v2/relay_lifecycle.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class Tests(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.calls = []
        self.binding = ('project', 1, 'lane', 3)
        self.engine = module.Lifecycle(lambda p: self.binding, lambda p: self.calls.append(p) or 'saved', lambda: self.now)
        self.payload = {'protocol': 2, 'request_id': 'request-1', 'operation': 'save_assets', 'assets': ['/Owned'], 'timeout': 1}
    def test_timeout_prevents_execution(self):
        r = self.engine.submit(self.payload); self.now = 1; self.engine.drain()
        self.assertEqual(r.state, 'expired'); self.assertEqual(self.calls, [])
    def test_disconnect_cancel_prevents_execution(self):
        r = self.engine.submit(self.payload); self.engine.cancel(r.request_id); self.engine.drain()
        self.assertEqual(r.state, 'cancelled'); self.assertEqual(self.calls, [])
    def test_dedupe_executes_once(self):
        r = self.engine.submit(self.payload); self.assertIs(r, self.engine.submit(dict(self.payload)))
        self.engine.drain(); self.assertIs(r, self.engine.submit(self.payload)); self.assertEqual(len(self.calls), 1)
    def test_changed_payload_id_rejected(self):
        self.engine.submit(self.payload)
        with self.assertRaisesRegex(ValueError, 'changed payload'): self.engine.submit({**self.payload, 'assets': ['/Other']})
    def test_generation_change_rejected_at_start(self):
        r = self.engine.submit(self.payload); self.binding = ('other', 2, 'lane', 4); self.engine.drain()
        self.assertEqual(r.state, 'rejected'); self.assertEqual(self.calls, [])
    def test_missing_authority_fails_closed(self):
        engine = module.Lifecycle(dispatch=lambda p: self.fail('must not execute'))
        self.assertEqual(engine.submit(self.payload).state, 'rejected')
    def test_failed_enqueue_admission_is_terminal_and_replayed(self):
        def unavailable(_payload):
            raise RuntimeError('private adapter detail')

        self.engine.authorize = unavailable
        denied = self.engine.submit(self.payload)
        self.assertEqual(denied.state, 'rejected')
        self.assertEqual(denied.result, 'trusted authority/dispatcher unavailable')
        self.engine.authorize = lambda _payload: self.binding
        self.assertIs(self.engine.submit(self.payload), denied)
        self.engine.drain()
        self.assertEqual(self.calls, [])

    def test_enqueue_authorization_does_not_renew_timeout(self):
        def authorize(p): self.now = 2; return self.binding
        self.engine.authorize = authorize
        r = self.engine.submit(self.payload); self.engine.drain()
        self.assertEqual(r.deadline, 1); self.assertEqual(r.state, 'expired'); self.assertEqual(self.calls, [])
    def test_expiry_during_authorization_rejected(self):
        r = self.engine.submit(self.payload)
        def authorize(p): self.now = 2; return self.binding
        self.engine.authorize = authorize; self.engine.drain()
        self.assertEqual(r.state, 'expired'); self.assertEqual(self.calls, [])
    def test_payload_is_snapshot(self):
        r = self.engine.submit(self.payload); self.payload['assets'].append('/Other')
        self.engine.drain(); self.assertEqual(self.calls[0]['assets'], ['/Owned'])
    def test_running_cancel_not_rollback(self):
        started, finish = threading.Event(), threading.Event()
        def dispatch(p): started.set(); finish.wait(2); return 'done'
        self.engine.dispatch = dispatch; r = self.engine.submit(self.payload)
        worker = threading.Thread(target=self.engine.drain); worker.start(); self.assertTrue(started.wait(1))
        reply = self.engine.cancel(r.request_id); self.assertEqual(reply['state'], 'running'); self.assertTrue(reply['outcome_unknown'])
        finish.set(); worker.join(2); self.assertEqual(r.state, 'completed')
    def test_untyped_or_save_all_rejected(self):
        for op in ['exec', 'save_all', 'legacy_exec']:
            with self.assertRaises(ValueError): self.engine.submit({**self.payload, 'operation': op})
    def test_malformed_timeout_rejected(self):
        for timeout in [0, -1, float('nan'), float('inf'), True, 301]:
            with self.assertRaises(ValueError): self.engine.submit({**self.payload, 'timeout': timeout})
    def test_queue_state_survives_rearm_reference(self):
        r = self.engine.submit(self.payload); rearmed = self.engine
        self.now = 2; rearmed.drain(); self.assertEqual(r.state, 'expired'); self.assertEqual(self.calls, [])
    def test_bounded_records(self):
        self.engine.limit = 1; self.engine.submit(self.payload)
        with self.assertRaisesRegex(ValueError, 'capacity'): self.engine.submit({**self.payload, 'request_id': 'request-2'})
    def test_terminal_retention_prunes(self):
        self.engine.submit(self.payload); self.engine.drain(); self.now = 301
        self.engine.submit({**self.payload, 'request_id': 'request-2'}); self.assertNotIn('request-1', self.engine.requests)

if __name__ == '__main__': unittest.main()
