"""Seat checks at the desktop dispatch lock, using inert actions and receipts."""

import ast
import hashlib
import json
import os
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import uefn_cu_bridge as bridge


class ObservedLock:
    def __init__(self):
        self.lock = threading.Lock()
        self.waiting = threading.Event()

    def __enter__(self):
        self.waiting.set()
        self.lock.acquire()

    def __exit__(self, *exc):
        self.lock.release()


class OperatorSeatTest(unittest.TestCase):
    def setUp(self):
        self.dispatch = Mock(return_value={"ok": True})
        self.actions = {name: self.dispatch for name in bridge._DISPATCH}
        config = patch.multiple(bridge, create=True, _WIN=True, _DISPATCH=self.actions, desktop_problem=lambda: None)
        config.start()
        self.addCleanup(config.stop)

    def test_checks_current_generation_after_waiting_for_dispatch(self):
        lock = ObservedLock()
        action = {"cmd": "click", "x": 7}
        grants = {"old": ("alice", "one"), "current": ("alice", "two")}
        holder = ("alice", "one")

        def consume(receipt, org_id, digest):
            expected_digest = hashlib.sha256(json.dumps(action).encode()).hexdigest()
            if org_id != "studio" or digest != expected_digest or grants.get(receipt) != holder:
                return False
            del grants[receipt]
            return True

        admit = Mock(side_effect=consume)

        def submit(receipt, **changes):
            return bridge._run_one({
                "cmd": "click", "seat_dispatch_receipt": receipt, "seat_org_id": "studio",
                "seat_action": json.dumps(dict(action, **changes)),
            }, seat_required=True, admit_operator_seat=admit)

        replies = []
        worker = threading.Thread(target=lambda: replies.append(submit("old")), daemon=True)
        with patch.object(bridge, "_LOCK", lock):
            with lock.lock:
                worker.start()
                self.assertTrue(lock.waiting.wait(2))
                admit.assert_not_called()
                self.dispatch.assert_not_called()
                holder = ("alice", "two")
            worker.join(2)
            self.assertFalse(worker.is_alive())
            self.assertEqual(replies, [{"ok": False, "error": "operator_seat_not_held"}])
            self.assertEqual(submit("current", requester="self-asserted")["error"], "operator_seat_not_held")
            self.assertTrue(submit("current")["ok"])
            self.assertEqual(submit("current")["error"], "operator_seat_not_held")
        self.dispatch.assert_called_once_with(action)

    def test_all_input_modes_fail_closed_and_unmanaged_still_dispatches(self):
        for command in bridge._CU_INPUT_COMMANDS:
            with self.subTest(command=command):
                if command == "fortnite_gameplay":
                    self.assertEqual(bridge._run_one({"cmd": command}, seat_required=True)["error"],
                                     "fortnite_gameplay_requires_operator_seat")
                    self.assertEqual(bridge._run_one({"cmd": "operator_seat_dispatch", "action_cmd": command},
                                                     seat_required=True)["error"],
                                     "operator_seat_validation_unavailable")
                else:
                    self.assertEqual(bridge._run_one({"cmd": command}, seat_required=True)["error"],
                                     "operator_seat_validation_unavailable")
        self.dispatch.assert_not_called()
        self.assertTrue(bridge._run_one({"cmd": "window_input"})["ok"])
        self.assertEqual(bridge._run_one({"cmd": "click", "seat_dispatch_receipt": "unknown"})["error"],
                         "operator_seat_validation_unavailable")
        invalid = Mock(side_effect=RuntimeError("confidential verifier detail"))
        req = {"cmd": "click", "seat_dispatch_receipt": "Bearer secret"}
        self.assertEqual(bridge._run_one(req, admit_operator_seat=invalid)["error"],
                         "operator_seat_receipt_required")
        invalid.assert_not_called()
        req.update(seat_dispatch_receipt="opaque-receipt", seat_org_id="studio",
                   seat_action='{"cmd":"click"}')
        self.assertEqual(bridge._run_one(req, admit_operator_seat=invalid)["error"],
                         "operator_seat_validation_unavailable")
        self.dispatch.assert_called_once_with({"cmd": "window_input"})

    def test_capture_ping_and_lock_free_cancel_still_work(self):
        deny = Mock(return_value=False)
        scope = {"seat_required": True, "admit_operator_seat": deny}
        for command in ("ping", "screenshot", "window_screenshot"):
            self.assertTrue(bridge._run_one({"cmd": command}, **scope)["ok"])
        with patch.object(bridge, "_cancel_input") as cancel, bridge._LOCK:
            request = {"cmd": "input_cancel", "input_id": "seat-fixture"}
            self.assertTrue(bridge._run_one(request, **scope)["cancel_requested"])
            self.assertTrue(bridge._run_one(dict(request, cmd="input_status"), **scope)["ok"])
            cancel.assert_called_once_with("seat-fixture")
        deny.assert_not_called()

    def test_raw_loopback_without_receipt_cannot_bypass_known_managed_bridge(self):
        action = {"cmd": "key", "name": "x"}
        state = {"org_ids": ["studio"], "node": "/test/node", "program": "/installed/redeem.mjs"}
        scope = {"operator_seat_state": lambda: state}
        with patch.object(bridge.subprocess, "run") as child:
            self.assertEqual(bridge._run_one(action, **scope)["error"], "operator_seat_receipt_required")
            child.assert_not_called()
            child.return_value.returncode = 0
            child.return_value.stdout = "yes\n"
            payload = {"cmd": "operator_seat_dispatch", "action_cmd": "key",
                       "seat_dispatch_receipt": "opaque", "seat_org_id": "studio",
                       "seat_action": json.dumps(action)}
            self.assertTrue(bridge._run_one(payload, **scope)["ok"])
            self.dispatch.assert_called_once_with(action)
            self.assertEqual(json.loads(child.call_args.kwargs["input"]), {
                "org_id": "studio", "receipt": "opaque",
                "digest": hashlib.sha256(payload["seat_action"].encode()).hexdigest(),
            })
            self.assertEqual(bridge._run_one(dict(payload, action_cmd="click"), **scope)["error"],
                             "operator_seat_action_invalid")


class OperatorSeatBridgeUpgradeTest(unittest.TestCase):
    def test_normal_editor_start_replaces_old_bridges_and_keeps_current_build(self):
        client_dir = Path(__file__).resolve().parent
        startup = client_dir / "init_unreal.py"
        functions = {"_script_bridge_version", "_script_bridge_build", "_launch_cu_bridge"}
        parsed = ast.parse(startup.read_text(encoding="utf-8"))
        startup_functions = ast.Module(
            body=[node for node in parsed.body if isinstance(node, ast.FunctionDef) and node.name in functions],
            type_ignores=[],
        )
        bridge_path = str(client_dir / "uefn_cu_bridge.py")
        running = {"pong": True, "version": 11}
        retire = Mock(return_value=True)
        config = {
            "_bridge": bridge_path, "_bridge_origin": "test fixture",
            "_session": 1, "_BRIDGE_PORT": 8766,
            "_bridge_ping": lambda: running, "_retire_bridge": retire,
            "_find_pythonw": lambda: "fixture-pythonw", "os": os,
            "print": Mock(),
        }
        exec(compile(startup_functions, str(startup), "exec"), config)
        self.assertEqual(config["_script_bridge_version"](bridge_path), 12)
        with patch("subprocess.Popen") as launch:
            config["_launch_cu_bridge"]()
            retire.assert_called_once_with()
            self.assertEqual(launch.call_args.args[0], ["fixture-pythonw", bridge_path])
            running["version"] = 12
            config["_launch_cu_bridge"]()
            self.assertEqual(retire.call_count, 2)
            self.assertEqual(launch.call_count, 2)
            running["build"] = bridge.BRIDGE_BUILD
            config["_launch_cu_bridge"]()
            running["version"] = 13
            config["_launch_cu_bridge"]()
            self.assertEqual(retire.call_count, 2)
            self.assertEqual(launch.call_count, 2)
