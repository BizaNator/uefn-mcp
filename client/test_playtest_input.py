"""Atomic playtest input contracts on inert OS doubles; never touches a desktop."""
import copy
import unittest
from unittest.mock import patch
import uefn_cu_bridge as bridge


class ScopedInput(unittest.TestCase):
    def setUp(self):
        self.identity = dict(hwnd='101', pid=42, process_started='123',
                             executable='FortniteClient-Win64-Shipping.exe',
                             rect=[-100, 50, 800, 600], owner_chain=[])
        self.events, self.clock, self.foreground = [], 10.0, '101'
        self.patches = []
        doubles = {
            '_SCOPED_SHOT_INPUT': {},
            '_WIN': True, 'desktop_problem': lambda: None,
            '_capture_window_identity': lambda hwnd: copy.deepcopy(self.identity),
            '_input_foreground_root': lambda: self.foreground,
            '_input_window_at_point_root': lambda x, y: self.foreground,
            '_input_modifiers_down': lambda: False,
            '_input_post_close': lambda hwnd: self.events.append(('close', hwnd)),
            'key_event': lambda vk, up=False: self.events.append(('key', vk, up)),
            'unicode_event': lambda unit, up=False: self.events.append(('text', unit, up)),
            '_mouse': lambda flags: self.events.append(('mouse', flags)),
            'move_abs': lambda x, y: self.events.append(('move', x, y)),
        }
        for name, value in doubles.items():
            p = patch.object(bridge, name, value, create=True); p.start(); self.patches.append(p)
        for name, value in [('monotonic', lambda: self.clock), ('sleep', self.sleep)]:
            p = patch.object(bridge.time, name, value); p.start(); self.patches.append(p)
        bridge._SCOPED_SHOTS['fixture'] = copy.deepcopy(self.identity)
        bridge._SHOTS.add(-100, 50, 0.5, sid='fixture')
        # This is capture evidence, not a replacement for dispatch or policy logic.
        bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300, target='fortnite')

    def tearDown(self):
        bridge._SCOPED_SHOTS.pop('fixture', None)
        bridge._SCOPED_SHOT_INPUT.pop('fixture', None)
        for p in reversed(self.patches): p.stop()

    def sleep(self, seconds):
        self.clock += seconds

    def call(self, action, **kw):
        return bridge._run_one(dict(cmd='window_input', shot='fixture',
                                    window={'hwnd': '101', 'pid': 42, 'process_started': '123'}, action=action, **kw))

    def test_click_maps_capture_coordinates_and_consumes_input_shot(self):
        out = self.call({'type': 'click', 'x': 50, 'y': 25})
        self.assertTrue(out['ok'], out)
        self.assertIn(('move', 0, 100), self.events)
        self.assertEqual(self.events[-2:], [('mouse', 2), ('mouse', 4)])
        again = self.call({'type': 'click', 'x': 50, 'y': 25})
        self.assertFalse(again['ok']); self.assertIn('shot_stale', again['error'])

    def test_stale_capture_focus_loss_and_rect_drift_refuse_without_input(self):
        for change in ('age', 'focus', 'rect', 'generation'):
            with self.subTest(change=change):
                self.clock, self.foreground = 10.0, '101'
                self.identity['rect'][0] = -100; self.identity['process_started'] = '123'
                if change == 'age': self.clock = 14.0
                if change == 'focus': self.foreground = '999'
                if change == 'rect': self.identity['rect'][0] = -99
                if change == 'generation': self.identity['process_started'] = '124'
                out = self.call({'type': 'key', 'key': 'w'})
                self.assertFalse(out['ok'], out); self.assertEqual(self.events, [])

    def test_hold_releases_key_when_owner_changes_focus(self):
        def interrupt(seconds):
            self.clock += seconds; self.foreground = '999'
        with patch.object(bridge.time, 'sleep', interrupt):
            out = self.call({'type': 'hold', 'key': 'w', 'ms': 1000})
        self.assertFalse(out['ok'], out)
        self.assertEqual(self.events, [('key', 87, False), ('key', 87, True)])

    def test_limits_reject_hotkeys_text_controls_and_outside_capture(self):
        for action in [{'type': 'key', 'key': 'win'}, {'type': 'key', 'key': 'alt'},
                       {'type': 'hold', 'key': 'w', 'ms': 2001}, {'type': 'text', 'text': 'x'*129},
                       {'type': 'text', 'text': 'x\n'}, {'type': 'click', 'x': 400, 'y': 2},
                       {'type': 'key', 'key': 'w', 'hotkey': ['ctrl']}]:
            out = self.call(action)
            self.assertFalse(out['ok'], action); self.assertEqual(self.events, [])

    def test_normal_close_is_fortnite_only_and_not_an_exit_verdict(self):
        out = self.call({'type': 'close_client'})
        self.assertTrue(out['ok'], out); self.assertEqual(out['outcome'], 'close_requested')
        self.assertEqual(self.events, [('close', '101')])

    def test_uefn_close_is_refused(self):
        self.identity['executable'] = 'UnrealEditorFortnite-Win64-Shipping.exe'
        bridge._SCOPED_SHOTS['fixture'] = copy.deepcopy(self.identity)
        bridge._SCOPED_SHOT_INPUT['fixture']['target'] = 'uefn'
        out = self.call({'type': 'close_client'})
        self.assertFalse(out['ok']); self.assertEqual(self.events, [])


if __name__ == '__main__':
    unittest.main()
