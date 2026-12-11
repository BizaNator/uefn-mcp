"""Runs one request through the REAL client/uefn_cu_bridge.py _run_one on inert OS doubles.

stdin JSON: {"req": {...}, "bridge_dir": optional dir holding an older uefn_cu_bridge.py,
"frame_age_ms": age of the scoped shot, "identity": live window identity, "foreground": hwnd}.
stdout JSON: {"result": <bridge reply>, "events": [<input events that reached the OS doubles>]}.
Never touches a desktop.
"""
import copy
import json
import os
import sys

spec = json.load(sys.stdin)
client = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "client")
sys.path[:0] = ([spec["bridge_dir"]] if spec.get("bridge_dir") else []) + [client]
import uefn_cu_bridge as bridge  # noqa: E402

events = []
identity = spec.get("identity") or {}
live = copy.deepcopy(identity)
live.update(spec.get("live_changes") or {})
clock = [1000.0]
bridge._WIN = True
bridge.desktop_problem = lambda: None
bridge._capture_window_identity = lambda hwnd: copy.deepcopy(live)
bridge._input_foreground_root = lambda: spec.get("foreground", identity.get("hwnd"))
bridge._input_window_at_point_root = lambda x, y: spec.get("foreground", identity.get("hwnd"))
bridge._input_modifiers_down = lambda: False
bridge._input_post_close = lambda hwnd: events.append(["close", hwnd])
bridge.key_event = lambda vk, up=False: events.append(["key", vk, up])
bridge.unicode_event = lambda unit, up=False: events.append(["text", unit, up])
bridge._mouse = lambda flags: events.append(["mouse", flags])
bridge.move_abs = lambda x, y: events.append(["move", x, y])
bridge.time.monotonic = lambda: clock[0]


def _sleep(seconds):
    clock[0] += seconds


bridge.time.sleep = _sleep
req = spec["req"]
if req.get("cmd") == "window_input" and spec.get("register_shot", True):
    sid = req.get("shot")
    bridge._SCOPED_SHOTS[sid] = copy.deepcopy(identity)
    bridge._SHOTS.add(identity["rect"][0], identity["rect"][1], 1.0, sid=sid)
    bridge._SCOPED_SHOT_INPUT[sid] = {"captured_monotonic": clock[0] - spec.get("frame_age_ms", 0) / 1000.0,
                                      "width": identity["rect"][2], "height": identity["rect"][3],
                                      "target": "fortnite"}
if req.get("cmd") == "ping":
    bridge._WIN = False  # capabilities only; no desktop probe
print(json.dumps({"result": bridge._run_one(req), "events": events}))
