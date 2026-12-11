"""Scoped CU popup clicks through the bridge, with inert Windows surfaces."""
import copy
import hashlib
import json
import unittest
from contextlib import ExitStack
from unittest.mock import patch

import uefn_cu_bridge as bridge


class WindowClick(unittest.TestCase):
    def setUp(self):
        self.popup = {'hwnd': '203', 'pid': 42, 'process_started': '123',
                      'executable': bridge.UEFN_EDITOR_EXE, 'owner_chain': ['101'], 'rect': [100, 100, 2, 2]}
        self.current = copy.deepcopy(self.popup)
        self.pixels = bytes(range(16))
        self.point = None
        self.events = []
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(bridge, '_SCOPED_SHOTS', {'w-popup': self.popup}))
        metadata = {'target': 'uefn', 'captured_monotonic': 10, 'width': 2, 'height': 2,
                    'roi': [0, 0, 2, 2], 'edge': 280,
                    'sha256': hashlib.sha256(bridge.encode_png(self.pixels, 2, 2)).hexdigest()}
        self.stack.enter_context(patch.object(bridge, '_SCOPED_SHOT_INPUT', {'w-popup': metadata}))
        self.stack.enter_context(patch.object(bridge, '_SHOTS', bridge.Shots()))
        bridge._SHOTS.add(100, 100, 1, sid='w-popup')
        for name, value in {
            '_WIN': True, 'desktop_problem': lambda: None, '_capture_window_identity': self.identity,
            '_input_foreground_root': lambda: '101', '_input_window_at_point_root': lambda x, y: '203',
            '_input_mouse_capture_root': lambda: None, '_input_mouse_buttons_down': lambda: False,
            '_input_modifiers_down': lambda: False, '_capture_window_pixels': lambda *_: (self.pixels, 2, 2, 1, 'full_content'),
            'move_abs': self.move, 'cursor_pos': lambda: self.point, '_mouse': self.events.append,
        }.items():
            self.stack.enter_context(patch.object(bridge, name, value, create=True))
        self.clock = 10
        self.stack.enter_context(patch.object(bridge.time, 'monotonic', side_effect=lambda: self.clock))
        self.stack.enter_context(patch.object(bridge.time, 'sleep', side_effect=self.sleep))

    def sleep(self, seconds):
        self.clock += seconds

    def identity(self, hwnd):
        if self.current is None:
            raise ValueError('window_unavailable')
        return copy.deepcopy(self.current)

    def move(self, x, y):
        self.point = (x, y)

    def click(self, **overrides):
        return bridge._run_one({'cmd': 'window_click', 'shot': 'w-popup', 'x': 1, 'y': 1, **overrides})

    def managed_click(self, redeem):
        return self.managed_pointer({"cmd": "window_click", "shot": "w-popup", "x": 1, "y": 1}, redeem)

    def managed_pointer(self, action, redeem):
        raw = json.dumps(action, separators=(",", ":"))
        payload = {"cmd": "operator_seat_dispatch", "action_cmd": action["cmd"],
                   "seat_dispatch_receipt": "fixture-receipt", "seat_org_id": "fixture-org",
                   "seat_action": raw}
        return bridge._run_one(payload, seat_required=True, admit_operator_seat=redeem)

    def test_managed_click_refreshes_only_the_matching_observed_crop_after_admission(self):
        original = bridge._capture_window_pixels
        recaptured = []

        def redeem(*_):
            self.clock += 5
            return True

        def capture(identity, roi, edge, timeout):
            self.assertEqual((identity, roi, edge, timeout), (self.popup, [0, 0, 2, 2], 280, 3))
            self.assertGreater(self.clock, 15)
            self.assertEqual(self.events, [])
            recaptured.append(roi)
            return original(identity, roi, edge, timeout)

        with patch.object(bridge, "_capture_window_pixels", capture):
            self.assertTrue(self.managed_click(redeem)["ok"])
            self.assertEqual(self.managed_click(redeem)["error"], "shot_stale")
        self.assertEqual(recaptured, [[0, 0, 2, 2]])
        self.assertEqual(self.events, [2, 4])

    def test_managed_late_click_refuses_changed_pixels_and_consumes_shot(self):
        self.clock += 5
        self.pixels = b"z" * 16
        result = self.managed_click(lambda *_: True)
        self.assertEqual(result["error"], "window_pixels_changed")
        self.assertEqual(result["outcome"], "input_refused")
        self.assertEqual(self.events, [])
        self.assertEqual(self.managed_click(lambda *_: True)["error"], "shot_stale")

    def test_managed_late_main_window_checks_crop_before_normal_hover_feedback(self):
        self.popup["owner_chain"] = []
        self.current = copy.deepcopy(self.popup)
        self.clock += 5

        def hover(x, y):
            self.move(x, y)
            self.pixels = b"z" * 16

        with patch.object(bridge, "_input_foreground_root", return_value="203"), patch.object(
                bridge, "move_abs", hover):
            result = self.managed_click(lambda *_: True)
            self.assertTrue(result["ok"], result)
        self.assertEqual(self.events, [2, 4])

    def test_managed_late_changed_main_window_crop_refuses_before_pointer_moves(self):
        self.popup["owner_chain"] = []
        self.current = copy.deepcopy(self.popup)
        self.clock += 5
        self.pixels = b"z" * 16
        with patch.object(bridge, "_input_foreground_root", return_value="203"):
            self.assertEqual(self.managed_click(lambda *_: True)["error"], "window_pixels_changed")
        self.assertIsNone(self.point)
        self.assertEqual(self.events, [])

    def test_managed_late_click_rechecks_ownership_after_visual_validation(self):
        self.clock += 5
        original = bridge._capture_window_pixels

        def capture(*args):
            self.current["process_started"] = "changed"
            return original(*args)

        with patch.object(bridge, "_capture_window_pixels", capture):
            self.assertEqual(self.managed_click(lambda *_: True)["error"], "window_identity_changed")
        self.assertEqual(self.events, [])

    def test_stale_unmanaged_or_unadmitted_click_does_not_refresh(self):
        self.clock += 5
        with patch.object(bridge, "_capture_window_pixels") as capture:
            self.assertEqual(self.click()["error"], "shot_stale")
            self.assertEqual(self.managed_click(lambda *_: False)["error"], "operator_seat_not_held")
            capture.assert_not_called()
        self.assertIsNone(self.point)
        self.assertEqual(self.events, [])

    def use_fortnite_shot(self):
        self.popup.update(executable="FortniteClient-Win64-Shipping.exe", owner_chain=[])
        self.current = copy.deepcopy(self.popup)
        bridge._SCOPED_SHOT_INPUT["w-popup"]["target"] = "fortnite"
        self.stack.enter_context(patch.object(bridge, "_input_foreground_root", return_value="203"))

    def test_managed_fortnite_late_click_revalidates_at_both_field_timings(self):
        self.use_fortnite_shot()
        original = bridge._SCOPED_SHOT_INPUT["w-popup"].copy()
        for before, admission in ((1.638, 3.334), (1.663, 5.117)):
            with self.subTest(elapsed=before + admission):
                bridge._SCOPED_SHOT_INPUT["w-popup"] = original.copy()
                self.clock = 10 + before
                self.events.clear()

                def redeem(*_):
                    self.clock += admission
                    return True

                self.assertTrue(self.managed_click(redeem)["ok"])
                self.assertEqual(self.events, [2, 4])
                self.assertEqual(self.managed_click(redeem)["error"], "shot_stale")

    def test_fortnite_refresh_denies_changed_pixels_and_leaves_unmanaged_click_stale(self):
        self.use_fortnite_shot()
        self.clock += 4.972
        self.assertEqual(self.click()["error"], "shot_stale")
        self.assertEqual(self.managed_click(lambda *_: False)["error"], "operator_seat_not_held")
        self.pixels = b"z" * 16
        self.assertEqual(self.managed_click(lambda *_: True)["error"], "window_pixels_changed")
        self.assertIsNone(self.point)
        self.assertEqual(self.events, [])

    def test_managed_other_application_remains_stale(self):
        self.popup.update(executable="obs64.exe", owner_chain=[])
        self.current = copy.deepcopy(self.popup)
        bridge._SCOPED_SHOT_INPUT["w-popup"]["target"] = "obs"
        self.clock += 6.780
        with patch.object(bridge, "_capture_window_pixels") as capture:
            self.assertEqual(self.managed_click(lambda *_: True)["error"], "shot_stale")
            capture.assert_not_called()
        self.assertEqual(self.events, [])

    def test_managed_fortnite_drag_checks_exact_crop_and_releases_on_focus_loss(self):
        self.use_fortnite_shot()
        self.clock += 6.780
        action = {"cmd": "drag", "shot": "w-popup", "x1": 0, "y1": 0,
                  "x2": 1, "y2": 1, "duration": .16}
        original = bridge._SCOPED_SHOT_INPUT["w-popup"].copy()
        original_pixels = self.pixels
        self.pixels = b"z" * 16
        self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "window_pixels_changed")
        self.assertIsNone(self.point)
        self.assertEqual(self.events, [])
        self.pixels = original_pixels
        bridge._SCOPED_SHOT_INPUT["w-popup"] = original.copy()
        with patch.object(bridge, "_input_window_at_point_root", return_value="foreign"):
            self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "input_point_occluded")
        self.assertEqual(self.events, [])
        self.assertIsNone(self.point)

        with patch.object(bridge, "_input_foreground_root", side_effect=lambda: "foreign" if self.events else "203"):
            result = self.managed_pointer(action, lambda *_: True)
        self.assertEqual(result["error"], "window_focus_changed")
        self.assertEqual(result["outcome"], "partial_or_unknown")
        self.assertEqual(self.events, [2, 4])

        bridge._SCOPED_SHOT_INPUT["w-popup"] = original.copy()
        self.events.clear()
        result = self.managed_pointer(action, lambda *_: True)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["from"], [100, 100])
        self.assertEqual(result["to"], [101, 101])
        self.assertEqual(self.events, [2, 4])

    def test_managed_fortnite_drag_releases_its_button_on_cancellation(self):
        self.use_fortnite_shot()
        action = {"cmd": "drag", "shot": "w-popup", "x1": 0, "y1": 0, "x2": 1, "y2": 1,
                  "duration": .16, "input_id": "fortnite-drag-cancel"}

        def sleep(seconds):
            self.sleep(seconds)
            if self.events:
                bridge._cancel_input(action["input_id"])

        with patch.object(bridge, "_INPUT_CANCELLED", []), patch.object(bridge.time, "sleep", sleep):
            result = self.managed_pointer(action, lambda *_: True)
        self.assertEqual(result["error"], "input_cancelled")
        self.assertEqual(result["outcome"], "partial_or_unknown")
        self.assertEqual(self.events, [2, 4])

    def test_unmanaged_fortnite_legacy_drag_retains_its_existing_path(self):
        self.use_fortnite_shot()
        self.clock += 6.780
        action = {"cmd": "drag", "shot": "w-popup", "x1": 0, "y1": 0, "x2": 1, "y2": 1}
        with patch.object(bridge, "glide", create=True) as glide, patch.object(
                bridge, "_capture_window_pixels") as capture:
            self.assertTrue(bridge._run_one(action)["ok"])
        glide.assert_called_once_with(101, 101, .25)
        capture.assert_not_called()
        self.assertEqual(self.events, [2, 4])

    def gameplay_action(self, intent):
        self.use_fortnite_shot()
        self.popup["rect"] = [100, 100, 26, 26]
        self.current = copy.deepcopy(self.popup)
        meta = bridge._SCOPED_SHOT_INPUT["w-popup"]
        original = bytes([16, 22, 230, 255, 220, 245, 38, 255] * 200)
        targets = [[8, 8, 4, 4]] if intent == "preview_cell" else [[5, 6, 4, 4], [9, 8, 4, 4], [13, 10, 4, 4]]
        self.gameplay_state = [0, 0, 4, 4]
        self.gameplay_target = targets[0]
        meta.update(roi=[2, 3, 20, 20], scale=1, width=20, height=20,
                    gameplay_guards=bridge._gameplay_guards({"state": self.gameplay_state, "targets": targets},
                                                            original, 20, 20))
        bridge._SHOTS.add(102, 103, 1, sid="w-popup")
        # Alter one ambient pixel outside all guards from the original image.
        self.pixels = original[:4*19] + bytes([99, 33, 170, 255]) + original[4*20:]
        self.stack.enter_context(patch.object(bridge, "_capture_window_pixels",
                                              side_effect=lambda *_: (self.pixels, 20, 20, 1, "full_content")))
        window = {key: self.current[key] for key in ("hwnd", "pid", "process_started")}
        action = {"cmd": "fortnite_gameplay", "intent": intent, "shot": "w-popup", "window": window}
        if intent == "preview_cell":
            return {**action, "x": 9, "y": 9}
        return {**action, "x1": 6, "y1": 7, "x2": 14, "y2": 11, "duration": .16, "input_id": "gameplay-pan"}

    def test_gameplay_preview_allows_animation_for_one_explicit_managed_click(self):
        action = self.gameplay_action("preview_cell")
        self.clock += 6.78
        self.assertEqual(bridge._run_one(action)["error"], "fortnite_gameplay_requires_operator_seat")
        self.assertEqual(self.managed_pointer(action, lambda *_: False)["error"], "operator_seat_not_held")
        self.assertEqual(self.managed_pointer({**action, "clicks": 2}, lambda *_: True)["error"],
                         "invalid_fortnite_gameplay_intent")
        self.assertEqual(self.events, [])
        result = self.managed_pointer(action, lambda *_: True)
        self.assertEqual(result["outcome"], "input_sent")
        self.assertEqual(self.point, (111, 112))
        self.assertEqual(self.events, [2, 4])
        self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "shot_stale")

    def test_gameplay_refuses_an_unselected_expired_wrong_window_or_occluded_shot(self):
        action = self.gameplay_action("preview_cell")
        shot = bridge._SCOPED_SHOT_INPUT["w-popup"]
        guards = shot.pop("gameplay_guards")
        self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "fortnite_gameplay_requires_guarded_crop")
        shot["gameplay_guards"] = guards
        self.clock += 11
        self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "shot_stale")
        self.clock -= 11
        self.assertEqual(self.managed_pointer({**action, "window": {**action["window"], "pid": 99}},
                                              lambda *_: True)["error"], "window_identity_changed")
        with patch.object(bridge, "_input_window_at_point_root", return_value="foreign"):
            self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "input_point_occluded")
        bridge._SCOPED_SHOTS["w-new"] = copy.deepcopy(self.current)
        self.addCleanup(bridge._SCOPED_SHOTS.pop, "w-new", None)
        self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "shot_stale")
        self.assertEqual(self.events, [])
        self.assertIsNone(self.point)

    def test_gameplay_refresh_rejects_blank_or_changed_geometry_before_pointer(self):
        action = self.gameplay_action("preview_cell")
        original = bridge._SCOPED_SHOT_INPUT["w-popup"].copy()
        self.clock += 6.78
        with patch.object(bridge, "_capture_window_pixels", return_value=(bytes(1600), 20, 20, 1, "full_content")):
            self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "window_capture_blank")
        bridge._SCOPED_SHOT_INPUT["w-popup"] = original.copy()
        with patch.object(bridge, "_capture_window_pixels", return_value=(bytes(1600), 20, 20, 2, "full_content")):
            self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], "window_capture_geometry_changed")
        self.assertIsNone(self.point)
        self.assertEqual(self.events, [])

    def test_gameplay_refuses_overlay_in_target_or_changed_turn_guard(self):
        action = self.gameplay_action("preview_cell")
        original = bridge._SCOPED_SHOT_INPUT["w-popup"].copy()
        original_pixels = self.pixels
        self.clock += 6.78
        for expected, box in (("fortnite_gameplay_target_changed", self.gameplay_target),
                              ("fortnite_gameplay_state_changed", self.gameplay_state)):
            with self.subTest(expected=expected):
                bridge._SCOPED_SHOT_INPUT["w-popup"] = original.copy()
                x, y, _, _ = box
                offset = (y * 20 + x) * 4
                self.pixels = original_pixels[:offset] + bytes([99, 77, 220, 255]) + original_pixels[offset + 4:]
                self.assertEqual(self.managed_pointer(action, lambda *_: True)["error"], expected)
                self.assertIsNone(self.point)
                self.assertEqual(self.events, [])

    def test_gameplay_pan_uses_only_right_button_and_releases_on_cancellation(self):
        action = self.gameplay_action("pan_camera")
        self.clock += 6.78
        self.assertEqual(self.managed_pointer({**action, "duration": 1.1}, lambda *_: True)["error"], "invalid_camera_drag")
        self.assertEqual(self.managed_pointer({**action, "x2": 4}, lambda *_: True)["error"], "fortnite_gameplay_point_outside_guard")
        self.assertEqual(self.events, [])

        def sleep(seconds):
            self.sleep(seconds)
            if self.events:
                bridge._cancel_input(action["input_id"])

        with patch.object(bridge, "_INPUT_CANCELLED", []), patch.object(bridge.time, "sleep", sleep):
            result = self.managed_pointer(action, lambda *_: True)
        self.assertEqual(result["error"], "input_cancelled")
        self.assertEqual(result["outcome"], "partial_or_unknown")
        self.assertEqual(self.events, [8, 16])

    def test_owned_popup_may_keep_its_owner_foreground_but_must_win_hit_testing(self):
        self.assertTrue(self.click()['ok'])
        self.assertEqual(self.point, (101, 101))
        self.assertEqual(self.events, [2, 4])
        self.assertEqual(self.click()['error'], 'shot_stale')

    def test_stale_wrong_selector_or_live_identity_change_refuses_before_click(self):
        self.assertEqual(self.click(window={'hwnd': '203', 'pid': 43, 'process_started': '123'})['error'], 'window_identity_changed')
        for key, value in [('rect', [110, 100, 2, 2]), ('process_started', '124'), ('owner_chain', ['999'])]:
            self.current = {**self.popup, key: value}
            self.assertEqual(self.click()['error'], 'window_identity_changed')
        self.current = None
        self.assertEqual(self.click()['error'], 'window_unavailable')
        self.assertEqual(self.events, [])

    def test_occlusion_refuses_before_moving_pointer(self):
        with patch.object(bridge, '_input_window_at_point_root', return_value='101'):
            self.assertEqual(self.click()['error'], 'input_point_occluded')
        self.assertIsNone(self.point)
        self.assertEqual(self.events, [])

    def test_hover_repaint_same_window_refuses_before_button_input(self):
        def repaint(x, y):
            self.move(x, y)
            self.pixels = b'z' * 16

        with patch.object(bridge, 'move_abs', repaint):
            result = self.click()
        self.assertEqual(result['error'], 'window_pixels_changed')
        self.assertEqual(result['outcome'], 'input_refused')
        self.assertEqual(self.events, [])

    def test_popup_that_disappears_after_pointer_movement_gets_no_button_input(self):
        def disappear(x, y):
            self.move(x, y)
            self.current = None

        with patch.object(bridge, 'move_abs', disappear):
            self.assertEqual(self.click()['error'], 'window_unavailable')
        self.assertEqual(self.events, [])

    def test_owned_popup_requires_one_click_and_an_exact_point(self):
        self.assertEqual(self.click(clicks=2)['error'], 'invalid_click_count')
        self.assertEqual(self.click(x=2)['error'], 'input_outside_capture')
        with patch.object(bridge, '_input_foreground_root', return_value='999'):
            self.assertEqual(self.click()['error'], 'window_focus_changed')
        self.assertEqual(self.events, [])

    def test_editor_shot_must_be_reacquired_after_popup_observation(self):
        editor = {**self.popup, 'hwnd': '101', 'owner_chain': []}
        bridge._SCOPED_SHOTS = {'w-old-main': editor, 'w-popup': self.popup}
        bridge._SCOPED_SHOT_INPUT['w-old-main'] = dict(bridge._SCOPED_SHOT_INPUT['w-popup'])
        self.assertEqual(self.click(shot='w-old-main')['error'], 'shot_stale')
        self.assertEqual(self.events, [])

    def test_mouse_captured_by_the_owner_or_already_held_refuses_popup_click(self):
        with patch.object(bridge, '_input_mouse_capture_root', return_value='101'):
            self.assertEqual(self.click()['error'], 'input_mouse_captured_elsewhere')
        with patch.object(bridge, '_input_mouse_buttons_down', return_value=True):
            self.assertEqual(self.click()['error'], 'external_mouse_button_held')
        self.assertIsNone(self.point)
        self.assertEqual(self.events, [])

    def test_scaled_crop_edge_maps_inside_the_observed_pixel_rectangle(self):
        self.popup['owner_chain'] = []
        self.current = copy.deepcopy(self.popup)
        shot = bridge._SCOPED_SHOT_INPUT['w-popup']
        shot.update(width=280, height=280, roi=[0, 0, 1, 1])
        bridge._SHOTS.add(100, 100, 280, sid='w-popup')
        with patch.object(bridge, '_input_foreground_root', return_value='203'):
            self.assertTrue(self.click(x=279, y=279)['ok'])
        self.assertEqual(self.point, (100, 100))

    def test_legacy_click_does_not_dispatch_with_a_scoped_popup_shot(self):
        out = bridge._run_one({'cmd': 'click', 'shot': 'w-popup', 'x': 1, 'y': 1})
        self.assertEqual(out['error'], 'owned_window_requires_scoped_click')
        self.assertEqual(self.events, [])
