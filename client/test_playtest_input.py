"""Atomic playtest input contracts on inert OS doubles; never touches a desktop."""
import copy
from contextlib import contextmanager
import unittest
from unittest.mock import patch
import uefn_cu_bridge as bridge
import uefn_virtual_gamepad as gamepad


class ScopedInput(unittest.TestCase):
    def setUp(self):
        self.identity = dict(hwnd='101', pid=42, process_started='123',
                             executable='FortniteClient-Win64-Shipping.exe',
                             rect=[-100, 50, 800, 600], owner_chain=[])
        self.events, self.clock, self.foreground = [], 10.0, '101'
        self.cursor = (0, 0)
        self.patches = []
        doubles = {
            '_SCOPED_SHOT_INPUT': {},
            '_WIN': True, 'desktop_problem': lambda: None,
            '_capture_window_identity': lambda hwnd: copy.deepcopy(self.identity),
            '_input_foreground_root': lambda: self.foreground,
            '_input_window_at_point_root': lambda x, y: self.foreground,
            '_input_modifiers_down': lambda: False,
            '_input_mouse_buttons_down': lambda: False,
            '_input_mouse_capture_root': lambda: None,
            '_input_post_close': lambda hwnd: self.events.append(('close', hwnd)),
            'key_event': lambda vk, up=False: self.events.append(('key', vk, up)),
            'unicode_event': lambda unit, up=False: self.events.append(('text', unit, up)),
            '_mouse': lambda flags: self.events.append(('mouse', flags)),
            'move_abs': self.move,
            'cursor_pos': lambda: self.cursor,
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

    def move(self, x, y):
        self.cursor = (x, y)
        self.events.append(('move', x, y))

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
                # The age check is opt-in: an explicit limit still refuses stale input.
                out = self.call({'type': 'key', 'key': 'w'}, **({'max_age_ms': 3000} if change == 'age' else {}))
                self.assertFalse(out['ok'], out); self.assertEqual(self.events, [])

    def test_window_input_accepts_configured_age_15000(self):
        # BMON-1646 regression: the runner may send UEFN_PLAYTEST_INPUT_MAX_AGE_MS (e.g. 15000).
        self.clock = 14.0  # the shot is 4 s old: refused at the default 3000, accepted at 15000
        out = self.call({'type': 'key', 'key': 'w'}, max_age_ms=15000)
        self.assertTrue(out['ok'], out)
        self.assertEqual([e[0] for e in self.events], ['key', 'key'])
        with patch.object(bridge, '_WIN', False):
            caps = bridge._do_ping({})['capabilities']
        # Optional age (absent = off); input_max_age_ms is only the type bound for explicit values.
        self.assertIs(caps['input_max_age_optional'], True)
        self.assertEqual(caps['input_max_age_ms'], bridge.INPUT_MAX_AGE_LIMIT_MS)

    def test_window_input_age_bounds_and_identity_still_enforced_at_15000(self):
        for age in (0, 2**31, 1.5, '15000'):
            with self.subTest(age=age):
                bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300, target='fortnite')
                out = self.call({'type': 'key', 'key': 'w'}, max_age_ms=age)
                self.assertFalse(out['ok'], out); self.assertIn('invalid_capture_age', out['error'])
        bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300, target='fortnite')
        self.clock, self.identity['process_started'] = 14.0, '124'
        out = self.call({'type': 'key', 'key': 'w'}, max_age_ms=15000)
        self.assertFalse(out['ok'], out); self.assertEqual(self.events, [])
        self.identity['process_started'] = '123'; self.clock = 26.0
        bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300, target='fortnite')
        out = self.call({'type': 'key', 'key': 'w'}, max_age_ms=15000)
        self.assertFalse(out['ok'], out); self.assertEqual(self.events, [])

    def test_unset_max_age_accepts_a_frame_older_than_three_seconds(self):
        self.clock = 70.0  # 60 s after capture
        out = self.call({'type': 'key', 'key': 'w'})
        self.assertTrue(out['ok'], out)
        self.assertEqual(self.events, [('key', 87, False), ('key', 87, True)])

    def test_explicit_max_age_is_enforced_at_any_value(self):
        self.clock = 20.0
        out = self.call({'type': 'key', 'key': 'w'}, max_age_ms=9999)
        self.assertEqual(out.get('error'), 'shot_stale'); self.assertEqual(self.events, [])
        bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300, target='fortnite')
        self.assertTrue(self.call({'type': 'key', 'key': 'w'}, max_age_ms=60000)['ok'])

    def test_invalid_max_age_refuses(self):
        for bad in (0, -1, 1.5, '3000', True, 2**31):
            self.assertEqual(self.call({'type': 'key', 'key': 'w'}, max_age_ms=bad).get('error'), 'invalid_capture_age', bad)
        self.assertEqual(self.events, [])

    def test_limit_off_still_refuses_focus_identity_and_executable_changes(self):
        for change in ('focus', 'generation', 'pid', 'executable'):
            with self.subTest(change=change):
                saved, self.foreground = copy.deepcopy(self.identity), '101'
                if change == 'focus': self.foreground = '999'
                if change == 'generation': self.identity['process_started'] = '124'
                if change == 'pid': self.identity['pid'] = 43
                if change == 'executable': self.identity['executable'] = 'notepad.exe'
                self.clock = 70.0
                out = self.call({'type': 'key', 'key': 'w'})
                self.identity = saved
                self.assertFalse(out['ok'], out); self.assertEqual(self.events, [])
                self.assertIn(out['error'], ('window_focus_changed', 'window_identity_changed'))

    def test_ptt_hold_length_has_no_2s_cap_and_y_is_allowed(self):
        out = self.call({'type': 'ptt', 'key': 'y', 'ms': 12000})
        self.assertTrue(out['ok'], out)
        self.assertAlmostEqual(self.clock, 22.0)
        self.assertEqual(self.events, [('key', ord('Y'), False), ('key', ord('Y'), True)])
        with patch.object(bridge, '_WIN', False):
            caps = bridge._do_ping({})['capabilities']
        self.assertEqual(caps['hold_max_ms'], bridge.HOLD_MS_TYPE_BOUND)
        self.assertIs(caps['input_cancel'], True)

    def test_hold_bounds_keep_type_bound_and_mouse_gamepad_limits(self):
        for action in ({'type': 'ptt', 'key': 'y', 'ms': 0}, {'type': 'hold', 'key': 'w', 'ms': bridge.HOLD_MS_TYPE_BOUND + 1},
                       {'type': 'ptt', 'key': 'y', 'ms': 1.5}):
            bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300, target='fortnite')
            self.assertEqual(self.call(action).get('error'), 'invalid_hold_duration', action)
        self.assertEqual(self.events, [])

    def test_input_cancel_releases_a_held_key_at_the_next_tick(self):
        ticks = []

        def cancel_midway(seconds):
            self.sleep(seconds)
            ticks.append(seconds)
            if len(ticks) == 3:
                # The lock-free command, as sent on a second bridge connection during the hold.
                self.assertEqual(bridge._run_one({'cmd': 'input_cancel', 'input_id': 'in-1'}), {'ok': True, 'cancel_requested': True, 'input_id': 'in-1'})

        with patch.object(bridge.time, 'sleep', cancel_midway):
            out = self.call({'type': 'ptt', 'key': 'y', 'ms': 30000}, input_id='in-1')
        self.assertEqual(out.get('error'), 'input_cancelled'); self.assertEqual(out.get('outcome'), 'partial_or_unknown')
        self.assertEqual(self.events, [('key', ord('Y'), False), ('key', ord('Y'), True)])
        self.assertLess(self.clock, 10.2)

    def test_input_cancel_only_reaches_its_own_input_id(self):
        bridge._run_one({'cmd': 'input_cancel', 'input_id': 'in-other'})
        out = self.call({'type': 'ptt', 'key': 'y', 'ms': 500}, input_id='in-2')
        self.assertTrue(out['ok'], out)
        bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.5, width=400, height=300, target='fortnite')
        bridge._run_one({'cmd': 'input_cancel', 'input_id': 'in-3'})
        self.events.clear()
        out = self.call({'type': 'ptt', 'key': 'y', 'ms': 500}, input_id='in-3')
        self.assertEqual(out.get('error'), 'input_cancelled'); self.assertEqual(self.events, [])
        for bad in ({'cmd': 'input_cancel'}, {'cmd': 'input_cancel', 'input_id': 'x' * 65}, {'cmd': 'input_cancel', 'input_id': 'a b'},
                    {'cmd': 'input_cancel', 'input_id': 'ok', 'extra': 1}):
            self.assertFalse(bridge._run_one(bad)['ok'], bad)

    def test_input_status_confirms_the_guarded_key_down_then_the_release(self):
        seen = []

        def observe(seconds):
            self.sleep(seconds)
            seen.append(bridge._run_one({'cmd': 'input_status', 'input_id': 'in-s'})['state'])

        self.assertEqual(bridge._run_one({'cmd': 'input_status', 'input_id': 'in-s'})['state'], 'pending')
        with patch.object(bridge.time, 'sleep', observe):
            out = self.call({'type': 'ptt', 'key': 'y', 'ms': 200}, input_id='in-s')
        self.assertTrue(out['ok'], out)
        self.assertTrue(seen and set(seen) == {'held'}, seen)
        self.assertEqual(bridge._run_one({'cmd': 'input_status', 'input_id': 'in-s'})['state'], 'released')
        with patch.object(bridge, '_WIN', False):
            self.assertIs(bridge._do_ping({})['capabilities']['input_status'], True)

    def test_input_status_never_reports_held_when_the_press_is_refused(self):
        for change in ('focus', 'focus_after_press'):
            with self.subTest(change=change):
                self.events.clear(); self.foreground = '101'
                bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300, target='fortnite')
                iid = 'in-r-' + change.replace('_', '-')
                if change == 'focus':
                    self.foreground = '999'
                    out = self.call({'type': 'ptt', 'key': 'y', 'ms': 200}, input_id=iid)
                    self.assertEqual(self.events, [])
                else:
                    def lose_focus(vk, up=False):
                        self.events.append(('key', vk, up))
                        if not up:
                            self.foreground = '999'
                    with patch.object(bridge, 'key_event', lose_focus):
                        out = self.call({'type': 'ptt', 'key': 'y', 'ms': 200}, input_id=iid)
                    self.assertEqual(self.events, [('key', ord('Y'), False), ('key', ord('Y'), True)])
                self.assertEqual(out.get('error'), 'window_focus_changed')
                self.assertNotEqual(bridge._run_one({'cmd': 'input_status', 'input_id': iid})['state'], 'held')

    def test_long_ptt_still_releases_on_focus_loss(self):
        def interrupt(seconds):
            self.sleep(seconds)
            if self.clock > 15:
                self.foreground = '999'
        with patch.object(bridge.time, 'sleep', interrupt):
            out = self.call({'type': 'ptt', 'key': 'y', 'ms': 60000})
        self.assertEqual(out.get('error'), 'window_focus_changed')
        self.assertEqual(self.events, [('key', ord('Y'), False), ('key', ord('Y'), True)])

    def test_hold_releases_key_when_owner_changes_focus(self):
        def interrupt(seconds):
            self.clock += seconds; self.foreground = '999'
        with patch.object(bridge.time, 'sleep', interrupt):
            out = self.call({'type': 'hold', 'key': 'w', 'ms': 1000})
        self.assertFalse(out['ok'], out)
        self.assertEqual(self.events, [('key', 87, False), ('key', 87, True)])

    def test_mouse_hold_releases_when_the_point_is_occluded(self):
        hit = ['101']

        def occlude(seconds):
            self.sleep(seconds)
            hit[0] = '999'

        with patch.object(bridge, '_input_window_at_point_root', lambda x, y: hit[0]), \
             patch.object(bridge.time, 'sleep', occlude):
            out = self.call({'type': 'mouse_hold', 'x': 50, 'y': 25, 'button': 'right', 'ms': 500})
        self.assertEqual(out.get('error'), 'input_point_occluded')
        self.assertEqual(self.events, [('move', 0, 100), ('mouse', 8), ('mouse', 16)])

    def test_mouse_hold_refuses_when_cursor_cannot_reach_the_guarded_point(self):
        with patch.object(bridge, 'move_abs', lambda x, y: None):
            out = self.call({'type': 'mouse_hold', 'x': 50, 'y': 25, 'button': 'right', 'ms': 500})
        self.assertEqual(out.get('error'), 'input_cursor_moved')
        self.assertEqual(self.events, [])

    def test_ptt_uses_the_bounded_key_hold(self):
        out = self.call({'type': 'ptt', 'key': 'v', 'ms': 500})
        self.assertTrue(out['ok'], out)
        self.assertAlmostEqual(self.clock, 10.5)
        self.assertEqual(self.events, [('key', 86, False), ('key', 86, True)])

    def test_gamepad_focus_loss_neutralizes_and_removes_the_fortnite_target(self):
        @contextmanager
        def target():
            self.events.append('attach')
            try:
                yield lambda report: self.events.append(bytes(report).hex())
            finally:
                self.events.append('remove')

        def interrupt(seconds):
            self.sleep(seconds)
            self.foreground = '999'

        with patch.object(gamepad, 'x360_target', target), \
             patch.object(bridge, '_gamepad_worker', bridge._dispatch_gamepad), \
             patch.object(bridge.time, 'sleep', interrupt):
            out = self.call({'type': 'gamepad', 'state': {'buttons': ['dpad_right', 'a'],
                            'left_trigger': 255, 'right_stick': [-32768, 32767]}, 'ms': 500})
        self.assertEqual(out.get('error'), 'window_focus_changed')
        self.assertEqual(self.events, ['attach', '0810ff00000000000080ff7f', '00'*12, 'remove'])

    def use_console_shot(self):
        self.identity.update(executable='XboxPcApp.exe', window_class='FixtureApp', cloaked=False,
                             package_family='Microsoft.GamingApp_8wekyb3d8bbwe')
        bridge._SCOPED_SHOTS['fixture'] = copy.deepcopy(self.identity)
        bridge._SCOPED_SHOT_INPUT['fixture'].update(target='xbox', roi=[0, 0, 800, 600], scale=.5)
        for name in ('_guard_xbox_focus', '_guard_xbox_point'):
            guard = patch.object(bridge, name, lambda *_: None, create=True)
            guard.start()
            self.addCleanup(guard.stop)

    def test_console_shot_accepts_key_click_and_text_input(self):
        # Bridge v9: Xbox shots take input like any other allow-listed window; the identity,
        # foreground and hit-test guards still apply.
        for action in ({'type': 'key', 'key': 'w'}, {'type': 'click', 'x': 0, 'y': 0},
                       {'type': 'text', 'text': 'test'}):
            with self.subTest(action=action):
                bridge._SCOPED_SHOTS['fixture'] = copy.deepcopy(self.identity)
                bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300, target='fortnite')
                self.use_console_shot()
                self.events.clear()
                out = self.call(action)
                self.assertTrue(out.get('ok'), out)
                self.assertEqual(out.get('outcome'), 'input_sent')
                self.assertTrue(self.events, action)

    def test_console_frame_age_setting_and_shared_host_focus_refuse(self):
        self.use_console_shot()
        self.clock += 4
        out = self.call({'type': 'key', 'key': 'w'}, max_age_ms=3000)
        self.assertEqual(out.get('error'), 'shot_stale')
        self.assertEqual(self.events, [])
        self.clock -= 4
        with patch.object(bridge, '_guard_xbox_focus', side_effect=ValueError('window_focus_changed')):
            out = self.call({'type': 'key', 'key': 'w'})
        self.assertEqual(out.get('error'), 'window_focus_changed')
        self.assertEqual(self.events, [])
        with patch.object(bridge, '_guard_xbox_point', side_effect=ValueError('input_point_occluded')):
            out = self.call({'type': 'click', 'x': 0, 'y': 0})
        self.assertEqual(out.get('error'), 'input_point_occluded')
        self.assertEqual(self.events, [])

    def xbox_pointer(self, gesture, **fields):
        return bridge._run_one(dict(cmd='xbox_pointer', shot='fixture', gesture=gesture, **fields))

    def test_legacy_xbox_pointer_actions_validate_target_and_preserve_old_shot(self):
        self.use_console_shot()
        shot = bridge._SCOPED_SHOT_INPUT["fixture"]
        shot.update(roi=[10, 20, 780, 550], width=390, height=275)
        self.clock += 45
        moves = [
            (dict(cmd="click", x=5, y=6), "clicked"),
            (dict(cmd="move", x=5, y=6), "pos"),
            (dict(cmd="scroll", x=5, y=6, clicks=1), "at"),
            (dict(cmd="drag", x1=5, y1=6, x2=7, y2=8, duration=0), "from"),
        ]
        with patch.dict(bridge._XBOX_LEGACY_SHOTS, {"fixture": shot}), patch.object(
                bridge, "M_WHEEL", 0x800, create=True), patch.object(
                bridge, "_mouse", lambda flags, data=None: self.events.append((flags, data))):
            for action, field in moves:
                request = dict(action, shot="fixture")
                with self.subTest(command=action["cmd"]):
                    self.foreground = "900"
                    answer = bridge._run_one(request)
                    self.assertEqual(answer["error"], "window_focus_changed", answer)
                    self.assertEqual(self.events, [])
                    self.foreground = self.identity["hwnd"]
                    answer = bridge._run_one(request)
                    self.assertEqual(answer.get(field), [-80, 82], answer)
                    self.assertTrue(self.events)
                    self.events.clear()
            self.assertTrue(self.xbox_pointer("move", x=5, y=6)["ok"])
            self.assertEqual(self.xbox_pointer("move", x=5, y=6)["error"], "shot_stale")
            result = bridge._run_one({"cmd": "move", "shot": "fixture", "x": 5, "y": 6})
            self.assertEqual(result["pos"], [-80, 82])

    def test_xbox_pointer_moves_and_wheels_only_from_verified_crop(self):
        self.use_console_shot()
        bridge._SCOPED_SHOT_INPUT['fixture'].update(roi=[10, 20, 780, 550], width=390, height=275)
        result = self.xbox_pointer('move', x=5, y=6)
        self.assertEqual(result, {'ok': True, 'pos': [-80, 82]})
        self.assertEqual(self.xbox_pointer('move', x=5, y=6)['error'], 'shot_stale')
        bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300)
        self.use_console_shot()
        with patch.object(bridge, 'M_WHEEL', 0x800, create=True), patch.object(
                bridge, '_mouse', lambda flags, data: self.events.append(('wheel', data))):
            result = self.xbox_pointer('scroll', x=1, y=2, amount=-240)
        self.assertEqual(result, {'ok': True, 'scrolled': -240, 'at': [-98, 54]})
        self.assertEqual(self.events[-2:], [('move', -98, 54), ('wheel', -240)])

    def test_xbox_pointer_refuses_wrong_target_occlusion_and_other_hover(self):
        self.assertEqual(self.xbox_pointer('move', x=0, y=0)['error'], 'window_target_mismatch')
        self.use_console_shot()
        with patch.object(bridge, '_guard_xbox_point', side_effect=ValueError('input_point_occluded')):
            self.assertEqual(self.xbox_pointer('scroll', amount=120, x=0, y=0)['error'], 'input_point_occluded')
        self.cursor = (1000, 1000)
        self.assertEqual(self.xbox_pointer('scroll', amount=120)['error'], 'input_outside_capture')
        self.assertEqual(self.xbox_pointer('move', x=0, y=0, duration=.2)['error'], 'input_outside_capture')
        self.foreground = '900'
        self.assertEqual(self.xbox_pointer('move', x=0, y=0)['error'], 'window_focus_changed')
        self.assertEqual(self.events, [])

    def test_xbox_drag_releases_on_cancel_or_focus_loss(self):
        for mode in ('cancel', 'focus'):
            with self.subTest(mode=mode):
                bridge._SCOPED_SHOT_INPUT['fixture'] = dict(captured_monotonic=10.0, width=400, height=300)
                self.use_console_shot()
                self.clock, self.foreground = 10.0, '101'
                self.events.clear()
                token = 'fixture-drag-' + mode

                def change(seconds):
                    self.sleep(seconds)
                    if mode == 'cancel':
                        # The control channel bypasses the gesture lock.
                        bridge._run_one({'cmd': 'input_cancel', 'input_id': token})
                    else:
                        self.foreground = '999'

                with patch.object(bridge.time, 'sleep', change):
                    result = self.xbox_pointer('drag', x1=0, y1=0, x2=50, y2=50, duration=.2, input_id=token)
                self.assertEqual(result['error'], 'input_cancelled' if mode == 'cancel' else 'window_focus_changed')
                self.assertEqual(result['outcome'], 'partial_or_unknown')
                self.assertEqual(self.events, [('move', -100, 50), ('mouse', 2), ('mouse', 4)])
                self.assertEqual(self.xbox_pointer('move', x=0, y=0)['error'], 'shot_stale')
                with bridge._INPUT_CANCEL_LOCK:
                    if token in bridge._INPUT_CANCELLED:
                        bridge._INPUT_CANCELLED.remove(token)

    def test_xbox_drag_moves_only_the_checked_segments(self):
        self.use_console_shot()
        checked = []
        with patch.object(bridge, '_guard_xbox_point', side_effect=lambda identity, pos: checked.append(pos)):
            result = self.xbox_pointer('drag', x1=0, y1=0, x2=40, y2=20, duration=.04)
        self.assertTrue(result['ok'], result)
        self.assertIn((-60, 70), checked)
        self.assertEqual(self.events, [('move', -100, 50), ('mouse', 2), ('move', -60, 70),
                                       ('move', -20, 90), ('mouse', 4)])

    def test_console_shot_still_refuses_input_when_focus_changed(self):
        self.use_console_shot()
        self.foreground = '999'
        out = self.call({'type': 'key', 'key': 'w'})
        self.assertEqual(out.get('error'), 'window_focus_changed')
        self.assertEqual(self.events, [])

    def test_close_client_stays_fortnite_only_on_console_shots(self):
        self.use_console_shot()
        out = self.call({'type': 'close_client'})
        self.assertEqual(out.get('error'), 'only_fortnite_client_may_close')
        self.assertEqual(self.events, [])

    def test_gamepad_worker_dispatches_to_a_console_identity(self):
        self.use_console_shot()
        request = dict(window=copy.deepcopy(self.identity), captured=10.0, state={'buttons': ['a']}, ms=100)
        sent = []

        @contextmanager
        def target():
            self.events.append('attach')
            try:
                yield lambda report: sent.append(bytes(report).hex())
            finally:
                self.events.append('remove')

        with patch.object(gamepad, 'x360_target', target):
            out = bridge._dispatch_gamepad(request)
        self.assertTrue(out['ok'], out)
        self.assertEqual(self.events, ['attach', 'remove'])
        self.assertEqual(len(sent), 2)

    def test_gamepad_validates_the_report_before_connecting(self):
        for state in ({'buttons': ['dpad_left', 'dpad_right']}, {'left_trigger': True},
                      {'left_stick': [0, 32768]}, {'path': 'arbitrary.dll'}):
            out = self.call({'type': 'gamepad', 'state': state, 'ms': 500})
            self.assertEqual(out.get('error'), 'invalid_gamepad_state', state)
            self.assertEqual(self.events, [])

    def test_gamepad_attach_cannot_reuse_an_aged_capture(self):
        @contextmanager
        def target():
            self.clock += 4
            self.events.append('attach')
            try:
                yield lambda report: self.events.append(bytes(report))
            finally:
                self.events.append('remove')

        with patch.object(gamepad, 'x360_target', target), patch.object(bridge, '_gamepad_worker', bridge._dispatch_gamepad):
            out = self.call({'type': 'gamepad', 'state': {'buttons': ['a']}, 'ms': 100}, max_age_ms=3000)
        self.assertEqual(out.get('error'), 'shot_stale')
        self.assertEqual(self.events, ['attach', 'remove'])

    def test_gamepad_worker_age_check_is_optional(self):
        @contextmanager
        def target():
            self.clock += 4
            self.events.append('attach')
            try:
                yield lambda report: self.events.append(report.buttons)
            finally:
                self.events.append('remove')

        sent = []

        def worker(req):
            sent.append(dict(req))
            return bridge._dispatch_gamepad(req)

        with patch.object(gamepad, 'x360_target', target), patch.object(bridge, '_gamepad_worker', worker):
            out = self.call({'type': 'gamepad', 'state': {'buttons': ['a']}, 'ms': 100})
        self.assertTrue(out['ok'], out)
        self.assertNotIn('max_age_ms', sent[0])
        self.assertEqual(self.events, ['attach', 0x1000, 0, 'remove'])
        # The worker validates its own request: extra keys and malformed limits still refuse.
        base = dict(window=self.identity, captured=10.0, state={'buttons': ['a']}, ms=100)
        for bad in (dict(base, max_age_ms=0), dict(base, max_age_ms='3000'), dict(base, other=1)):
            with self.assertRaisesRegex(ValueError, 'invalid_gamepad_request'):
                bridge._dispatch_gamepad(bad)

    def test_gamepad_worker_limit_off_still_checks_window(self):
        self.foreground = '999'
        base = dict(window=self.identity, captured=10.0, state={'buttons': ['a']}, ms=100)
        with patch.object(gamepad, 'x360_target', lambda: self.fail('must not attach')):
            with self.assertRaisesRegex(ValueError, 'window_focus_changed'):
                bridge._dispatch_gamepad(base)

    def test_gamepad_update_error_attempts_neutral_before_detach(self):
        @contextmanager
        def target():
            def send(report):
                self.events.append(report.buttons)
                if report.buttons:
                    raise RuntimeError('vigem_update_failed')

            try:
                yield send
            finally:
                self.events.append('remove')

        with patch.object(gamepad, 'x360_target', target), patch.object(bridge, '_gamepad_worker', bridge._dispatch_gamepad):
            out = self.call({'type': 'gamepad', 'state': {'buttons': ['a']}, 'ms': 100})
        self.assertEqual(out.get('outcome'), 'partial_or_unknown')
        self.assertEqual(self.events, [0x1000, 0, 'remove'])

    def test_gamepad_worker_timeout_is_unknown_and_consumes_the_shot(self):
        class StalledWorker:
            def wait(worker, timeout):
                self.assertEqual(timeout, 6)
                raise bridge.subprocess.TimeoutExpired('--gamepad-once', timeout)

            def kill(worker):
                self.events.append('kill')

            def poll(worker):
                return None

        action = {'type': 'gamepad', 'state': {'buttons': ['a']}, 'ms': 100}
        with patch.object(bridge, '_GAMEPAD_PENDING', None), \
             patch.object(bridge.subprocess, 'Popen', return_value=StalledWorker()) as worker:
            out = self.call(action)
            self.assertEqual(out.get('error'), 'gamepad_worker_timeout')
            self.assertEqual(out.get('outcome'), 'partial_or_unknown')
            self.assertEqual(self.call(action).get('error'), 'shot_stale')
            with self.assertRaisesRegex(RuntimeError, 'gamepad_worker_termination_pending'):
                bridge._gamepad_worker({})
            self.assertEqual(worker.call_count, 1)
            self.assertEqual(self.events, ['kill'])

    def test_limits_reject_hotkeys_text_controls_and_outside_capture(self):
        for action in [{'type': 'key', 'key': 'win'}, {'type': 'key', 'key': 'alt'},
                       {'type': 'hold', 'key': 'w', 'ms': bridge.HOLD_MS_TYPE_BOUND + 1}, {'type': 'mouse_hold', 'x': 1, 'y': 1, 'button': 'left', 'ms': 2001}, {'type': 'text', 'text': 'x'*129},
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
