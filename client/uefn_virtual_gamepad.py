"""ViGEm Xbox 360 adapter for an already provisioned Windows desktop."""

import ctypes as C
from contextlib import contextmanager
from importlib.util import find_spec
import os
from pathlib import Path


_SUCCESS = 0x20000000
_BUTTONS = {
    "dpad_up": 0x0001, "dpad_down": 0x0002, "dpad_left": 0x0004, "dpad_right": 0x0008,
    "start": 0x0010, "back": 0x0020, "ls": 0x0040, "rs": 0x0080,
    "lb": 0x0100, "rb": 0x0200, "a": 0x1000, "b": 0x2000, "x": 0x4000, "y": 0x8000,
}


class XusbReport(C.Structure):
    _fields_ = [("buttons", C.c_uint16), ("left_trigger", C.c_uint8), ("right_trigger", C.c_uint8),
                ("left_x", C.c_int16), ("left_y", C.c_int16), ("right_x", C.c_int16), ("right_y", C.c_int16)]


def build_report(state):
    if not isinstance(state, dict) or not state or set(state) - {
        "buttons", "left_stick", "right_stick", "left_trigger", "right_trigger"
    }:
        raise ValueError("invalid_gamepad_state")
    buttons = state.get("buttons", [])
    if (not isinstance(buttons, list) or len(buttons) > len(_BUTTONS)
            or any(not isinstance(b, str) or b not in _BUTTONS for b in buttons)
            or len(set(buttons)) != len(buttons)
            or {"dpad_up", "dpad_down"}.issubset(buttons)
            or {"dpad_left", "dpad_right"}.issubset(buttons)):
        raise ValueError("invalid_gamepad_state")

    def bounded(value, low, high):
        return type(value) is int and low <= value <= high

    axes = []
    for key in ("left_stick", "right_stick"):
        pair = state.get(key, [0, 0])
        if not isinstance(pair, list) or len(pair) != 2 or not all(bounded(v, -32768, 32767) for v in pair):
            raise ValueError("invalid_gamepad_state")
        axes.extend(pair)
    triggers = [state.get(key, 0) for key in ("left_trigger", "right_trigger")]
    if not all(bounded(v, 0, 255) for v in triggers):
        raise ValueError("invalid_gamepad_state")
    return XusbReport(sum(_BUTTONS[b] for b in buttons), *triggers, *axes)


def _client_dll():
    configured = os.environ.get("UEFN_VIGEM_CLIENT_DLL")
    if configured:
        path = Path(configured)
        if not path.is_absolute() or not path.is_file():
            raise RuntimeError("vigem_client_dll_invalid")
        return path
    # Use the ABI of an already installed vgamepad client's DLL. The adapter
    # doesn't import the package, whose Windows runtime opens its own bus handle.
    package = find_spec("vgamepad")
    arch = "x64" if C.sizeof(C.c_void_p) == 8 else "x86"
    for root in (package.submodule_search_locations or ()) if package else ():
        path = Path(root).resolve() / "win" / "vigem" / "client" / arch / "ViGEmClient.dll"
        if path.is_file():
            return path
    raise RuntimeError("vigem_client_dll_missing")


def _load_api():
    if os.name != "nt":
        raise RuntimeError("windows_required")
    try:
        api = C.CDLL(str(_client_dll()))
        p, u = C.c_void_p, C.c_uint32
        for name, result, args in (
            ("alloc", p, ()), ("free", None, (p,)),
            ("connect", u, (p,)), ("disconnect", None, (p,)),
            ("target_x360_alloc", p, ()), ("target_free", None, (p,)),
            ("target_add", u, (p, p)), ("target_remove", u, (p, p)),
            ("target_x360_update", u, (p, p, XusbReport)),
        ):
            fn = getattr(api, "vigem_" + name)
            fn.restype, fn.argtypes = result, args
    except (AttributeError, OSError):
        raise RuntimeError("vigem_client_dll_unusable") from None
    return api


def _check(code, operation):
    if code != _SUCCESS:
        raise RuntimeError("%s_0x%08x" % (operation, code))


@contextmanager
def _connection(api):
    client = api.vigem_alloc()
    if not client:
        raise RuntimeError("vigem_client_allocation_failed")
    try:
        _check(api.vigem_connect(client), "vigem_bus_unavailable")
        try:
            yield client
        finally:
            api.vigem_disconnect(client)
    finally:
        api.vigem_free(client)


def probe():
    """Check bus support without creating a controller or emitting input."""
    try:
        with _connection(_load_api()):
            return {"available": True, "transport": "vigem_x360"}
    except RuntimeError as exc:
        return {"available": False, "transport": "vigem_x360", "reason": str(exc)}


@contextmanager
def x360_target():
    api = _load_api()
    target = None
    try:
        with _connection(api) as client:
            target = api.vigem_target_x360_alloc()
            if not target:
                raise RuntimeError("vigem_target_allocation_failed")
            _check(api.vigem_target_add(client, target), "vigem_target_add_failed")

            def send(report):
                _check(api.vigem_target_x360_update(client, target, report), "vigem_update_failed")

            try:
                yield send
            finally:
                _check(api.vigem_target_remove(client, target), "vigem_target_remove_failed")
    finally:
        if target:
            api.vigem_target_free(target)
