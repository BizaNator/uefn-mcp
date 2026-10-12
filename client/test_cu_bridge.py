"""Tests for uefn_cu_bridge.py.  Run: python client/test_cu_bridge.py

The pure helpers run anywhere. The Windows-only block reads the desktop (ping, one
small capture) but sends NO input, so it is safe on a box someone is using.
"""

import os
import struct
import sys
import unittest
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import uefn_cu_bridge as bridge  # noqa: E402


class KeyNames(unittest.TestCase):
    def test_session_control_chords_resolve(self):
        # src/session-control.js sends these through `hotkey`; an unknown name there
        # would break the whole playtest lifecycle.
        for chord in (["f5"], ["f6"], ["ctrl", "alt", "f7"], ["ctrl", "alt", "f8"], ["ctrl", "alt", "f9"],
                      ["ctrl", "alt", "f10"], ["ctrl", "alt", "f11"], ["ctrl", "alt", "f12"]):
            for name in chord:
                vk, shift = bridge.parse_key(name)
                self.assertTrue(0 < vk < 256, name)
                self.assertFalse(shift, name)

    def test_function_keys_and_modifiers(self):
        self.assertEqual(bridge.parse_key("f1")[0], 0x70)
        self.assertEqual(bridge.parse_key("f12")[0], 0x7B)
        self.assertEqual(bridge.parse_key("F5")[0], 0x74)
        self.assertEqual(bridge.parse_key("ctrl")[0], 0x11)
        self.assertEqual(bridge.parse_key("Alt")[0], 0x12)
        self.assertEqual(bridge.parse_key("shift")[0], 0x10)
        self.assertEqual(bridge.parse_key("win")[0], 0x5B)

    def test_pyautogui_aliases_still_work(self):
        for name, vk in (("enter", 0x0D), ("return", 0x0D), ("esc", 0x1B), ("escape", 0x1B), ("del", 0x2E),
                         ("delete", 0x2E), ("pgup", 0x21), ("pagedown", 0x22), ("space", 0x20), ("tab", 0x09),
                         ("backspace", 0x08), ("up", 0x26), ("num0", 0x60), ("ctrlleft", 0xA2), ("winleft", 0x5B)):
            self.assertEqual(bridge.parse_key(name)[0], vk, name)

    def test_single_characters(self):
        self.assertEqual(bridge.parse_key("a"), (0x41, False))
        self.assertEqual(bridge.parse_key("A"), (0x41, True))
        self.assertEqual(bridge.parse_key("7"), (0x37, False))
        self.assertEqual(bridge.parse_key("?")[1], True)

    def test_unknown_name_is_an_error_not_a_silent_no_op(self):
        with self.assertRaises(ValueError):
            bridge.parse_key("notakey")
        with self.assertRaises(ValueError):
            bridge.parse_key("")


class Scroll(unittest.TestCase):
    def test_clicks_are_notches(self):
        self.assertEqual(bridge.wheel_delta({"clicks": -3}), -360)
        self.assertEqual(bridge.wheel_delta({"clicks": 1}), 120)
        self.assertEqual(bridge.wheel_delta({"clicks": 0.5}), 60)

    def test_amount_stays_a_raw_delta(self):
        # device-panels.js sends amount: -8 and must keep scrolling exactly that far.
        self.assertEqual(bridge.wheel_delta({"amount": -8}), -8)
        self.assertEqual(bridge.wheel_delta({"amount": -360}), -360)

    def test_clicks_win_over_amount(self):
        self.assertEqual(bridge.wheel_delta({"clicks": -2, "amount": -240}), -240)
        self.assertEqual(bridge.wheel_delta({"clicks": -2, "amount": -999}), -240)


class ShotMapping(unittest.TestCase):
    def test_no_shot_means_absolute_pixels(self):
        self.assertEqual(bridge.Shots().to_screen(None, 100.4, 200.6), (100, 201))

    def test_downscaled_full_screen(self):
        shots = bridge.Shots()
        sid = shots.add(0, 0, 1568 / 7680.0)
        self.assertEqual(shots.to_screen(sid, 784, 220), (3840, 1078))

    def test_region_on_a_monitor_left_of_the_primary(self):
        shots = bridge.Shots()
        sid = shots.add(-2464, -1456, 0.5)
        self.assertEqual(shots.to_screen(sid, 10, 20), (-2444, -1416))

    def test_unknown_or_expired_shot_is_an_error(self):
        shots = bridge.Shots(keep=2)
        first = shots.add(0, 0, 1.0)
        shots.add(0, 0, 1.0)
        shots.add(0, 0, 1.0)
        with self.assertRaises(ValueError):
            shots.to_screen(first, 1, 1)
        with self.assertRaises(ValueError):
            shots.to_screen("s999", 1, 1)


class Images(unittest.TestCase):
    def test_scaled_size(self):
        self.assertEqual(bridge.scaled_size(1920, 1080, 0), (1.0, 1920, 1080))
        self.assertEqual(bridge.scaled_size(1000, 500, 1568), (1.0, 1000, 500))
        scale, w, h = bridge.scaled_size(7680, 2160, 1568)
        self.assertEqual((w, h), (1568, 441))
        self.assertAlmostEqual(scale, 1568 / 7680.0)

    def test_png_round_trip(self):
        # 2x2: red, green / blue, white -- as BGRA, top-down.
        bgra = bytes([0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255])
        png = bridge.encode_png(bgra, 2, 2)
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(struct.unpack(">II", png[16:24]), (2, 2))
        idat = png.index(b"IDAT")
        length = struct.unpack(">I", png[idat - 4:idat])[0]
        raw = zlib.decompress(png[idat + 4:idat + 4 + length])
        self.assertEqual(raw, bytes([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255]))


class Protocol(unittest.TestCase):
    def test_unknown_command(self):
        out = bridge._run_one({"cmd": "nope"})
        self.assertFalse(out["ok"])
        self.assertIn("unknown cmd", out["error"])

    def test_ping_reports_version_and_usability(self):
        out = bridge._run_one({"cmd": "ping"})
        self.assertTrue(out["ok"])
        self.assertTrue(out["pong"])
        self.assertEqual(out["version"], bridge.BRIDGE_VERSION)
        self.assertIn("usable", out)

    def test_bad_arguments_come_back_as_plain_errors(self):
        out = bridge._run_one({"cmd": "key", "name": "notakey"})
        self.assertFalse(out["ok"])
        self.assertNotIn("Traceback", out["error"])


@unittest.skipUnless(os.name == "nt", "needs a Windows desktop")
class WindowsDesktop(unittest.TestCase):
    def setUp(self):
        if bridge.desktop_problem():
            self.skipTest("no interactive desktop here: %s" % bridge.desktop_problem())

    def test_ping_screen_matches_the_primary_monitor(self):
        out = bridge._run_one({"cmd": "ping"})
        self.assertTrue(out["usable"])
        self.assertEqual(out["screen"], list(bridge.primary_size()))
        self.assertIn([0, 0] + out["screen"], out["monitors"])

    def test_region_capture_is_native_and_registers_a_shot(self):
        out = bridge._run_one({"cmd": "screenshot", "region": [10, 20, 64, 48]})
        self.assertTrue(out["ok"], out.get("error"))
        self.assertEqual((out["width"], out["height"], out["scale"], out["origin"]), (64, 48, 1.0, [10, 20]))
        self.assertEqual(bridge._SHOTS.to_screen(out["shot"], 5, 5), (15, 25))

    def test_max_edge_downscales_and_maps_back(self):
        w, h = bridge.primary_size()
        out = bridge._run_one({"cmd": "screenshot", "max_edge": 400})
        self.assertTrue(out["ok"], out.get("error"))
        self.assertEqual(max(out["width"], out["height"]), 400)
        x, y = bridge._SHOTS.to_screen(out["shot"], out["width"], out["height"])
        # The image is a whole number of pixels, so the far corner maps back to within
        # one image pixel -- which is 1/scale desktop pixels.
        tolerance = int(1 / out["scale"]) + 1
        self.assertLessEqual(abs(x - w), tolerance)
        self.assertLessEqual(abs(y - h), tolerance)


if __name__ == "__main__":
    unittest.main(verbosity=1)
