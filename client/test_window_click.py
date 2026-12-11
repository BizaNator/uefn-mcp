"""Scoped CU popup clicks through the bridge, with inert Windows surfaces."""
import copy
import hashlib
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
