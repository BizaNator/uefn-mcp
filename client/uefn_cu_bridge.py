# UEFN-MCP Computer-Use desktop bridge (standalone, NON-UEFN process).
#
# WHY THIS EXISTS, separate from uefn_pyrelay.py:
#   The in-editor relay (uefn_pyrelay.py on :8765) can only screenshot the game
#   VIEWPORT via UE's AutomationLibrary -- it can't see or drive the Slate editor
#   chrome (Details panel, menus, dropdowns, toolbars), and UEFN's Slate UI is
#   not Win32/UIAutomation-accessible. So OS-level Computer-Use needs a SEPARATE
#   desktop process that captures an exact window and injects OS-level mouse /
#   keyboard input.
#
# STANDARD LIBRARY ONLY, on purpose (v3). The first version used pyautogui +
# Pillow, which meant the bridge only worked if those happened to be installed
# in whichever Python launched it -- and init_unreal.py picks that interpreter
# from inside the editor, as the desktop user, independently of whoever ran the
# installer. A bridge that could not import them still bound :8766 and answered
# ping, so the stack looked armed while every cu_* tool failed. This version
# talks to user32/gdi32 through ctypes: any Python 3 on the box can run it.
#
# Run it (auto-launched by init_unreal.py alongside the relay, or manually):
#     pythonw <Project>\Content\Python\uefn_cu_bridge.py
# It MUST run in the logged-on user's interactive session, not session 0: a
# session-0 process has no desktop (windows never become visible, capture is
# empty, SendInput is rejected). A UEFN-spawned child inherits the editor's
# session. Started in session 0 it exits WITHOUT binding the port, so it cannot
# block a working bridge from starting later.
#
# Listens on 127.0.0.1:8766 (CU_BRIDGE_PORT overrides). One JSON request per
# connection, one JSON line back: {"ok": bool, ...}. Field "cmd":
#     ping                              -> {ok, usable, version, screen:[w,h], virtual, monitors, session}
#       probe_gamepad:true adds a ViGEm connection check without attaching a pad.
#     window_screenshot {target?, window?, roi?, shot?, max_edge?, capture_timeout?}
#                                       -> exact-window PNG + identity, digest, scale, origin, shot,
#                                          print_mode, dialogs (other windows of the same process)
#     window_click {shot, x, y, window?, button?, clicks?} -> guarded scoped screenshot click
#     screenshot                        -> scoped_capture_required (legacy desktop requests refuse)
#     click      {x, y, button?, clicks?, interval?, shot?}
#     move       {x, y, duration?, shot?}
#     drag       {x1, y1, x2, y2, button?, duration?, shot?}
#     scroll     {clicks | amount, x?, y?, shot?}
#     type       {text, interval?, mode?}
#     key        {name, presses?}
#     hotkey     {keys:[...]}
#     position                          -> {ok, pos:[x,y]}
#     quit                              (lets a newer bridge take over the port)
#
# COORDINATES are physical desktop pixels with (0,0) at the primary monitor's
# top-left; monitors left of / above it have negative coordinates. A screenshot
# taken with max_edge (downscaled) or a window-local ROI is NOT in that space -- pass the
# "shot" id it returned with any coordinates read off that image and the bridge
# maps them back.
#
# Loopback-only, so no firewall rule and no file share needed; uefn-mcp connects
# locally on the host.

import base64
import json
import hashlib
import math
import datetime
import ntpath
import re
import uuid
import os
import socket
import subprocess
import struct
import sys
import tempfile
import threading
import time
import traceback
import zlib

# Bumped whenever behaviour changes. init_unreal.py replaces a running bridge whose
# version is lower than the deployed script's, and doctor.ps1 / client_status report it.
BRIDGE_VERSION = 12
# Lets the launcher replace older builds of the same wire protocol.
BRIDGE_BUILD = "timed-uefn-editor-stills"

HOST = "127.0.0.1"
PORT = int(os.environ.get("CU_BRIDGE_PORT") or 8766)
_WIN = os.name == "nt"


# ---------------------------------------------------------------------------
# Pure helpers (no Windows calls: unit-tested on any platform)
# ---------------------------------------------------------------------------
WHEEL_DELTA = 120

# Key names follow pyautogui, which is what the cu_key / cu_hotkey tools and
# session_control have always sent.
VK = {
    "backspace": 0x08, "\b": 0x08, "tab": 0x09, "\t": 0x09, "clear": 0x0C,
    "enter": 0x0D, "return": 0x0D, "\n": 0x0D, "\r": 0x0D,
    "shift": 0x10, "ctrl": 0x11, "control": 0x11, "alt": 0x12, "option": 0x12,
    "pause": 0x13, "capslock": 0x14, "esc": 0x1B, "escape": 0x1B, "space": 0x20, " ": 0x20,
    "pageup": 0x21, "pgup": 0x21, "pagedown": 0x22, "pgdn": 0x22, "end": 0x23, "home": 0x24,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28, "select": 0x29, "print": 0x2A,
    "execute": 0x2B, "printscreen": 0x2C, "prntscrn": 0x2C, "prtsc": 0x2C, "prtscr": 0x2C,
    "insert": 0x2D, "ins": 0x2D, "delete": 0x2E, "del": 0x2E, "help": 0x2F,
    "win": 0x5B, "winleft": 0x5B, "command": 0x5B, "cmd": 0x5B, "winright": 0x5C, "apps": 0x5D,
    "sleep": 0x5F,
    "multiply": 0x6A, "add": 0x6B, "separator": 0x6C, "subtract": 0x6D, "decimal": 0x6E, "divide": 0x6F,
    "numlock": 0x90, "scrolllock": 0x91,
    "shiftleft": 0xA0, "shiftright": 0xA1, "ctrlleft": 0xA2, "ctrlright": 0xA3,
    "altleft": 0xA4, "optionleft": 0xA4, "altright": 0xA5, "optionright": 0xA5,
    "browserback": 0xA6, "browserforward": 0xA7, "browserrefresh": 0xA8, "browserstop": 0xA9,
    "browsersearch": 0xAA, "browserfavorites": 0xAB, "browserhome": 0xAC,
    "volumemute": 0xAD, "volumedown": 0xAE, "volumeup": 0xAF,
    "nexttrack": 0xB0, "prevtrack": 0xB1, "stop": 0xB2, "playpause": 0xB3,
    "launchmail": 0xB4, "launchmediaselect": 0xB5, "launchapp1": 0xB6, "launchapp2": 0xB7,
}
for _i in range(10):
    VK["num%d" % _i] = 0x60 + _i
for _i in range(1, 25):
    VK["f%d" % _i] = 0x6F + _i
del _i

# US-layout fallback for punctuation, used only where VkKeyScanW is unavailable
# (non-Windows test runs): char -> (vk, needs_shift).
_OEM = {
    ";": (0xBA, False), ":": (0xBA, True), "=": (0xBB, False), "+": (0xBB, True),
    ",": (0xBC, False), "<": (0xBC, True), "-": (0xBD, False), "_": (0xBD, True),
    ".": (0xBE, False), ">": (0xBE, True), "/": (0xBF, False), "?": (0xBF, True),
    "`": (0xC0, False), "~": (0xC0, True), "[": (0xDB, False), "{": (0xDB, True),
    "\\": (0xDC, False), "|": (0xDC, True), "]": (0xDD, False), "}": (0xDD, True),
    "'": (0xDE, False), '"': (0xDE, True),
    "!": (0x31, True), "@": (0x32, True), "#": (0x33, True), "$": (0x34, True), "%": (0x35, True),
    "^": (0x36, True), "&": (0x37, True), "*": (0x38, True), "(": (0x39, True), ")": (0x30, True),
}
# Keys that need the "extended" flag to be the key they claim to be.
EXTENDED = {0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0x90,
            0xA3, 0xA5}
BUTTONS = {"left": (0x0002, 0x0004), "right": (0x0008, 0x0010), "middle": (0x0020, 0x0040)}


def parse_key(name, char_lookup=None):
    """Key name or single character -> (virtual_key, needs_shift).

    `char_lookup(ch)` resolves punctuation on the live keyboard layout; without it a
    US layout is assumed. Raises ValueError for a name nothing recognises -- the old
    bridge ignored those silently, so a typo looked like a key press that did nothing.
    """
    if not isinstance(name, str) or name == "":
        raise ValueError("empty key name")
    if len(name) == 1:
        if "a" <= name <= "z":
            return ord(name) - 32, False
        if "A" <= name <= "Z":
            return ord(name), True
        if "0" <= name <= "9":
            return ord(name), False
        if name in VK:
            return VK[name], False
        if char_lookup is not None:
            found = char_lookup(name)
            if found is not None:
                return found
        if name in _OEM:
            return _OEM[name]
        raise ValueError("no key produces %r on this keyboard layout" % name)
    key = name.strip().lower()
    if key in VK:
        return VK[key], False
    raise ValueError("unknown key name %r (examples: enter, esc, tab, space, delete, up, f5, ctrl, alt, shift, win)" % name)


def wheel_delta(req):
    """Raw wheel delta for a scroll request. `clicks` are wheel notches (positive = up);
    `amount` is the raw delta the v1 bridge passed straight through (120 = one notch),
    kept so existing callers scroll exactly as far as they did."""
    if req.get("clicks") is not None:
        return int(round(float(req["clicks"]) * WHEEL_DELTA))
    return int(req.get("amount", 0))


class Shots(object):
    """Remembers how each screenshot maps to the desktop, so coordinates read off a
    downscaled or cropped image can be turned back into desktop pixels."""

    def __init__(self, keep=64):
        self._keep = keep
        self._seq = 0
        self._shots = {}
        self._order = []

    def add(self, origin_x, origin_y, scale, sid=None):
        self._seq += 1
        sid = sid or "s%d" % self._seq
        self._shots[sid] = (int(origin_x), int(origin_y), float(scale))
        self._order.append(sid)
        while len(self._order) > self._keep:
            self._shots.pop(self._order.pop(0), None)
        return sid

    def to_screen(self, sid, x, y):
        if sid is None or sid == "":
            return int(round(float(x))), int(round(float(y)))
        if sid not in self._shots:
            raise ValueError("unknown shot id %r -- take a new screenshot and use the id it returns" % (sid,))
        ox, oy, scale = self._shots[sid]
        return int(round(ox + float(x) / scale)), int(round(oy + float(y) / scale))


def scaled_size(w, h, max_edge):
    """-> (scale, out_w, out_h). max_edge <= 0 means native size."""
    scale = 1.0
    if max_edge and max_edge > 0 and max(w, h) > max_edge:
        scale = float(max_edge) / float(max(w, h))
    return scale, max(1, int(round(w * scale))), max(1, int(round(h * scale)))


# TypeSafe Jev (and most vision models) want each image side within 280..1568 px.
CAPTURE_MIN_SIDE = 280
CAPTURE_MAX_SIDE = 1568
CAPTURE_DEFAULT_EDGE = 1280


def clamp_capture_edge(max_edge):
    """Free max_edge (positive int) clamped into [CAPTURE_MIN_SIDE, CAPTURE_MAX_SIDE]."""
    if type(max_edge) is not int or not 1 <= max_edge <= 100000:
        raise ValueError("invalid_capture_bounds")
    return min(CAPTURE_MAX_SIDE, max(CAPTURE_MIN_SIDE, max_edge))


def window_capture_size(w, h, max_edge):
    """-> (scale, out_w, out_h) for a window capture.

    The long side is reduced to max_edge (never enlarged for that). If that leaves
    the short side under CAPTURE_MIN_SIDE, scale up (even above 1) until it reaches
    CAPTURE_MIN_SIDE, but never past CAPTURE_MAX_SIDE on the long side. Only an
    extreme aspect ratio (> 1568:280) can still leave the short side under 280."""
    long_side, short_side = max(w, h), min(w, h)
    scale = min(1.0, float(max_edge) / float(long_side))
    if short_side * scale < CAPTURE_MIN_SIDE:
        scale = min(float(CAPTURE_MIN_SIDE) / float(short_side), float(CAPTURE_MAX_SIDE) / float(long_side))
    return scale, max(1, int(round(w * scale))), max(1, int(round(h * scale)))


# Blank detection samples at most this many pixels: O(samples), not O(bytes).
BLANK_SAMPLES = 4096
BLANK_DARK_MAX = 16      # luma at or below this is "black" (GPU surface PrintWindow could not read)
BLANK_SPREAD_MAX = 6     # p99 - p1 luma at or below this is "uniform" (one flat fill)


def capture_blank_reason(bgra, w, h):
    """None for a usable image, else 'near_black' or 'near_uniform'.

    PrintWindow on a surface it cannot read (a GPU viewport, an occluded or
    not-yet-painted window) returns success with black or one flat fill, so an
    all-zero test is not enough. The 1st..99th percentile luma of a strided
    sample decides: at most BLANK_SAMPLES pixels, gathered with C-level slicing,
    so the cost does not grow with the window."""
    n = w * h
    if n < 1 or len(bgra) < n * 4:
        return "near_uniform"
    step = max(1, n // BLANK_SAMPLES)
    # Coprime with the width (and odd) so the samples walk across every column
    # instead of hitting the same columns, or one phase of a pattern, each row.
    while step > 1 and (step % 2 == 0 or math.gcd(step, w) != 1):
        step += 1
    stride = 4 * step
    b, g, r = bgra[0::stride], bgra[1::stride], bgra[2::stride]
    luma = sorted((299 * rr + 587 * gg + 114 * bb) // 1000 for bb, gg, rr in zip(b, g, r))
    lo, hi = luma[len(luma) // 100], luma[len(luma) - 1 - len(luma) // 100]
    if hi <= BLANK_DARK_MAX:
        return "near_black"
    if hi - lo <= BLANK_SPREAD_MAX:
        return "near_uniform"
    return None


def encode_png(bgra, w, h):
    """Top-down 32-bit BGRA bytes -> PNG (8-bit RGB)."""
    rgb = bytearray(w * h * 3)
    rgb[0::3] = bgra[2::4]
    rgb[1::3] = bgra[1::4]
    rgb[2::3] = bgra[0::4]
    stride = w * 3
    raw = bytearray((stride + 1) * h)  # one filter byte (0 = none) per row
    for y in range(h):
        raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)] = rgb[y * stride:(y + 1) * stride]

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b""))


_SHOTS = Shots()


# ---------------------------------------------------------------------------
# Windows
# ---------------------------------------------------------------------------
if _WIN:
    import ctypes
    import ctypes.wintypes as wt

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    # Per-monitor DPI awareness BEFORE any metric or cursor call, so every coordinate
    # is a physical pixel on every monitor (the v1 bridge was system-DPI-aware only,
    # which is wrong on a secondary monitor with a different scale factor).
    try:
        user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = wt.BOOL
        if not user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            raise OSError("per-monitor-v2 not available")
    except Exception:
        try:
            ctypes.WinDLL("shcore").SetProcessDpiAwareness(2)
        except Exception:
            try:
                user32.SetProcessDPIAware()
            except Exception:
                pass

    ULONG_PTR = ctypes.c_size_t

    class MOUSEINPUT(ctypes.Structure):
        _fields_ = [("dx", wt.LONG), ("dy", wt.LONG), ("mouseData", wt.DWORD), ("dwFlags", wt.DWORD),
                    ("time", wt.DWORD), ("dwExtraInfo", ULONG_PTR)]

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", wt.WORD), ("wScan", wt.WORD), ("dwFlags", wt.DWORD), ("time", wt.DWORD),
                    ("dwExtraInfo", ULONG_PTR)]

    class HARDWAREINPUT(ctypes.Structure):
        _fields_ = [("uMsg", wt.DWORD), ("wParamL", wt.WORD), ("wParamH", wt.WORD)]

    class _INPUTUNION(ctypes.Union):
        _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

    class INPUT(ctypes.Structure):
        _anonymous_ = ("u",)
        _fields_ = [("type", wt.DWORD), ("u", _INPUTUNION)]

    class BITMAPINFOHEADER(ctypes.Structure):
        _fields_ = [("biSize", wt.DWORD), ("biWidth", wt.LONG), ("biHeight", wt.LONG), ("biPlanes", wt.WORD),
                    ("biBitCount", wt.WORD), ("biCompression", wt.DWORD), ("biSizeImage", wt.DWORD),
                    ("biXPelsPerMeter", wt.LONG), ("biYPelsPerMeter", wt.LONG), ("biClrUsed", wt.DWORD),
                    ("biClrImportant", wt.DWORD)]

    MONITORENUMPROC = ctypes.WINFUNCTYPE(wt.BOOL, wt.HANDLE, wt.HDC, ctypes.POINTER(wt.RECT), wt.LPARAM)

    def _proto(dll, name, restype, *argtypes):
        fn = getattr(dll, name)
        fn.restype = restype
        fn.argtypes = list(argtypes)
        return fn

    SendInput = _proto(user32, "SendInput", wt.UINT, wt.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
    GetSystemMetrics = _proto(user32, "GetSystemMetrics", ctypes.c_int, ctypes.c_int)
    GetCursorPos = _proto(user32, "GetCursorPos", wt.BOOL, ctypes.POINTER(wt.POINT))
    SetCursorPos = _proto(user32, "SetCursorPos", wt.BOOL, ctypes.c_int, ctypes.c_int)
    MapVirtualKeyW = _proto(user32, "MapVirtualKeyW", wt.UINT, wt.UINT, wt.UINT)
    VkKeyScanW = _proto(user32, "VkKeyScanW", ctypes.c_short, wt.WCHAR)
    GetDC = _proto(user32, "GetDC", wt.HDC, wt.HWND)
    ReleaseDC = _proto(user32, "ReleaseDC", ctypes.c_int, wt.HWND, wt.HDC)
    EnumDisplayMonitors = _proto(user32, "EnumDisplayMonitors", wt.BOOL, wt.HDC, ctypes.c_void_p,
                                 MONITORENUMPROC, wt.LPARAM)
    OpenInputDesktop = _proto(user32, "OpenInputDesktop", ctypes.c_void_p, wt.DWORD, wt.BOOL, wt.DWORD)
    CloseDesktop = _proto(user32, "CloseDesktop", wt.BOOL, ctypes.c_void_p)
    GetUserObjectInformationW = _proto(user32, "GetUserObjectInformationW", wt.BOOL, ctypes.c_void_p, ctypes.c_int,
                                       ctypes.c_void_p, wt.DWORD, ctypes.POINTER(wt.DWORD))
    CreateCompatibleDC = _proto(gdi32, "CreateCompatibleDC", wt.HDC, wt.HDC)
    CreateCompatibleBitmap = _proto(gdi32, "CreateCompatibleBitmap", wt.HANDLE, wt.HDC, ctypes.c_int, ctypes.c_int)
    SelectObject = _proto(gdi32, "SelectObject", wt.HANDLE, wt.HDC, wt.HANDLE)
    DeleteObject = _proto(gdi32, "DeleteObject", wt.BOOL, wt.HANDLE)
    DeleteDC = _proto(gdi32, "DeleteDC", wt.BOOL, wt.HDC)
    StretchBlt = _proto(gdi32, "StretchBlt", wt.BOOL, wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                        ctypes.c_int, wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.DWORD)
    SetStretchBltMode = _proto(gdi32, "SetStretchBltMode", ctypes.c_int, wt.HDC, ctypes.c_int)
    SetBrushOrgEx = _proto(gdi32, "SetBrushOrgEx", wt.BOOL, wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_void_p)
    GetDIBits = _proto(gdi32, "GetDIBits", ctypes.c_int, wt.HDC, wt.HANDLE, wt.UINT, wt.UINT, ctypes.c_void_p,
                       ctypes.c_void_p, wt.UINT)
    GetCurrentProcessId = _proto(kernel32, "GetCurrentProcessId", wt.DWORD)
    ProcessIdToSessionId = _proto(kernel32, "ProcessIdToSessionId", wt.BOOL, wt.DWORD, ctypes.POINTER(wt.DWORD))

    # Capture identities never inspect command lines, accounts, or window titles.
    EnumWindows = _proto(user32, "EnumWindows", wt.BOOL, ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM), wt.LPARAM)
    EnumChildWindows = _proto(user32, "EnumChildWindows", wt.BOOL, ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM), wt.LPARAM)
    GetSystemDirectoryW = _proto(kernel32, "GetSystemDirectoryW", wt.UINT, wt.LPWSTR, wt.UINT)
    IsWindow = _proto(user32, "IsWindow", wt.BOOL, wt.HWND)
    IsWindowVisible = _proto(user32, "IsWindowVisible", wt.BOOL, wt.HWND)
    IsIconic = _proto(user32, "IsIconic", wt.BOOL, wt.HWND)
    GetWindow = _proto(user32, "GetWindow", wt.HWND, wt.HWND, wt.UINT)
    GetAncestor = _proto(user32, "GetAncestor", wt.HWND, wt.HWND, wt.UINT)
    GetWindowRect = _proto(user32, "GetWindowRect", wt.BOOL, wt.HWND, ctypes.POINTER(wt.RECT))
    GetWindowThreadProcessId = _proto(user32, "GetWindowThreadProcessId", wt.DWORD, wt.HWND, ctypes.POINTER(wt.DWORD))
    PrintWindow = _proto(user32, "PrintWindow", wt.BOOL, wt.HWND, wt.HDC, wt.UINT)
    # GetWindowText on another process's window reads the stored caption and does
    # not send WM_GETTEXT, so a hung editor cannot block it. Titles only rank the
    # main editor window and label reported dialogs; they are never identity.
    GetWindowTextW = _proto(user32, "GetWindowTextW", ctypes.c_int, wt.HWND, wt.LPWSTR, ctypes.c_int)
    GetClassNameW = _proto(user32, "GetClassNameW", ctypes.c_int, wt.HWND, wt.LPWSTR, ctypes.c_int)
    PatBlt = _proto(gdi32, "PatBlt", wt.BOOL, wt.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.DWORD)
    OpenProcess = _proto(kernel32, "OpenProcess", wt.HANDLE, wt.DWORD, wt.BOOL, wt.DWORD)
    CloseHandle = _proto(kernel32, "CloseHandle", wt.BOOL, wt.HANDLE)
    QueryFullProcessImageNameW = _proto(kernel32, "QueryFullProcessImageNameW", wt.BOOL, wt.HANDLE, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD))
    GetProcessTimes = _proto(kernel32, "GetProcessTimes", wt.BOOL, wt.HANDLE, ctypes.POINTER(wt.FILETIME), ctypes.POINTER(wt.FILETIME), ctypes.POINTER(wt.FILETIME), ctypes.POINTER(wt.FILETIME))
    GetPackageFamilyName = _proto(kernel32, "GetPackageFamilyName", wt.LONG, wt.HANDLE, ctypes.POINTER(wt.UINT), wt.LPWSTR)
    DwmGetWindowAttribute = _proto(ctypes.WinDLL("dwmapi"), "DwmGetWindowAttribute", wt.LONG,
                                  wt.HWND, wt.DWORD, ctypes.c_void_p, wt.DWORD)

    def _input_foreground_root():
        foreground = _proto(user32, "GetForegroundWindow", wt.HWND)()
        return str(int(GetAncestor(foreground, 2) or 0))

    def _input_window_at_point_root(x, y):
        hwnd = _proto(user32, "WindowFromPoint", wt.HWND, wt.POINT)(wt.POINT(x, y))
        return str(int(GetAncestor(hwnd, 2) or 0))

    class GUITHREADINFO(ctypes.Structure):
        _fields_ = [("cbSize", wt.DWORD), ("flags", wt.DWORD)] + [
            (name, wt.HWND) for name in ("hwndActive", "hwndFocus", "hwndCapture", "hwndMenuOwner", "hwndMoveSize", "hwndCaret")
        ] + [("rcCaret", wt.RECT)]

    def _input_gui_info():
        info = GUITHREADINFO(cbSize=ctypes.sizeof(GUITHREADINFO))
        get_info = _proto(user32, "GetGUIThreadInfo", wt.BOOL, wt.DWORD, ctypes.POINTER(GUITHREADINFO))
        if not get_info(0, ctypes.byref(info)):
            raise ValueError("input_focus_unavailable")
        return info

    def _input_mouse_capture_root():
        capture = _input_gui_info().hwndCapture
        if not capture:
            return None
        root = GetAncestor(capture, 2)
        if not root:
            raise ValueError("input_capture_unavailable")
        return str(int(root))

    def _xbox_owns_input_window(identity, hwnd):
        app = identity.get("hosted_app") or identity
        app_hwnd = int(app["hwnd"])
        if not hwnd or int(GetAncestor(hwnd, 2) or 0) != int(identity["hwnd"]):
            return False
        pid = wt.DWORD()
        if not GetWindowThreadProcessId(hwnd, ctypes.byref(pid)) or pid.value != app["pid"]:
            return False
        is_child = _proto(user32, "IsChild", wt.BOOL, wt.HWND, wt.HWND)
        return int(hwnd) == app_hwnd or bool(is_child(app_hwnd, hwnd))

    def _guard_xbox_focus(identity):
        if not _xbox_owns_input_window(identity, _input_gui_info().hwndFocus):
            raise ValueError("window_focus_changed")

    def _guard_xbox_point(identity, pos):
        hwnd = _proto(user32, "WindowFromPoint", wt.HWND, wt.POINT)(wt.POINT(*pos))
        capture = _input_gui_info().hwndCapture
        if capture and not _xbox_owns_input_window(identity, capture):
            raise ValueError("input_mouse_captured_elsewhere")
        if not _xbox_owns_input_window(identity, hwnd):
            raise ValueError("input_point_occluded")

    def _input_mouse_buttons_down():
        state = _proto(user32, "GetAsyncKeyState", ctypes.c_short, ctypes.c_int)
        return any(state(vk) & 0x8000 for vk in (1, 2, 4, 5, 6))

    def _input_modifiers_down():
        state = _proto(user32, "GetAsyncKeyState", ctypes.c_short, ctypes.c_int)
        return any(state(vk) & 0x8000 for vk in (0x10, 0x11, 0x12, 0x5B, 0x5C))

    def _input_post_close(hwnd):
        # WM_CLOSE is a request, never a process kill or an exit verdict.
        post = _proto(user32, "PostMessageW", wt.BOOL, wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
        if not post(int(hwnd), 0x0010, 0, 0):
            raise RuntimeError("window_close_request_failed")

    def _console_window_details(hwnd, pid, handle, executable):
        target_session = wt.DWORD()
        if not ProcessIdToSessionId(pid, ctypes.byref(target_session)) or target_session.value != session_id():
            raise ValueError("window_identity_unavailable")
        cloak = wt.DWORD()
        if DwmGetWindowAttribute(hwnd, 14, ctypes.byref(cloak), ctypes.sizeof(cloak)) != 0:  # DWMWA_CLOAKED
            raise ValueError("window_unavailable")
        window_class = _window_class(hwnd)
        if not 0 < len(window_class) <= 254:
            raise ValueError("window_identity_unavailable")
        details = {"window_class": window_class, "cloaked": bool(cloak.value)}
        if executable in CONSOLE_CAPTURE_TARGETS["xbox"]:
            details["package_family"] = _package_family(handle)
        return details

    def _package_family(handle):
        family = ctypes.create_unicode_buffer(256)
        length = wt.UINT(len(family))
        if GetPackageFamilyName(handle, ctypes.byref(length), family) == 0:
            return family.value
        return None

    def _process_identity(handle):
        path = ctypes.create_unicode_buffer(32768)
        size = wt.DWORD(len(path))
        creation, exit_time, kernel, user = wt.FILETIME(), wt.FILETIME(), wt.FILETIME(), wt.FILETIME()
        if not QueryFullProcessImageNameW(handle, 0, path, ctypes.byref(size)) or not GetProcessTimes(
                handle, ctypes.byref(creation), ctypes.byref(exit_time), ctypes.byref(kernel), ctypes.byref(user)):
            raise ValueError("window_identity_unavailable")
        return path.value, str((creation.dwHighDateTime << 32) | creation.dwLowDateTime)

    def _xbox_frame_child(hwnd, frame_pid, host_path):
        system_dir = ctypes.create_unicode_buffer(32768)
        length = GetSystemDirectoryW(system_dir, len(system_dir))
        if not 0 < length < len(system_dir) or ntpath.normcase(host_path) != ntpath.normcase(
                ntpath.join(system_dir.value, FRAME_HOST_IMAGE)):
            raise ValueError("window_target_mismatch")

        # A shell frame's caption is shared. Bind its visible app content to the
        # installed package, and refuse a second visible hosted app window.
        children = []
        def callback(child, _):
            if (IsWindowVisible(child) and int(GetAncestor(child, 2) or 0) == hwnd
                    and _window_class(child).casefold() == "windows.ui.core.corewindow"):
                child_pid = wt.DWORD()
                if GetWindowThreadProcessId(child, ctypes.byref(child_pid)) and child_pid.value != frame_pid:
                    children.append((int(child), child_pid.value))
            return len(children) < 2

        cb = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)(callback)
        EnumChildWindows(hwnd, cb, 0)  # return value is unused by Win32
        if len(children) != 1:
            raise ValueError("window_target_mismatch")
        child, pid = children[0]
        child_session = wt.DWORD()
        if not ProcessIdToSessionId(pid, ctypes.byref(child_session)) or child_session.value != session_id():
            raise ValueError("window_target_mismatch")
        handle = OpenProcess(0x1000, False, pid)
        if not handle:
            raise ValueError("window_target_mismatch")
        try:
            path, started = _process_identity(handle)
            image = CONSOLE_IMAGES.get(ntpath.basename(path).casefold())
            family = _package_family(handle)
            if image not in CONSOLE_CAPTURE_TARGETS["xbox"] or (family or "").casefold() != XBOX_PACKAGE_FAMILY:
                raise ValueError("window_target_mismatch")
        finally:
            CloseHandle(handle)
        return {"hwnd": str(child), "pid": pid, "process_started": started,
                "executable": image, "package_family": family}

    def _capture_window_identity(hwnd):
        try:
            context = _proto(user32, "GetThreadDpiAwarenessContext", ctypes.c_void_p)()
            awareness = _proto(user32, "GetAwarenessFromDpiAwarenessContext", ctypes.c_int, ctypes.c_void_p)(context)
        except (AttributeError, OSError):
            raise ValueError("capture_dpi_unavailable") from None
        if awareness != 2:  # per-monitor aware: physical pixels on every display
            raise ValueError("capture_dpi_unavailable")
        hwnd = int(hwnd)
        if not IsWindow(hwnd) or not IsWindowVisible(hwnd) or IsIconic(hwnd) or int(GetAncestor(hwnd, 2) or 0) != hwnd:
            raise ValueError("window_unavailable")
        pid = wt.DWORD()
        if not GetWindowThreadProcessId(hwnd, ctypes.byref(pid)):
            raise ValueError("window_identity_unavailable")
        handle = OpenProcess(0x1000, False, pid.value)  # QUERY_LIMITED_INFORMATION
        if not handle:
            raise ValueError("window_identity_unavailable")
        try:
            path, started = _process_identity(handle)
            executable = ntpath.basename(path)
            canonical = CONSOLE_IMAGES.get(executable.casefold())
            details = _console_window_details(hwnd, pid.value, handle, canonical) if canonical else {}
            if executable.casefold() == FRAME_HOST_IMAGE.casefold():
                details = _console_window_details(hwnd, pid.value, handle, FRAME_HOST_IMAGE)
                if details["window_class"].casefold() != FRAME_HOST_CLASS:
                    raise ValueError("window_target_mismatch")
                details["hosted_app"] = _xbox_frame_child(hwnd, pid.value, path)
        finally:
            CloseHandle(handle)
        owners, owner = [], int(GetWindow(hwnd, 4) or 0)  # GW_OWNER
        while owner:
            if len(owners) >= 8 or str(owner) in owners or owner == hwnd:
                raise ValueError("window_owner_unverifiable")
            owner_pid = wt.DWORD()
            if not IsWindow(owner) or not GetWindowThreadProcessId(owner, ctypes.byref(owner_pid)) or owner_pid.value != pid.value:
                raise ValueError("window_owner_unverifiable")
            owners.append(str(owner))
            owner = int(GetWindow(owner, 4) or 0)
        rect = wt.RECT()
        if not GetWindowRect(hwnd, ctypes.byref(rect)):
            raise ValueError("window_bounds_unavailable")
        return {"hwnd": str(hwnd), "pid": pid.value, "process_started": started, "executable": executable,
                "rect": [rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top], "owner_chain": owners, **details}

    def _window_title(hwnd):
        buf = ctypes.create_unicode_buffer(256)
        GetWindowTextW(int(hwnd), buf, len(buf))
        return buf.value

    def _window_class(hwnd):
        buf = ctypes.create_unicode_buffer(256)
        GetClassNameW(int(hwnd), buf, len(buf))
        return buf.value

    def _list_capture_windows(target):
        """Every visible top-level window of the target executable, owned dialogs
        included, as (identity, title) pairs. Selection happens in
        _choose_capture_window, so an unowned dialog cannot hide the main window."""
        found = []
        def callback(hwnd, _):
            try:
                identity = _capture_window_identity(hwnd)
                if _capture_executable(identity, target) and not _is_shell_window(hwnd):
                    found.append((identity, _window_title(hwnd)))
            except (ValueError, OSError):
                pass  # ineligible/unknown windows are never capture targets
            return True
        cb = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)(callback)
        if not EnumWindows(cb, 0):
            raise ValueError("window_enumeration_failed")
        return found

    def _capture_window_pixels_native(identity, roi, max_edge):
        # Print only the target into a private bitmap. No screen blit fallback.
        width, height = identity["rect"][2:]
        scale, ow, oh = window_capture_size(roi[2], roi[3], max_edge)
        screen = GetDC(None)  # compatibility DC only, never a pixel source
        if not screen:
            raise RuntimeError("window_capture_failed")
        full_dc = out_dc = full_bmp = out_bmp = old_full = old_out = None
        try:
            full_dc, out_dc = CreateCompatibleDC(screen), CreateCompatibleDC(screen)
            full_bmp, out_bmp = CreateCompatibleBitmap(screen, width, height), CreateCompatibleBitmap(screen, ow, oh)
            if not all((full_dc, out_dc, full_bmp, out_bmp)):
                raise RuntimeError("window_capture_failed")
            old_full, old_out = SelectObject(full_dc, full_bmp), SelectObject(out_dc, out_bmp)
            if old_full in (None, 0, -1, 0xffffffffffffffff) or old_out in (None, 0, -1, 0xffffffffffffffff):
                raise RuntimeError("window_capture_failed")
            # A successful but non-painting target must yield known blank pixels,
            # not whatever data a newly allocated GDI bitmap happened to contain.
            # PW_RENDERFULLCONTENT (0x2) asks DWM for the composed surface, which is
            # what makes a GPU-rendered viewport (UEFN, the Fortnite client) come
            # back non-black. Pre-8.1 Windows rejects the flag: retry legacy once.
            hwnd = int(identity["hwnd"])
            if not PatBlt(full_dc, 0, 0, width, height, 0x00000042):
                raise RuntimeError("window_capture_failed")
            print_mode = "full_content"
            if not PrintWindow(hwnd, full_dc, PW_RENDERFULLCONTENT):
                print_mode = "legacy"
                if not PatBlt(full_dc, 0, 0, width, height, 0x00000042) or not PrintWindow(hwnd, full_dc, 0):
                    raise RuntimeError("window_capture_failed")
            SetStretchBltMode(out_dc, 4)
            SetBrushOrgEx(out_dc, 0, 0, None)
            if not StretchBlt(out_dc, 0, 0, ow, oh, full_dc, roi[0], roi[1], roi[2], roi[3], 0x00CC0020):
                raise RuntimeError("window_capture_failed")
            SelectObject(out_dc, old_out); old_out = None
            info = BITMAPINFOHEADER()
            info.biSize = ctypes.sizeof(BITMAPINFOHEADER)
            info.biWidth, info.biHeight, info.biPlanes, info.biBitCount = ow, -oh, 1, 32
            buf = ctypes.create_string_buffer(ow * oh * 4)
            if GetDIBits(out_dc, out_bmp, 0, oh, buf, ctypes.byref(info), 0) != oh:
                raise RuntimeError("window_capture_failed")
            return buf.raw, ow, oh, scale, print_mode
        finally:
            if old_out: SelectObject(out_dc, old_out)
            if old_full: SelectObject(full_dc, old_full)
            if out_bmp: DeleteObject(out_bmp)
            if full_bmp: DeleteObject(full_bmp)
            if out_dc: DeleteDC(out_dc)
            if full_dc: DeleteDC(full_dc)
            ReleaseDC(None, screen)

    M_MOVE, M_ABSOLUTE, M_VIRTUALDESK, M_WHEEL = 0x0001, 0x8000, 0x4000, 0x0800
    K_EXTENDED, K_KEYUP, K_UNICODE = 0x0001, 0x0002, 0x0004

    def session_id():
        sid = wt.DWORD(0)
        ProcessIdToSessionId(GetCurrentProcessId(), ctypes.byref(sid))
        return sid.value

    def input_desktop():
        """Name of the desktop that currently receives input: 'Default' when the user's
        desktop is live, 'Winlogon' on the lock screen / a UAC prompt, None in session 0."""
        handle = OpenInputDesktop(0, False, 0x0001)
        if not handle:
            return None
        try:
            buf = ctypes.create_unicode_buffer(256)
            needed = wt.DWORD(0)
            if GetUserObjectInformationW(handle, 2, buf, ctypes.sizeof(buf), ctypes.byref(needed)):
                return buf.value
            return None
        finally:
            CloseDesktop(handle)

    def desktop_problem():
        """None when this process can see and drive the desktop, else why it cannot."""
        sid = session_id()
        if sid == 0:
            return ("the bridge is running in Windows session 0 (services/SSH), which has no desktop. "
                    "It must be started from the logged-on user's session -- bounce UEFN from the desktop.")
        name = input_desktop()
        if name is None or name.lower() != "default":
            return ("the desktop is not available for input right now (input desktop: %r) -- it is locked, "
                    "or a UAC prompt / secure screen is showing." % (name,))
        return None

    def primary_size():
        return GetSystemMetrics(0), GetSystemMetrics(1)

    def virtual_rect():
        return GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79)

    def monitors():
        out = []

        def cb(_hmon, _hdc, lprect, _lparam):
            r = lprect.contents
            out.append([r.left, r.top, r.right - r.left, r.bottom - r.top])
            return True

        EnumDisplayMonitors(None, None, MONITORENUMPROC(cb), 0)
        return out

    # ---- input ----
    def _send(inp):
        if SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT)) != 1:
            raise RuntimeError("Windows rejected the input: the target window is elevated (run as administrator) "
                               "or the desktop is locked / showing a UAC prompt")

    def _mouse(flags, dx=0, dy=0, data=0):
        inp = INPUT(type=0)
        inp.mi = MOUSEINPUT(dx, dy, data & 0xFFFFFFFF, flags, 0, 0)
        _send(inp)

    def cursor_pos():
        p = wt.POINT()
        GetCursorPos(ctypes.byref(p))
        return p.x, p.y

    def move_abs(x, y):
        vx, vy, vw, vh = virtual_rect()
        nx = int(round((x - vx) * 65535.0 / max(vw - 1, 1)))
        ny = int(round((y - vy) * 65535.0 / max(vh - 1, 1)))
        _mouse(M_MOVE | M_ABSOLUTE | M_VIRTUALDESK, nx, ny)
        if cursor_pos() != (int(x), int(y)):
            SetCursorPos(int(x), int(y))

    def glide(x, y, duration):
        """Move through intermediate points: drags and hover states need the motion."""
        x0, y0 = cursor_pos()
        steps = max(1, int(float(duration) / 0.01)) if duration and duration > 0 else 1
        for i in range(1, steps + 1):
            t = i / float(steps)
            t = t * t * (3 - 2 * t)
            move_abs(x0 + (x - x0) * t, y0 + (y - y0) * t)
            if steps > 1:
                time.sleep(float(duration) / steps)
        move_abs(x, y)

    def _layout_lookup(ch):
        r = VkKeyScanW(ch)
        if r == -1:
            return None
        mods = (r >> 8) & 0xFF
        if mods & 0x06:  # needs Ctrl/Alt (AltGr): not a plain key press
            return None
        return r & 0xFF, bool(mods & 1)

    def key_event(vk, up=False):
        inp = INPUT(type=1)
        flags = (K_KEYUP if up else 0) | (K_EXTENDED if vk in EXTENDED else 0)
        inp.ki = KEYBDINPUT(vk, MapVirtualKeyW(vk, 0), flags, 0, 0)
        _send(inp)

    def unicode_event(unit, up=False):
        inp = INPUT(type=1)
        inp.ki = KEYBDINPUT(0, unit, K_UNICODE | (K_KEYUP if up else 0), 0, 0)
        _send(inp)

    def press(vk, shift=False, hold=0.02):
        if shift:
            key_event(0x10)
        try:
            key_event(vk)
            time.sleep(hold)
            key_event(vk, up=True)
        finally:
            if shift:
                key_event(0x10, up=True)



# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------
def _point(req, xk="x", yk="y"):
    return _SHOTS.to_screen(req.get("shot"), req[xk], req[yk])


def _button(req):
    name = str(req.get("button", "left")).lower()
    if name not in BUTTONS:
        raise ValueError("unknown mouse button %r (left, right, middle)" % name)
    return name, BUTTONS[name]


def _do_ping(req):
    out = {"ok": True, "pong": True, "version": BRIDGE_VERSION, "build": BRIDGE_BUILD, "backend": "native", "pid": os.getpid(),
           "python": "%d.%d.%d" % sys.version_info[:3],
           "capabilities": {"window_input": 1, "window_click": 1, "mouse_hold": True, "ptt": True,
                            # max_age_ms is optional in window_input and the gamepad worker:
                            # absent means no frame-age check (owner ruling, off by default).
                            "input_max_age_optional": True,
                            # Largest accepted explicit max_age_ms (a type bound, not a policy cap).
                            "input_max_age_ms": INPUT_MAX_AGE_LIMIT_MS,
                            # hold/ptt ms accepted (type bound: the runner's 1800 s run ceiling;
                            # no policy cap). input_cancel interrupts a hold and releases the key.
                            "hold_max_ms": HOLD_MS_TYPE_BOUND, "input_cancel": True, "input_status": True}}
    probe_gamepad = req.get("probe_gamepad") is True
    if not _WIN:
        out.update(usable=False, problem="the bridge only runs on Windows", screen=None)
        if probe_gamepad:
            out["gamepad"] = {"available": False, "reason": "windows_required"}
        return out
    problem = desktop_problem()
    w, h = primary_size()
    out.update(usable=problem is None, screen=[w, h], virtual=list(virtual_rect()), monitors=monitors(),
               session=session_id())
    if problem:
        out["problem"] = problem
    if probe_gamepad:
        try:
            if problem:
                raise RuntimeError("desktop_unusable")
            result = _gamepad_worker({})
            out["gamepad"] = result["gamepad"] if result.get("ok") else {"available": False, "reason": result["error"]}
        except RuntimeError as exc:
            out["gamepad"] = {"available": False, "reason": str(exc)}
    return out


# Same executable the watchdog, setup.ps1, relaunch_editor.ps1 and
# get_editor_dialogs target (src/editor-dialogs.js EDITOR_PROCESS_NAME).
UEFN_EDITOR_EXE = "UnrealEditorFortnite-Win64-Shipping.exe"
FORTNITE_CLIENT_EXE = "FortniteClient-Win64-Shipping.exe"
# Exact-window capture targets. uefn / fortnite are the editor and the game; the
# rest are the owner-approved tools around them (MJ26 2026-11-16): OBS, P4V, Lore,
# VS Code, the Epic Games Launcher and File Explorer windows. Capture stays
# window-only: Explorer's desktop and taskbar windows are never targets.
CAPTURE_TARGETS = {
    "uefn": UEFN_EDITOR_EXE,
    "fortnite": FORTNITE_CLIENT_EXE,
    "obs": "obs64.exe",
    "p4v": "p4v.exe",
    "lore": "lore-desktop.exe",
    "vscode": "Code.exe",
    "epic_launcher": "EpicGamesLauncher.exe",
    "explorer": "explorer.exe",
}
# Window classes of the Windows shell (desktop, wallpaper host, taskbars): never captured.
SHELL_WINDOW_CLASSES = frozenset({"Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"})
CONSOLE_CAPTURE_TARGETS = {
    "xbox": ("XboxPcApp.exe", "XboxPcAppCE.exe"),
}
# Reserved route IDs. The unpackaged clients need verified installation identity.
DISABLED_CONSOLE_CAPTURE_TARGETS = frozenset({"ps_remote_play", "chiaki"})
SCREENSHOT_TARGETS = {**{target: (image,) for target, image in CAPTURE_TARGETS.items()}, **CONSOLE_CAPTURE_TARGETS}
CONSOLE_IMAGES = {image.casefold(): image for images in CONSOLE_CAPTURE_TARGETS.values() for image in images}
XBOX_PACKAGE_FAMILY = "microsoft.gamingapp_8wekyb3d8bbwe"
FRAME_HOST_IMAGE = "ApplicationFrameHost.exe"
FRAME_HOST_CLASS = "applicationframewindow"
CONSOLE_EXCLUDED_CLASSES = frozenset(name.casefold() for name in SHELL_WINDOW_CLASSES)
MAIN_WINDOW_TITLE = "Unreal Editor for Fortnite"
PW_RENDERFULLCONTENT = 0x2
PRINT_MODES = ("full_content", "legacy")
MAX_REPORTED_DIALOGS = 16


def _capture_timeout_default():
    try:
        value = float(os.environ.get("UEFN_CU_CAPTURE_TIMEOUT", "8"))
    except ValueError:
        value = 8.0
    return min(30.0, max(1.0, value))


CAPTURE_TIMEOUT_S = _capture_timeout_default()
MAX_CAPTURE_PIXELS = 16777216
MAX_CAPTURE_BYTES = 8 * 1024 * 1024
_SCOPED_SHOTS = {}
_XBOX_LEGACY_SHOTS = {}
_SCOPED_SHOT_INPUT = {}  # Monotonic age and pixel bounds, never caller-supplied.


def _integer(value, low, high):
    return type(value) is int and low <= value <= high


def _selector(value):
    """{hwnd, pid?, process_started?}. hwnd alone is what get_editor_dialogs
    returns; pid / process_started, when given, must match the live window."""
    if not isinstance(value, dict) or "hwnd" not in value or set(value) - {"hwnd", "pid", "process_started"}:
        raise ValueError("invalid_window_selector")
    for key in ("hwnd", "process_started"):
        if key not in value:
            continue
        v = value[key]
        if not isinstance(v, str) or not v.isascii() or not v.isdecimal() or not 1 <= len(v) <= 20 or v.startswith("0"):
            raise ValueError("invalid_window_selector")
    if "pid" in value and not _integer(value["pid"], 1, 0xffffffff):
        raise ValueError("invalid_window_selector")
    return value


def _area(identity):
    return identity["rect"][2] * identity["rect"][3]


def _is_shell_window(hwnd):
    try:
        return _window_class(hwnd) in SHELL_WINDOW_CLASSES
    except (NameError, OSError, ValueError):
        return False


def _capture_executable(identity, target):
    """Return the canonical image name only for a matching capture identity."""
    executable = identity.get("executable")
    if not isinstance(executable, str):
        return None
    window_class = identity.get("window_class")
    if target == "xbox" and isinstance(window_class, str) and window_class.casefold() == FRAME_HOST_CLASS:
        app = identity.get("hosted_app")
        if (executable.casefold() == FRAME_HOST_IMAGE.casefold() and identity.get("cloaked") is False
                and identity.get("owner_chain") == [] and isinstance(app, dict)
                and app.get("hwnd") != identity.get("hwnd") and app.get("pid") != identity.get("pid")
                and app.get("executable") in CONSOLE_CAPTURE_TARGETS["xbox"]
                and str(app.get("package_family", "")).casefold() == XBOX_PACKAGE_FAMILY):
            return FRAME_HOST_IMAGE
        return None
    for image in SCREENSHOT_TARGETS.get(target, ()):
        if image.casefold() == executable.casefold():
            if target in CONSOLE_CAPTURE_TARGETS:
                window_class = identity.get("window_class")
                if (identity.get("owner_chain") != [] or identity.get("cloaked") is not False
                        or not isinstance(window_class, str) or not window_class
                        or window_class.casefold() in CONSOLE_EXCLUDED_CLASSES):
                    return None
                if target == "xbox":
                    family = identity.get("package_family")
                    if not isinstance(family, str) or family.casefold() != XBOX_PACKAGE_FAMILY:
                        return None
            return image
    return None


def _capture_target(identity):
    return next((target for target in SCREENSHOT_TARGETS if _capture_executable(identity, target)), None)


def _same_capture_window(identity, target):
    current = _capture_window_identity(identity["hwnd"])
    current["executable"] = _capture_executable(current, target)
    if current != identity or _is_shell_window(identity["hwnd"]):
        raise ValueError("window_identity_changed")


def _is_main_title(title):
    return title == MAIN_WINDOW_TITLE or title.endswith(" - " + MAIN_WINDOW_TITLE)


def _choose_capture_window(windows, target):
    """windows: [(identity, title)] of the target executable -> main identity.

    Owned windows (dialogs, menus) are never the default. Among unowned windows a
    single one wins; otherwise, for uefn, the one main-titled editor window; else,
    when all candidates belong to one process, a strictly largest window. Two
    editor processes stay ambiguous: pass an explicit window selector."""
    unowned = [w for w in windows if not w[0]["owner_chain"]]
    if not unowned:
        raise ValueError("window_missing")
    if len(unowned) == 1:
        return unowned[0][0]
    if target == "uefn":
        titled = [w for w in unowned if _is_main_title(w[1] or "")]
        if len(titled) == 1:
            return titled[0][0]
        if titled:
            raise ValueError("window_ambiguous")
    if len({w[0]["pid"] for w in unowned}) == 1:
        ranked = sorted(unowned, key=lambda w: _area(w[0]), reverse=True)
        if _area(ranked[0][0]) > _area(ranked[1][0]):
            return ranked[0][0]
    raise ValueError("window_ambiguous")


def _other_windows(windows, main):
    """Other windows of the captured process, so a caller sees open dialogs and
    can capture one with window={hwnd}."""
    out = []
    # Keep the named owned menu discoverable even if the process has many panels.
    ranked = sorted(windows, key=lambda row: not (row[0]["owner_chain"] and (row[1] or "").strip().casefold() == "session options"))
    for identity, title in ranked:
        if (identity["hwnd"] == main["hwnd"] or identity["pid"] != main["pid"]
                or identity["process_started"] != main["process_started"]):
            continue
        out.append({"hwnd": identity["hwnd"], "rect": list(identity["rect"]),
                    "owned": bool(identity["owner_chain"]), "title": (title or "")[:128],
                    "selector": {k: identity[k] for k in ("hwnd", "pid", "process_started")}})
        if len(out) >= MAX_REPORTED_DIALOGS:
            break
    return out


def _capture_worker_call(identity, roi, max_edge, timeout=None):
    # A hung PrintWindow must not retain the bridge lock. subprocess.run kills
    # and waits for this one capture-only child on timeout; it has no listener,
    # input dispatcher or descendants. Do not replace this with an unjoined thread.
    req = {"window": identity, "roi": roi, "max_edge": max_edge}
    try:
        out = subprocess.run([sys.executable, "-I", "-B", os.path.abspath(__file__), "--window-capture-once"],
                             input=json.dumps(req).encode("utf-8"), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             timeout=CAPTURE_TIMEOUT_S if timeout is None else timeout, creationflags=0x08000000 if _WIN else 0)
    except subprocess.TimeoutExpired:
        raise RuntimeError("window_capture_timeout") from None
    except OSError:
        raise RuntimeError("window_capture_unavailable") from None
    if out.returncode != 0 or len(out.stdout) > 12 * 1024 * 1024:
        raise RuntimeError("window_capture_failed")
    try:
        result = json.loads(out.stdout)
        if result.get("ok") is not True:
            reason = result.get("error")
            raise RuntimeError(reason if reason in ("window_capture_blank", "window_identity_changed", "window_capture_failed", "window_unavailable") else "window_capture_failed")
        scale, width, height = window_capture_size(roi[2], roi[3], max_edge)
        if [result["scale"], result["width"], result["height"]] != [scale, width, height]:
            raise ValueError()
        if result.get("print_mode") not in PRINT_MODES:
            raise ValueError()
        pixels = base64.b64decode(result["pixels"], validate=True)
        if len(pixels) != width * height * 4:
            raise ValueError()
        return pixels, width, height, scale, result["print_mode"]
    except (ValueError, KeyError, TypeError):
        raise RuntimeError("window_capture_failed") from None


def _capture_window_pixels(identity, roi, max_edge, timeout=None):
    return _capture_worker_call(identity, roi, max_edge, timeout)


def _capture_child_main():
    # Fixed one-shot mode: never dispatch a caller-selected command.
    try:
        if not _WIN or desktop_problem():
            raise ValueError("window_unavailable")
        line = sys.stdin.buffer.readline(65537)
        if len(line) > 65536:
            raise ValueError("window_capture_failed")
        req = json.loads(line)
        if set(req) != {"window", "roi", "max_edge"}:
            raise ValueError("window_capture_failed")
        identity = req["window"]
        _selector({k: identity[k] for k in ("hwnd", "pid", "process_started")})
        target = _capture_target(identity)
        if not target or identity["executable"] != _capture_executable(identity, target):
            raise ValueError("window_capture_failed")
        _same_capture_window(identity, target)
        rect, roi, edge = identity["rect"], req["roi"], req["max_edge"]
        if not isinstance(rect, list) or len(rect) != 4 or not all(_integer(x, -100000, 100000) for x in rect) or min(rect[2:]) < 1 or rect[2]*rect[3] > MAX_CAPTURE_PIXELS:
            raise ValueError("window_capture_failed")
        if type(edge) is not int or not CAPTURE_MIN_SIDE <= edge <= CAPTURE_MAX_SIDE or not isinstance(roi, list) or len(roi) != 4 or not all(_integer(x, 0, 100000) for x in roi) or min(roi[2:]) < 1 or roi[0]+roi[2] > rect[2] or roi[1]+roi[3] > rect[3]:
            raise ValueError("window_capture_failed")
        pixels, w, h, scale, mode = _capture_window_pixels_native(identity, roi, edge)
        _same_capture_window(identity, target)
        if len(pixels) != w*h*4 or max(w, h) > CAPTURE_MAX_SIDE:
            raise ValueError("window_capture_failed")
        result = {"ok": True, "pixels": base64.b64encode(pixels).decode("ascii"), "width": w, "height": h, "scale": scale,
                  "print_mode": mode}
    except Exception as exc:
        code = str(exc)
        result = {"ok": False, "error": code if code in ("window_capture_blank", "window_identity_changed", "window_unavailable") else "window_capture_failed"}
    sys.stdout.buffer.write((json.dumps(result)+"\n").encode("utf-8"))
    return 0


def _record_window_frames(req, output, clock=time.monotonic, sleep=time.sleep):
    """Write bounded BGRA frames from one pinned Window into the encoder pipe."""
    if not isinstance(req, dict) or set(req) != {"target", "window", "width", "height", "seconds"}:
        raise ValueError("invalid_video_request")
    target, selector = req["target"], req["window"]
    if not isinstance(target, str) or target not in CAPTURE_TARGETS or set(_selector(selector)) != {"hwnd", "pid", "process_started"}:
        raise ValueError("invalid_video_target")
    if not _integer(req["seconds"], 2, 120):
        raise ValueError("invalid_video_duration")
    identity = _capture_window_identity(selector["hwnd"])
    if any(identity.get(key) != value for key, value in selector.items()) or identity["executable"].lower() != CAPTURE_TARGETS[target].lower():
        raise ValueError("window_identity_changed")
    rect = identity["rect"]
    if len(rect) != 4 or not all(_integer(x, -100000, 100000) for x in rect) or min(rect[2:]) < 1 or _area(identity) > MAX_CAPTURE_PIXELS:
        raise ValueError("invalid_window_bounds")
    roi = [0, 0, *rect[2:]]
    _, width, height = window_capture_size(*rect[2:], CAPTURE_DEFAULT_EDGE)
    if req["width"] != width or req["height"] != height:
        raise ValueError("window_geometry_changed")

    fps = 30
    started = clock()
    frame, total = 0, req["seconds"] * fps
    previous = None
    while frame < total:
        due = started + frame / fps
        delay = due - clock()
        if delay > 0:
            sleep(delay)
        if _capture_window_identity(selector["hwnd"]) != identity:
            raise ValueError("window_identity_changed")
        pixels, w, h, _, mode = _capture_window_pixels_native(identity, roi, CAPTURE_DEFAULT_EDGE)
        if _capture_window_identity(selector["hwnd"]) != identity:
            raise ValueError("window_identity_changed")
        if (w, h) != (width, height) or len(pixels) != width * height * 4 or mode not in PRINT_MODES:
            raise ValueError("invalid_capture_pixels")
        observed = clock()
        if observed - due > 0.5:
            raise ValueError("window_video_frame_deadline")
        # Keep wall time and the fixed-rate pipe aligned when a paint takes
        # longer than one slot. The previous frame belongs to the same window.
        slot = min(total - 1, max(frame, int((observed - started) * fps)))
        for _ in range(slot - frame):
            output.write(previous if previous is not None else pixels)
        output.write(pixels)
        previous = pixels
        frame = slot + 1
    output.flush()


def _record_window_child_main():
    try:
        if not _WIN or desktop_problem():
            raise ValueError("window_unavailable")
        data = sys.stdin.buffer.readline(4097)
        if len(data) > 4096:
            raise ValueError("invalid_video_request")
        _record_window_frames(json.loads(data), sys.stdout.buffer)
        return 0
    except (ValueError, OSError, RuntimeError) as exc:
        code = str(exc)
        sys.stderr.write(code + "\n" if code.isascii() and code.isidentifier() else "window_video_capture_failed\n")
        return 1


def _do_screenshot(req):
    # Old clients use desktop coordinates: do not silently reinterpret those as ROI.
    raise ValueError("scoped_capture_required")


def _gameplay_guard_hash(pixels, width, box):
    x, y, w, h = box
    rows = (pixels[(row * width + x) * 4:(row * width + x + w) * 4] for row in range(y, y + h))
    patch = b"".join(rows)
    if capture_blank_reason(patch, w, h):
        raise ValueError("fortnite_gameplay_guard_blank")
    # Compare the visible RGB values; PrintWindow's alpha can be irrelevant.
    return hashlib.sha256(patch[0::4] + patch[1::4] + patch[2::4]).hexdigest()


def _gameplay_guards(raw, pixels, width, height):
    if not isinstance(raw, dict) or set(raw) != {"state", "targets"}:
        raise ValueError("invalid_fortnite_gameplay_guards")
    targets = raw["targets"]
    if not isinstance(targets, list) or len(targets) not in (1, 3):
        raise ValueError("invalid_fortnite_gameplay_guards")
    boxes = [raw["state"], *targets]
    for box in boxes:
        if (not isinstance(box, list) or len(box) != 4 or
                not all(_integer(value, 0, max(width, height)) for value in box)):
            raise ValueError("invalid_fortnite_gameplay_guards")
        x, y, w, h = box
        if w < 4 or h < 4 or x + w > width or y + h > height:
            raise ValueError("invalid_fortnite_gameplay_guards")
    sx, sy, sw, sh = boxes[0]
    if any(x < sx + sw and sx < x + w and y < sy + sh and sy < y + h for x, y, w, h in targets):
        raise ValueError("invalid_fortnite_gameplay_guards")
    return [(box, _gameplay_guard_hash(pixels, width, box)) for box in boxes]


def _do_window_screenshot(req):
    if set(req) - {"cmd", "target", "window", "roi", "shot", "max_edge", "capture_timeout", "gameplay_guards", "timed_editor"}:
        raise ValueError("scoped_capture_required")
    target = req.get("target", "uefn")
    if isinstance(target, str) and target in DISABLED_CONSOLE_CAPTURE_TARGETS:
        raise ValueError("console_capture_target_unverified")
    if not isinstance(target, str) or target not in SCREENSHOT_TARGETS:
        raise ValueError("invalid_capture_bounds")
    edge = clamp_capture_edge(req.get("max_edge", CAPTURE_DEFAULT_EDGE))
    timeout = req.get("capture_timeout", CAPTURE_TIMEOUT_S)
    if type(timeout) not in (int, float) or not 1 <= timeout <= 30:
        raise ValueError("invalid_capture_bounds")
    timed = req.get("timed_editor")
    if "timed_editor" in req:
        if (target != "uefn" or set(req) & {"window", "roi", "shot", "gameplay_guards"}
                or not isinstance(timed, dict) or set(timed) != {"pid", "process_started"}
                or not _integer(timed["pid"], 1, 0xffffffff)
                or not isinstance(timed["process_started"], str)
                or not re.fullmatch(r"[1-9][0-9]{0,19}", timed["process_started"])):
            raise ValueError("invalid_timed_editor")
        if not _WIN or desktop_problem():
            raise ValueError("timed_editor_desktop_unavailable")
    expected = req.get("window")
    if expected is not None:
        _selector(expected)
        if target in CONSOLE_CAPTURE_TARGETS and set(expected) != {"hwnd", "pid", "process_started"}:
            raise ValueError("window_capture_requires_full_identity")
        try:
            windows = _list_capture_windows(target)
        except ValueError:
            windows = []  # dialog report only; the explicit window is still exact
        # Explicit selection may name an owned dialog (get_editor_dialogs hwnd).
        identity = _capture_window_identity(expected["hwnd"])
        if any(identity.get(k) != expected[k] for k in expected):
            raise ValueError("window_identity_changed")
        if _is_shell_window(expected["hwnd"]):
            raise ValueError("window_target_mismatch")
    else:
        windows = _list_capture_windows(target)
        if timed is not None:
            windows = [(window, title) for window, title in windows
                       if _is_main_title(title or "")
                       and all(window.get(key) == value for key, value in timed.items())]
        identity = _choose_capture_window(windows, target)
    executable = _capture_executable(identity, target)
    if executable is None:
        raise ValueError("window_target_mismatch")
    # Canonical executable spelling in the public finite contract.
    identity["executable"] = executable
    rect = identity["rect"]
    if len(rect) != 4 or not all(_integer(x, -100000, 100000) for x in rect) or min(rect[2:]) < 1 or rect[2] * rect[3] > MAX_CAPTURE_PIXELS:
        raise ValueError("invalid_window_bounds")
    roi = req.get("roi", [0, 0, rect[2], rect[3]])
    if not isinstance(roi, list) or len(roi) != 4 or not all(_integer(x, 0, 100000) for x in roi) or min(roi[2:]) < 1 or roi[0]+roi[2] > rect[2] or roi[1]+roi[3] > rect[3]:
        raise ValueError("invalid_scoped_roi")
    prior = req.get("shot")
    if "gameplay_guards" in req and (target != "fortnite" or "roi" not in req or roi == [0, 0, *rect[2:]]):
        raise ValueError("fortnite_gameplay_requires_selected_crop")
    if "roi" in req and not prior:
        raise ValueError("scoped_roi_requires_shot")
    if prior is not None:
        if not isinstance(prior, str) or _SCOPED_SHOTS.get(prior) != identity:
            raise ValueError("shot_stale")
    _same_capture_window(identity, target)
    captured_monotonic = time.monotonic()
    if timed is not None and desktop_problem():
        raise ValueError("timed_editor_desktop_unavailable")
    bgra, ow, oh, scale, print_mode = _capture_window_pixels(identity, roi, edge, timeout)
    _same_capture_window(identity, target)
    if timed is not None and desktop_problem():
        raise ValueError("timed_editor_desktop_unavailable")
    if (scale, ow, oh) != window_capture_size(roi[2], roi[3], edge) or len(bgra) != ow * oh * 4 or print_mode not in PRINT_MODES:
        raise ValueError("invalid_capture_pixels")
    if capture_blank_reason(bgra, ow, oh):
        raise ValueError("window_capture_blank")
    gameplay_guards = _gameplay_guards(req["gameplay_guards"], bgra, ow, oh) if "gameplay_guards" in req else None
    data = encode_png(bgra, ow, oh)
    if len(data) > MAX_CAPTURE_BYTES:
        raise ValueError("capture_output_too_large")
    x, y = rect[0] + roi[0], rect[1] + roi[1]
    sid = "w" + uuid.uuid4().hex
    console_capture = target in CONSOLE_CAPTURE_TARGETS
    _SHOTS.add(x, y, scale, sid=sid)
    digest = hashlib.sha256(data).hexdigest()
    _SCOPED_SHOTS[sid] = identity
    _SCOPED_SHOT_INPUT[sid] = {"captured_monotonic": captured_monotonic,
                              "width": ow, "height": oh, "target": target, "roi": roi, "edge": edge, "sha256": digest,
                              "scale": scale, "gameplay_guards": gameplay_guards}
    if target == "xbox":
        # Legacy callers can reuse the shot without reusing a scoped input nonce.
        _XBOX_LEGACY_SHOTS[sid] = _SCOPED_SHOT_INPUT[sid]
    while len(_SCOPED_SHOTS) > 64:
        expired = next(iter(_SCOPED_SHOTS))
        del _SCOPED_SHOTS[expired]
        _SCOPED_SHOT_INPUT.pop(expired, None)
        _XBOX_LEGACY_SHOTS.pop(expired, None)
    # The window's title, and whether no other window of this executable has the same one, so a recorder
    # that finds windows by title (OBS) can be bound to this exact window. None when it was not listed.
    titles = [t for w, t in windows if w["hwnd"] == identity["hwnd"]]
    title = titles[0] if titles else None
    title_unique = bool(title) and sum(1 for _, t in windows if t == title) == 1
    result = {"ok": True, "capture_version": 1, "target": target, "window": identity, "roi": roi,
            "title": title[:256] if title else None, "title_unique": title_unique,
            "backend": "printwindow", "captured_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "sha256": digest, "format": "png", "width": ow, "height": oh, "bytes": len(data),
            "scale": round(scale, 6), "origin": [x, y], "shot": sid, "print_mode": print_mode,
            "dialogs": [] if console_capture else _other_windows(windows, identity),
            "base64": base64.b64encode(data).decode("ascii")}
    if timed is not None:
        result["timed_editor"] = True
    if gameplay_guards is not None:
        result["gameplay_guards"] = True
    if console_capture:
        result["xbox_input_scoped"] = True
        result["xbox_pointer_scoped"] = True
    return result


HOLD_MS_TYPE_BOUND = 1800000
# input_cancel {input_id} is lock-free and marks that id cancelled; a window_input carrying the
# same input_id checks it before dispatch and on every hold tick. Ids are caller-chosen per action,
# so a late cancel can never reach a different action. Bounded FIFO.
_INPUT_CANCELLED = []
_INPUT_CANCEL_LOCK = threading.Lock()
_CURRENT_INPUT_ID = [None]
# input_status {input_id} (lock-free): "held" only after the guarded press of that input succeeded
# on the verified window, until its release. A voice line starts playback only on held.
_INPUT_HELD = {}


# Type bound only (signed 32-bit ms); the age check itself is opt-in per request.
INPUT_MAX_AGE_LIMIT_MS = 2**31 - 1

_PLAYTEST_KEYS = {name: ord(name.upper()) for name in "abcdefghijklmnopqrstuvwxyz0123456789"}
_PLAYTEST_KEYS.update({"space": 0x20, "enter": 0x0D, "escape": 0x1B, "esc": 0x1B,
                       "tab": 0x09, "backspace": 0x08, "up": 0x26, "down": 0x28,
                       "left": 0x25, "right": 0x27, "shift": 0x10})


def _input_max_age(value):
    """Optional input frame-age limit in ms. None (absent) disables the age check;
    shot, identity, foreground and hit-test guards are unaffected."""
    if value is None:
        return None
    if not _integer(value, 1, INPUT_MAX_AGE_LIMIT_MS):
        raise ValueError("invalid_capture_age")
    return value


def _require_input_fresh(captured, max_age):
    if max_age is None:
        return
    age = (time.monotonic() - captured) * 1000
    if not 0 <= age <= max_age:
        raise ValueError("shot_stale")


def _guard_input_window(identity, target, allow_owner_foreground=False):
    _same_capture_window(identity, target)
    foreground = _input_foreground_root()
    if foreground != identity["hwnd"] and not (allow_owner_foreground and foreground in identity["owner_chain"]):
        raise ValueError("window_focus_changed")


    if target == "xbox":
        _guard_xbox_focus(identity)


def _scoped_input_point(sid, identity, shot, x, y):
    if shot["target"] != "xbox":
        return _SHOTS.to_screen(sid, x, y)
    ox, oy = identity["rect"][:2]
    rx, ry, rw, rh = shot["roi"]
    # Use only the bridge's verified screenshot crop and scale.
    return (ox + rx + min(rw - 1, round(x / shot["scale"])),
            oy + ry + min(rh - 1, round(y / shot["scale"])))


def _guard_scoped_point(identity, target, pos):
    if target == "xbox":
        _guard_xbox_point(identity, pos)
    elif _input_window_at_point_root(*pos) != identity["hwnd"]:
        raise ValueError("input_point_occluded")


def _input_id(value):
    if value is None:
        return None
    if not isinstance(value, str) or not 1 <= len(value) <= 64 or not all(ch.isalnum() or ch in "-_" for ch in value):
        raise ValueError("invalid_input_id")
    return value


def _cancel_input(input_id):
    with _INPUT_CANCEL_LOCK:
        if input_id not in _INPUT_CANCELLED:
            _INPUT_CANCELLED.append(input_id)
            del _INPUT_CANCELLED[:-32]


def _require_not_cancelled():
    current = _CURRENT_INPUT_ID[0]
    if current is not None:
        with _INPUT_CANCEL_LOCK:
            if current in _INPUT_CANCELLED:
                raise ValueError("input_cancelled")


def _hold_input(press, release, duration, guard, require_fresh):
    guard()
    if _input_modifiers_down():
        raise ValueError("external_modifier_held")
    require_fresh()
    _require_not_cancelled()
    current = _CURRENT_INPUT_ID[0]
    try:
        press()
        if current is not None:
            # Positive confirmation: the press happened and the verified window still holds
            # identity and foreground right after it.
            guard()
            with _INPUT_CANCEL_LOCK:
                _INPUT_HELD.clear()
                _INPUT_HELD[current] = "held"
        deadline = time.monotonic() + duration
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            time.sleep(min(0.05, remaining))
            _require_not_cancelled()
            guard()
    finally:
        try:
            release()
        finally:
            if current is not None:
                with _INPUT_CANCEL_LOCK:
                    _INPUT_HELD[current] = "released"


def _gamepad_adapter():
    try:
        import uefn_virtual_gamepad
    except ModuleNotFoundError as exc:
        if exc.name != "uefn_virtual_gamepad":
            raise
        raise RuntimeError("gamepad_adapter_missing") from None
    return uefn_virtual_gamepad


_GAMEPAD_PENDING = None


def _gamepad_worker(req):
    # The bridge lock serializes these calls. Keep an unreaped worker until its
    # exit is observable so another request cannot open a second bus handle.
    global _GAMEPAD_PENDING
    if _GAMEPAD_PENDING is not None:
        if _GAMEPAD_PENDING.poll() is None:
            raise RuntimeError("gamepad_worker_termination_pending")
        _GAMEPAD_PENDING = None
    try:
        # File handles avoid an unbounded pipe drain if Windows is still
        # terminating the worker while the driver cancels pending I/O.
        with tempfile.TemporaryFile() as payload, tempfile.TemporaryFile() as output:
            payload.write(json.dumps(req).encode("utf-8"))
            payload.seek(0)
            child = subprocess.Popen([sys.executable, "-E", "-B", os.path.abspath(__file__), "--gamepad-once"],
                                     stdin=payload, stdout=output, stderr=subprocess.DEVNULL,
                                     creationflags=0x08000000 if _WIN else 0)
            try:
                status = child.wait(timeout=6)
            except subprocess.TimeoutExpired:
                _GAMEPAD_PENDING = child
                try:
                    child.kill()
                except OSError:
                    pass
                raise RuntimeError("gamepad_worker_timeout") from None
            output.seek(0)
            raw = output.read(4097)
    except OSError:
        raise RuntimeError("gamepad_worker_unavailable") from None
    if status != 0 or len(raw) > 4096:
        raise RuntimeError("gamepad_worker_failed")
    try:
        result = json.loads(raw)
    except ValueError:
        raise RuntimeError("gamepad_worker_failed") from None
    if not isinstance(result, dict) or type(result.get("ok")) is not bool:
        raise RuntimeError("gamepad_worker_failed")
    if result["ok"] and (req or isinstance(result.get("gamepad"), dict)):
        return result
    if not result["ok"] and isinstance(result.get("error"), str):
        return result
    raise RuntimeError("gamepad_worker_failed")


def _dispatch_gamepad(req):
    if req == {}:
        return {"ok": True, "gamepad": _gamepad_adapter().probe()}
    required = {"window", "captured", "state", "ms"}
    if not isinstance(req, dict) or not required <= set(req) <= required | {"max_age_ms"}:
        raise ValueError("invalid_gamepad_request")
    identity, captured = req["window"], req["captured"]
    try:
        max_age = _input_max_age(req.get("max_age_ms"))
    except ValueError:
        raise ValueError("invalid_gamepad_request")
    target = _capture_target(identity) if isinstance(identity, dict) else None
    if (target not in SCREENSHOT_TARGETS or identity.get("executable") != _capture_executable(identity, target)
            or type(captured) not in (float, int)
            or not _integer(req["ms"], 1, 2000)):
        raise ValueError("invalid_gamepad_request")
    _selector({key: identity.get(key) for key in ("hwnd", "pid", "process_started")})
    adapter = _gamepad_adapter()
    report = adapter.build_report(req["state"])

    def require_fresh():
        _require_input_fresh(captured, max_age)

    require_fresh()
    _guard_input_window(identity, target)
    with adapter.x360_target() as send:
        # Attachment can outlast the capture or change foreground.
        _hold_input(lambda: send(report), lambda: send(adapter.XusbReport()), req["ms"] / 1000,
                    lambda: _guard_input_window(identity, target), require_fresh)
    return {"ok": True}


def _gamepad_child_main():
    try:
        if not _WIN or desktop_problem():
            raise ValueError("desktop_unusable")
        raw = sys.stdin.buffer.read(65537)
        if len(raw) > 65536:
            raise ValueError("invalid_gamepad_request")
        result = _dispatch_gamepad(json.loads(raw))
    except (ValueError, RuntimeError) as exc:
        result = {"ok": False, "error": str(exc)}
    print(json.dumps(result))
    return 0


def _do_window_input(req):
    """One bounded action under _run_one's lock; never changes focus.

    Input uses a single scoped capture once; its age is checked only when the
    request carries max_age_ms (optional, off when absent). Identity, geometry, focus and click
    hit-testing are checked immediately before dispatch. Windows does not offer
    an atomic foreground+SendInput primitive; guards are repeated between events.
    """
    if set(req) - {"cmd", "shot", "window", "action", "max_age_ms", "input_id"}:
        raise ValueError("invalid_window_input")
    _CURRENT_INPUT_ID[0] = _input_id(req.get("input_id"))
    try:
        return _do_window_input_inner(req)
    finally:
        _CURRENT_INPUT_ID[0] = None


def _do_window_input_inner(req):
    selector = _selector(req.get("window"))
    if set(selector) != {"hwnd", "pid", "process_started"}:
        raise ValueError("window_input_requires_full_identity")
    sid = req.get("shot")
    if not isinstance(sid, str) or sid not in _SCOPED_SHOTS or sid not in _SCOPED_SHOT_INPUT:
        raise ValueError("shot_stale")
    identity, shot = _SCOPED_SHOTS[sid], _SCOPED_SHOT_INPUT[sid]
    target = shot.get("target")
    max_age = _input_max_age(req.get("max_age_ms"))

    def require_fresh():
        _require_input_fresh(shot["captured_monotonic"], max_age)

    require_fresh()
    if target not in SCREENSHOT_TARGETS or identity.get("executable") != _capture_executable(identity, target):
        raise ValueError("window_target_mismatch")
    if any(identity.get(key) != value for key, value in selector.items()):
        raise ValueError("window_identity_changed")

    def guard():
        _guard_input_window(identity, target)

    action = req.get("action")
    if not isinstance(action, dict):
        raise ValueError("invalid_window_input_action")
    kind = action.get("type")
    allowed = {"click": {"type", "x", "y"}, "mouse_hold": {"type", "x", "y", "button", "ms"},
               "key": {"type", "key"}, "hold": {"type", "key", "ms"}, "ptt": {"type", "key", "ms"},
               "gamepad": {"type", "state", "ms"}, "text": {"type", "text"}, "close_client": {"type"}}
    if not isinstance(kind, str) or kind not in allowed or set(action) != allowed[kind]:
        raise ValueError("invalid_window_input_action")
    pos = None
    if kind in ("click", "mouse_hold"):
        if not _integer(action["x"], 0, shot["width"] - 1) or not _integer(action["y"], 0, shot["height"] - 1):
            raise ValueError("input_outside_capture")
        pos = _scoped_input_point(sid, identity, shot, action["x"], action["y"])
        x, y, width, height = identity["rect"]
        if not x <= pos[0] < x + width or not y <= pos[1] < y + height:
            raise ValueError("input_outside_window")
    if kind in ("hold", "ptt") and not _integer(action["ms"], 1, HOLD_MS_TYPE_BOUND):
        raise ValueError("invalid_hold_duration")
    if kind in ("mouse_hold", "gamepad") and not _integer(action["ms"], 1, 2000):
        raise ValueError("invalid_hold_duration")
    if kind == "mouse_hold":
        if not isinstance(action["button"], str) or action["button"] not in BUTTONS:
            raise ValueError("invalid_mouse_hold_button")
    if kind in ("key", "hold", "ptt"):
        if not isinstance(action["key"], str) or action["key"] not in _PLAYTEST_KEYS:
            raise ValueError("input_key_not_allowed")
    if kind == "gamepad":
        _gamepad_adapter().build_report(action["state"])
    if kind == "text":
        value = action["text"]
        if not isinstance(value, str) or not 1 <= len(value) <= 128 or not all(ch.isprintable() for ch in value):
            raise ValueError("invalid_input_text")
    if kind == "close_client" and target != "fortnite":
        raise ValueError("only_fortnite_client_may_close")
    guard()
    if _input_modifiers_down():
        raise ValueError("external_modifier_held")
    if pos is not None:
        _guard_scoped_point(identity, target, pos)

    def guard_point():
        guard()
        if cursor_pos() != pos:
            raise ValueError("input_cursor_moved")
        _guard_scoped_point(identity, target, pos)

    # A timeout/error can have a partial effect. Consume before dispatch so the
    # caller must observe again; ROI capture reuse remains unchanged.
    del _SCOPED_SHOT_INPUT[sid]
    try:
        require_fresh()
        if kind in ("click", "mouse_hold"):
            move_abs(*pos)
            down, up = BUTTONS[action.get("button", "left")]
            _hold_input(lambda: _mouse(down), lambda: _mouse(up), action.get("ms", 0) / 1000, guard_point, require_fresh)
        elif kind in ("key", "hold", "ptt"):
            vk = _PLAYTEST_KEYS[action["key"]]
            _hold_input(lambda: key_event(vk), lambda: key_event(vk, up=True), action.get("ms", 20) / 1000, guard, require_fresh)
        elif kind == "gamepad":
            worker_req = {"window": identity, "captured": shot["captured_monotonic"],
                          "state": action["state"], "ms": action["ms"]}
            if max_age is not None:
                worker_req["max_age_ms"] = max_age
            result = _gamepad_worker(worker_req)
            if not result["ok"]:
                raise RuntimeError(result["error"])
        elif kind == "text":
            for ch in action["text"]:
                guard()
                require_fresh()
                data = ch.encode("utf-16-le")
                for i in range(0, len(data), 2):
                    unit = data[i] | (data[i + 1] << 8)
                    guard()
                    try:
                        unicode_event(unit)
                    finally:
                        unicode_event(unit, up=True)
        else:
            guard()
            _input_post_close(selector["hwnd"])
    except (ValueError, RuntimeError) as exc:
        return {"ok": False, "error": str(exc), "outcome": "partial_or_unknown", "action": kind, "shot": sid}
    return {"ok": True, "outcome": "close_requested" if kind == "close_client" else "input_sent",
            "action": kind, "shot": sid, "window": selector}


def _verify_shot_crop(identity, shot, timeout):
    if timeout <= 0:
        raise ValueError("shot_stale")
    pixels, width, height, _, _ = _capture_window_pixels(identity, shot["roi"], shot["edge"], timeout)
    if ((width, height) != (shot["width"], shot["height"])
            or hashlib.sha256(encode_png(pixels, width, height)).hexdigest() != shot["sha256"]):
        raise ValueError("window_pixels_changed")


# The live crop is sampled under the seat's dispatch lock. The original selected
# point also remains time-bounded, so a fresh bitmap cannot authorize an old plan.
FORTNITE_GAMEPLAY_OBSERVATION_MS = 10000


def _refresh_gameplay_crop(identity, shot):
    captured = shot["captured_monotonic"]
    _require_input_fresh(captured, FORTNITE_GAMEPLAY_OBSERVATION_MS)
    remaining = captured + FORTNITE_GAMEPLAY_OBSERVATION_MS / 1000 - time.monotonic()
    if remaining <= 0:
        raise ValueError("shot_stale")
    pixels, width, height, scale, mode = _capture_window_pixels(identity, shot["roi"], shot["edge"], min(3, remaining))
    if ((scale, width, height) != (shot["scale"], shot["width"], shot["height"])
            or len(pixels) != width * height * 4 or mode not in PRINT_MODES):
        raise ValueError("window_capture_geometry_changed")
    if capture_blank_reason(pixels, width, height):
        raise ValueError("window_capture_blank")
    for index, (box, original_hash) in enumerate(shot["gameplay_guards"]):
        if _gameplay_guard_hash(pixels, width, box) != original_hash:
            raise ValueError("fortnite_gameplay_state_changed" if index == 0 else "fortnite_gameplay_target_changed")
    _require_input_fresh(captured, FORTNITE_GAMEPLAY_OBSERVATION_MS)


def _do_fortnite_gameplay(req):
    intent = req.get("intent")
    common = {"cmd", "intent", "shot", "window"}
    fields = {"preview_cell": {"x", "y"}, "pan_camera": {"x1", "y1", "x2", "y2", "duration", "input_id"}}
    if not isinstance(intent, str) or intent not in fields or set(req) != common | fields[intent]:
        raise ValueError("invalid_fortnite_gameplay_intent")
    sid = req.get("shot")
    identity = _SCOPED_SHOTS.get(sid) if isinstance(sid, str) else None
    shot = _SCOPED_SHOT_INPUT.get(sid) if identity else None
    if not shot:
        raise ValueError("shot_stale")
    if shot["target"] != "fortnite" or not _capture_executable(identity, "fortnite"):
        raise ValueError("window_target_mismatch")
    guards = shot.get("gameplay_guards")
    if not guards:
        raise ValueError("fortnite_gameplay_requires_guarded_crop")
    selector = _selector(req.get("window"))
    if set(selector) != {"hwnd", "pid", "process_started"} or any(identity[key] != value for key, value in selector.items()):
        raise ValueError("window_identity_changed")
    for newer_sid in reversed(_SCOPED_SHOTS):
        if newer_sid == sid:
            break
        if _SCOPED_SHOTS[newer_sid] == identity:
            raise ValueError("shot_stale")
    _require_input_fresh(shot["captured_monotonic"], FORTNITE_GAMEPLAY_OBSERVATION_MS)

    if intent == "preview_cell":
        points = [(req["x"], req["y"])]
    else:
        start, end = (req["x1"], req["y1"]), (req["x2"], req["y2"])
        for x, y in (start, end):
            _check_shot_coordinates(shot, x, y, True)
        points = [start, tuple((a + b) / 2 for a, b in zip(start, end)), end]
    if len(guards) != len(points) + 1:
        raise ValueError("fortnite_gameplay_requires_target_guards")
    for (x, y), ((gx, gy, gw, gh), _) in zip(points, guards[1:]):
        _check_shot_coordinates(shot, x, y, True)
        if not gx <= x < gx + gw or not gy <= y < gy + gh:
            raise ValueError("fortnite_gameplay_point_outside_guard")

    if intent == "preview_cell":
        return _do_window_click({"cmd": "window_click", "shot": sid, "window": selector,
                                 "x": req["x"], "y": req["y"]}, gameplay=True)
    duration = req["duration"]
    if type(duration) not in (int, float) or not 0 < duration <= 1 or not _input_id(req["input_id"]):
        raise ValueError("invalid_camera_drag")
    drag = {key: req[key] for key in fields["pan_camera"]}
    return _do_scoped_pointer({**drag, "shot": sid, "button": "right"}, "fortnite", gameplay=True)


def _do_window_click(req, *, legacy_xbox=False, managed=False, gameplay=False):
    """Bind cu_click to one recent scoped screenshot. No activation or retry."""
    if not legacy_xbox and set(req) - {"cmd", "shot", "window", "x", "y", "button", "clicks"}:
        raise ValueError("invalid_window_click")
    sid = req.get("shot")
    shots = _XBOX_LEGACY_SHOTS if legacy_xbox else _SCOPED_SHOT_INPUT
    if not isinstance(sid, str) or sid not in _SCOPED_SHOTS or sid not in shots:
        raise ValueError("shot_stale")
    identity, shot = _SCOPED_SHOTS[sid], shots[sid]
    selector = {k: identity[k] for k in ("hwnd", "pid", "process_started")}
    if "window" in req and _selector(req["window"]) != selector:
        raise ValueError("window_identity_changed")
    target = shot["target"]
    if target not in SCREENSHOT_TARGETS or identity.get("executable") != _capture_executable(identity, target):
        raise ValueError("window_target_mismatch")
    owned_popup = target == "uefn" and bool(identity["owner_chain"])
    if target == "uefn":
        # An observation of another window in this process supersedes an older
        # click shot. Returning from a popup needs a freshly captured editor.
        for newer_sid in reversed(_SCOPED_SHOTS):
            if newer_sid == sid:
                break
            newer = _SCOPED_SHOTS[newer_sid]
            if (newer["pid"], newer["process_started"]) == (identity["pid"], identity["process_started"]) and newer["hwnd"] != identity["hwnd"]:
                raise ValueError("shot_stale")
    use_cursor = legacy_xbox and req.get("x") is None and req.get("y") is None
    if not use_cursor:
        _check_shot_coordinates(shot, req.get("x"), req.get("y"), legacy_xbox)
    clicks = req.get("clicks", 1)
    interval = max(.05, float(req.get("interval", 0))) if legacy_xbox else .05
    if legacy_xbox:
        clicks = max(1, int(clicks))
    elif not _integer(clicks, 1, 1 if owned_popup else 10):
        raise ValueError("invalid_click_count")
    name, (down, up) = _button(req)
    x, y, width, height = identity["rect"]
    rx, ry, rw, rh = shot["roi"]
    if use_cursor:
        px, py = cursor_pos()
        if not x + rx <= px < x + rx + rw or not y + ry <= py < y + ry + rh:
            raise ValueError("input_outside_capture")
    else:
        px, py = _scoped_input_point(sid, identity, shot, req["x"], req["y"])
    # Rounding a downscaled or enlarged edge can otherwise land one pixel
    # past the observed crop, even though it is still inside the window.
    pos = (min(x + rx + rw - 1, max(x + rx, px)), min(y + ry + rh - 1, max(y + ry, py)))
    if not x <= pos[0] < x + width or not y <= pos[1] < y + height:
        raise ValueError("input_outside_window")
    captured = shot["captured_monotonic"]
    refresh_allowed = managed and target in ("uefn", "fortnite")

    def require_fresh():
        if target != "xbox":
            _require_input_fresh(captured, FORTNITE_GAMEPLAY_OBSERVATION_MS if gameplay else 3000)

    def guard():
        _guard_input_window(identity, target, allow_owner_foreground=owned_popup)
        capture_root = _input_mouse_capture_root()
        if capture_root is not None and capture_root != selector["hwnd"]:
            raise ValueError("input_mouse_captured_elsewhere")
        if _input_mouse_buttons_down():
            raise ValueError("external_mouse_button_held")
        if _input_modifiers_down():
            raise ValueError("external_modifier_held")
        _guard_scoped_point(identity, target, pos)

    if not refresh_allowed:
        require_fresh()
    guard()
    if not legacy_xbox:
        del _SCOPED_SHOT_INPUT[sid]
    attempted = False

    def guard_cursor():
        guard()
        if cursor_pos() != pos:
            raise ValueError("input_cursor_moved")

    try:
        settle = 0.03
        if gameplay:
            _refresh_gameplay_crop(identity, shot)
            guard()
        elif refresh_allowed and not owned_popup and time.monotonic() - captured + settle > 3:
            # Refresh before moving so ordinary hover feedback cannot make a
            # stable main-window control appear to have changed.
            captured = time.monotonic()
            _verify_shot_crop(identity, shot, 3)
            guard()
        move_abs(*pos)
        time.sleep(settle)
        if refresh_allowed and owned_popup and time.monotonic() - captured > 3:
            guard_cursor()
            captured = time.monotonic()
            _verify_shot_crop(identity, shot, 3)
        elif owned_popup:
            # Entering a popup may repaint its controls without changing HWND.
            guard_cursor()
            _verify_shot_crop(identity, shot, captured + 3 - time.monotonic())
        for index in range(clicks):
            if index:
                time.sleep(interval)
            guard_cursor()
            require_fresh()
            attempted = True
            try:
                _mouse(down)
                time.sleep(0.03)
            finally:
                _mouse(up)
    except (ValueError, RuntimeError) as exc:
        outcome = "partial_or_unknown" if attempted else "input_refused"
        return {"ok": False, "error": str(exc), "outcome": outcome, "shot": sid, "window": selector}
    return {"ok": True, "outcome": "input_sent", "shot": sid, "window": selector,
            "clicked": None if use_cursor else list(pos), "button": name, "clicks": clicks}


def _check_shot_coordinates(shot, x, y, legacy):
    for coordinate, length in ((x, shot["width"]), (y, shot["height"])):
        if legacy:
            if type(coordinate) not in (int, float) or not 0 <= coordinate < length:
                raise ValueError("input_outside_capture")
        elif not _integer(coordinate, 0, length - 1):
            raise ValueError("input_outside_capture")


def _do_xbox_pointer(req, *, legacy_xbox=False):
    return _do_scoped_pointer(req, "xbox", legacy_xbox=legacy_xbox)


def _do_scoped_pointer(req, target, *, legacy_xbox=False, gameplay=False):
    """Dispatch a pointer gesture only inside the window and observed crop."""
    if target == "xbox" and not legacy_xbox and set(req) - {
        "cmd", "shot", "input_id", "gesture", "x", "y", "x1", "y1", "x2", "y2", "duration", "amount", "button",
    }:
        raise ValueError("invalid_xbox_pointer")
    sid = req.get("shot")
    identity = _SCOPED_SHOTS.get(sid) if isinstance(sid, str) else None
    shots = _XBOX_LEGACY_SHOTS if legacy_xbox else _SCOPED_SHOT_INPUT
    shot = shots.get(sid) if identity else None
    if not shot:
        raise ValueError("shot_stale")
    if shot["target"] != target or not _capture_executable(identity, target):
        raise ValueError("window_target_mismatch")
    gesture = "drag" if target == "fortnite" else req.get("gesture")
    if legacy_xbox:
        gesture = req.get("cmd") or req.get("command")
    if gesture not in ("move", "scroll", "drag"):
        raise ValueError("invalid_xbox_pointer")
    input_id = _input_id(req.get("input_id"))
    default_duration = .25 if gesture == "drag" and (legacy_xbox or target == "fortnite") else 0
    duration = req.get("duration", default_duration)
    max_duration = 20 if target == "fortnite" else 2
    if (type(duration) not in (float, int) or duration < 0
            or (not legacy_xbox and duration > max_duration) or not math.isfinite(duration)):
        raise ValueError("invalid_xbox_pointer_duration" if target == "xbox" else "invalid_drag_duration")

    def check(pos):
        with _INPUT_CANCEL_LOCK:
            if input_id is not None and input_id in _INPUT_CANCELLED:
                raise ValueError("input_cancelled")
        _guard_input_window(identity, target)
        capture_root = _input_mouse_capture_root()
        if capture_root is not None and capture_root != identity["hwnd"]:
            raise ValueError("input_mouse_captured_elsewhere")
        if _input_modifiers_down():
            raise ValueError("external_modifier_held")
        x, y = identity["rect"][:2]
        rx, ry, width, height = shot["roi"]
        if not x + rx <= pos[0] < x + rx + width or not y + ry <= pos[1] < y + ry + height:
            raise ValueError("input_outside_capture")
        _guard_scoped_point(identity, target, pos)

    def point(xkey="x", ykey="y"):
        x, y = req.get(xkey), req.get(ykey)
        _check_shot_coordinates(shot, x, y, legacy_xbox or target == "fortnite")
        px, py = _scoped_input_point(sid, identity, shot, x, y)
        if target == "fortnite":
            ox, oy = identity["rect"][:2]
            rx, ry, width, height = shot["roi"]
            return (min(ox + rx + width - 1, px), min(oy + ry + height - 1, py))
        return px, py

    def move(pos):
        check(pos)
        move_abs(*pos)
        check(pos)
        if cursor_pos() != pos:
            raise ValueError("input_cursor_moved")

    def travel(start, end):
        steps = max(1, round(duration / 0.02))
        previous = start
        for step in range(1, steps + 1):
            if duration:
                time.sleep(duration / steps)
            check(previous)
            if cursor_pos() != previous:
                raise ValueError("input_cursor_moved")
            next_pos = tuple(round(a + (b - a) * step / steps) for a, b in zip(start, end))
            move(next_pos)
            previous = next_pos

    if gesture == "drag":
        start, end = point("x1", "y1"), point("x2", "y2")
        name, (down, up) = _button(req)
    elif gesture == "scroll":
        use_cursor = req.get("x") is None and req.get("y") is None
        end = cursor_pos() if use_cursor else point()
        delta = wheel_delta(req) if legacy_xbox else req.get("amount")
        if not legacy_xbox and not _integer(delta, -10 * WHEEL_DELTA, 10 * WHEEL_DELTA):
            raise ValueError("invalid_xbox_wheel_delta")
    else:
        end = point()

    check(end)
    if gesture == "drag":
        check(start)
    elif gesture == "move" and duration:
        start = cursor_pos()
        check(start)  # Do not glide through another app to enter Xbox.
    if _input_mouse_buttons_down():
        raise ValueError("external_mouse_button_held")
    if not legacy_xbox:
        del _SCOPED_SHOT_INPUT[sid]

    if gesture == "move":
        if duration:
            travel(start, end)
        else:
            move(end)
        return {"ok": True, "pos": list(end)}
    if gesture == "scroll":
        # The placement and wheel event belong to one guarded request.
        move(end)
        check(end)
        if cursor_pos() != end:
            raise ValueError("input_cursor_moved")
        if delta:
            _mouse(M_WHEEL, data=delta)
        return {"ok": True, "scrolled": delta, "at": None if legacy_xbox and use_cursor else list(end)}

    if target == "fortnite":
        captured = shot["captured_monotonic"]
        max_age = FORTNITE_GAMEPLAY_OBSERVATION_MS if gameplay else 3000
        if gameplay:
            _refresh_gameplay_crop(identity, shot)
            check(end)
        elif time.monotonic() - captured > 3:
            captured = time.monotonic()
            _verify_shot_crop(identity, shot, 3)
            check(end)
        _require_input_fresh(captured, max_age)
    move(start)
    check(start)
    if target == "fortnite":
        _require_input_fresh(captured, max_age)
    if cursor_pos() != start:
        raise ValueError("input_cursor_moved")
    if _input_mouse_buttons_down():
        raise ValueError("external_mouse_button_held")
    try:
        _mouse(down)
        travel(start, end)
    except (RuntimeError, ValueError) as exc:
        return {"ok": False, "error": str(exc), "outcome": "partial_or_unknown"}
    finally:
        _mouse(up)
    return {"ok": True, "from": list(start), "to": list(end), "button": name}


def _known_legacy_xbox_shot(req):
    sid = req.get("shot")
    return isinstance(sid, str) and sid in _XBOX_LEGACY_SHOTS


def _do_click(req):
    if _known_legacy_xbox_shot(req):
        return _do_window_click(req, legacy_xbox=True)
    identity = _SCOPED_SHOTS.get(req.get("shot"))
    if identity and identity["executable"] == UEFN_EDITOR_EXE and identity["owner_chain"]:
        raise ValueError("owned_window_requires_scoped_click")
    name, (down, up) = _button(req)
    clicks = max(1, int(req.get("clicks", 1)))
    interval = float(req.get("interval", 0.0))
    pos = None
    if req.get("x") is not None and req.get("y") is not None:
        pos = _point(req)
        move_abs(*pos)
        time.sleep(0.03)  # let the app see the cursor arrive before the button goes down
    for i in range(clicks):
        _mouse(down)
        time.sleep(0.03)
        _mouse(up)
        if i < clicks - 1:
            time.sleep(max(interval, 0.05))
    return {"ok": True, "clicked": list(pos) if pos else None, "button": name, "clicks": clicks}


def _do_move(req):
    if _known_legacy_xbox_shot(req):
        return _do_xbox_pointer(req, legacy_xbox=True)
    x, y = _point(req)
    glide(x, y, float(req.get("duration", 0.0)))
    return {"ok": True, "pos": [x, y]}


def _do_drag(req, *, managed=False):
    if _known_legacy_xbox_shot(req):
        return _do_xbox_pointer(req, legacy_xbox=True)
    sid = req.get("shot")
    identity = _SCOPED_SHOTS.get(sid) if isinstance(sid, str) else None
    if managed and identity and _capture_executable(identity, "fortnite"):
        return _do_scoped_pointer(req, "fortnite")
    name, (down, up) = _button(req)
    x1, y1 = _point(req, "x1", "y1")
    x2, y2 = _point(req, "x2", "y2")
    move_abs(x1, y1)
    time.sleep(0.05)
    _mouse(down)
    try:
        time.sleep(0.05)
        glide(x2, y2, max(float(req.get("duration", 0.25)), 0.1))
        time.sleep(0.05)
    finally:
        _mouse(up)
    return {"ok": True, "from": [x1, y1], "to": [x2, y2], "button": name}


def _do_scroll(req):
    if _known_legacy_xbox_shot(req):
        return _do_xbox_pointer(req, legacy_xbox=True)
    delta = wheel_delta(req)
    pos = None
    if req.get("x") is not None and req.get("y") is not None:
        # The wheel goes to whatever is under the cursor, so put the cursor there first.
        # (pyautogui accepted x,y here but never moved; scrolls landed wherever the cursor was.)
        pos = _point(req)
        move_abs(*pos)
        time.sleep(0.03)
    if req.get("clicks") is not None and abs(delta) > WHEEL_DELTA:
        step = WHEEL_DELTA if delta > 0 else -WHEEL_DELTA
        for _ in range(abs(delta) // WHEEL_DELTA):
            _mouse(M_WHEEL, data=step)
            time.sleep(0.01)
        if abs(delta) % WHEEL_DELTA:
            _mouse(M_WHEEL, data=(abs(delta) % WHEEL_DELTA) * (1 if delta > 0 else -1))
    elif delta:
        _mouse(M_WHEEL, data=delta)
    return {"ok": True, "scrolled": delta, "at": list(pos) if pos else None}


def _do_type(req):
    text = req.get("text", "")
    interval = float(req.get("interval", 0.0))
    force_unicode = req.get("mode") == "unicode"
    for ch in text.replace("\r\n", "\n"):
        if ch in ("\n", "\r"):
            press(0x0D)
        elif ch == "\t":
            press(0x09)
        else:
            # Keys the keyboard has are pressed as keys, exactly as before, so editor and
            # game hotkeys typed this way still register. Everything else (accents, CJK,
            # symbols with no key) is sent as a Unicode character -- v1 dropped those.
            found = None if force_unicode or ord(ch) > 126 else _layout_lookup(ch)
            if found is not None:
                press(found[0], found[1], hold=0.01)
            else:
                data = ch.encode("utf-16-le")
                for i in range(0, len(data), 2):
                    unit = data[i] | (data[i + 1] << 8)
                    unicode_event(unit)
                    unicode_event(unit, up=True)
        if interval > 0:
            time.sleep(interval)
    return {"ok": True, "typed": len(text)}


def _do_key(req):
    vk, shift = parse_key(req["name"], _layout_lookup)
    presses = max(1, int(req.get("presses", 1)))
    for i in range(presses):
        press(vk, shift)
        if i < presses - 1:
            time.sleep(0.03)
    return {"ok": True, "key": req["name"], "presses": presses}


def _do_hotkey(req):
    keys = req.get("keys") or []
    if not keys:
        raise ValueError("hotkey requires a non-empty 'keys' list")
    # In a chord "S" means the s key; resolve everything before pressing anything.
    codes = [parse_key(k.lower() if isinstance(k, str) and len(k) == 1 else k, _layout_lookup)[0] for k in keys]
    held = []
    try:
        for vk in codes:
            key_event(vk)
            held.append(vk)
            time.sleep(0.02)
        time.sleep(0.03)
    finally:
        for vk in reversed(held):
            try:
                key_event(vk, up=True)
            except Exception:
                pass
    return {"ok": True, "hotkey": keys}


def _do_position(req):
    x, y = cursor_pos()
    return {"ok": True, "pos": [x, y]}


def _do_quit(req):
    # Reply first, then go: lets a newer bridge (or init_unreal) take over the port.
    threading.Timer(0.2, lambda: os._exit(0)).start()
    return {"ok": True, "quitting": True, "version": BRIDGE_VERSION}


_DISPATCH = {
    "window_input": _do_window_input,
    "fortnite_gameplay": _do_fortnite_gameplay,
    "window_click": _do_window_click,
    "xbox_pointer": _do_xbox_pointer,
    "ping": _do_ping, "screenshot": _do_screenshot, "window_screenshot": _do_window_screenshot, "click": _do_click, "move": _do_move, "drag": _do_drag,
    "scroll": _do_scroll, "type": _do_type, "key": _do_key, "hotkey": _do_hotkey, "position": _do_position,
    "quit": _do_quit,
}
_CU_INPUT_COMMANDS = {"fortnite_gameplay", "window_input", "window_click", "xbox_pointer", "click", "move", "drag",
                      "scroll", "type", "key", "hotkey"}
_NEEDS_DESKTOP = _CU_INPUT_COMMANDS | {"screenshot", "window_screenshot", "position"}
_LOCK = threading.Lock()  # one mouse, one keyboard: never interleave two requests


def _operator_seat_state():
    path = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"),
                        "uefn-mcp", "operator-seat.json")
    try:
        with open(path, encoding="utf-8") as state:
            data = json.load(state)
            if not isinstance(data, dict) or not data:
                raise ValueError("invalid_operator_seat_state")
            return data
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        raise ValueError("operator_seat_configuration_unavailable") from None


def _redeem_operator_seat(state, receipt, org_id, action_digest):
    if (not isinstance(state, dict) or not isinstance(state.get("org_ids"), list)
            or not state.get("node") or not state.get("program")
            or not os.path.isabs(state["node"]) or not os.path.isabs(state["program"])):
        raise ValueError("operator_seat_configuration_unavailable")
    if org_id not in state["org_ids"]:
        return False
    completed = subprocess.run(
        [state["node"], state["program"]],
        input=json.dumps({"receipt": receipt, "digest": action_digest, "org_id": org_id}),
        encoding="utf-8", stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        timeout=10, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=False,
    )
    return completed.returncode == 0 and completed.stdout == "yes\n"


def _admit_seat_input(req, seat_required, admit_operator_seat):
    has_envelope = (req.get("cmd") == "operator_seat_dispatch"
                    or "seat_dispatch_receipt" in req or "seat_action" in req or "seat_org_id" in req)
    if not seat_required and admit_operator_seat is None and not has_envelope:
        return req
    if admit_operator_seat is None:
        raise ValueError("operator_seat_validation_unavailable")
    receipt = req.get("seat_dispatch_receipt")
    if (not isinstance(receipt, str) or not 1 <= len(receipt) <= 256
            or not all(ch.isascii() and (ch.isalnum() or ch in "-_") for ch in receipt)):
        raise ValueError("operator_seat_receipt_required")
    action_bytes = req.get("seat_action")
    org_id = req.get("seat_org_id")
    cmd = req.get("action_cmd") if req.get("cmd") == "operator_seat_dispatch" else req.get("cmd") or req.get("command")
    if not isinstance(org_id, str) or not isinstance(action_bytes, str):
        raise ValueError("operator_seat_action_invalid")
    try:
        raw = action_bytes.encode("utf-8")
        if not 1 <= len(raw) <= 64 * 1024:
            raise ValueError("invalid input length")
        action = json.loads(action_bytes)
    except ValueError:
        raise ValueError("operator_seat_action_invalid") from None
    if not isinstance(action, dict) or (action.get("cmd") or action.get("command")) != cmd:
        raise ValueError("operator_seat_action_invalid")
    try:
        # Hash the exact action bytes that supplied the only dispatched payload.
        allowed = admit_operator_seat(receipt, org_id, hashlib.sha256(raw).hexdigest())
    except Exception:
        raise ValueError("operator_seat_validation_unavailable") from None
    if allowed is not True:
        raise ValueError("operator_seat_not_held")
    return action


def _run_one(req, *, seat_required=False, admit_operator_seat=None, operator_seat_state=None):
    cmd = req.get("cmd") or req.get("command")
    if cmd == "input_status":
        try:
            if set(req) - {"cmd", "command", "input_id"}:
                raise ValueError("invalid_input_status")
            input_id = _input_id(req.get("input_id"))
            if input_id is None:
                raise ValueError("invalid_input_status")
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        with _INPUT_CANCEL_LOCK:
            state = _INPUT_HELD.get(input_id, "pending")
        return {"ok": True, "input_id": input_id, "state": state}
    if cmd == "input_cancel":
        # Lock-free on purpose: a running hold owns _LOCK. Releasing is done by the hold itself
        # (its finally sends key-up) at the next 50 ms tick.
        try:
            if set(req) - {"cmd", "command", "input_id"}:
                raise ValueError("invalid_input_cancel")
            input_id = _input_id(req.get("input_id"))
            if input_id is None:
                raise ValueError("invalid_input_cancel")
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        _cancel_input(input_id)
        return {"ok": True, "cancel_requested": True, "input_id": input_id}
    managed_dispatch = cmd == "operator_seat_dispatch"
    if managed_dispatch:
        cmd = req.get("action_cmd")
        if not isinstance(cmd, str) or cmd not in _CU_INPUT_COMMANDS:
            return {"ok": False, "error": "operator_seat_action_invalid"}
    if cmd == "fortnite_gameplay" and not managed_dispatch:
        return {"ok": False, "error": "fortnite_gameplay_requires_operator_seat"}
    fn = _DISPATCH.get(cmd)
    if fn is None:
        return {"ok": False, "error": "unknown cmd: %r (have: %s)" % (cmd, ", ".join(sorted(_DISPATCH)))}
    try:
        with _LOCK:
            if cmd in _NEEDS_DESKTOP:
                if not _WIN:
                    return {"ok": False, "error": "the bridge only runs on Windows"}
                problem = desktop_problem()
                if problem:
                    return {"ok": False, "error": problem}
            if cmd in _CU_INPUT_COMMANDS:
                # An admitted request may have waited here behind another gesture.
                # Check the current seat only after acquiring the dispatch lock.
                state = operator_seat_state() if operator_seat_state is not None else None
                if state is not None:
                    req = _admit_seat_input(req, True,
                                            lambda *args: _redeem_operator_seat(state, *args))
                else:
                    req = _admit_seat_input(req, seat_required, admit_operator_seat)
            if managed_dispatch and (fn is _do_window_click or fn is _do_drag):
                return fn(req, managed=True)
            return fn(req)
    except (ValueError, KeyError, RuntimeError) as exc:
        # Things the caller can act on: say what, without a traceback.
        return {"ok": False, "error": "%s" % (exc if not isinstance(exc, KeyError) else "missing field %s" % exc)}
    except Exception:
        return {"ok": False, "error": traceback.format_exc()}


def _handle(conn):
    conn.settimeout(120)
    f = conn.makefile("rwb")
    try:
        line = f.readline(65537)
        if len(line) > 65536:
            raise ValueError("request_too_large")
        if not line:
            return
        req = json.loads(line.decode("utf-8"))
        out = _run_one(req, operator_seat_state=_operator_seat_state)
        f.write((json.dumps(out, default=str) + "\n").encode("utf-8"))
        f.flush()
    except Exception:
        try:
            f.write((json.dumps({"ok": False, "error": traceback.format_exc()}) + "\n").encode("utf-8"))
            f.flush()
        except Exception:
            pass
    finally:
        try:
            conn.close()
        except Exception:
            pass


def main():
    if not _WIN:
        print("uefn_cu_bridge: Windows only.")
        return 1
    if session_id() == 0:
        # Do NOT bind: a bridge here can do nothing, and holding the port would stop a
        # working one (spawned by an editor on the desktop) from ever starting.
        print("uefn_cu_bridge: refusing to start in Windows session 0 (no desktop). "
              "Start UEFN from the logged-on user's desktop; init_unreal.py launches the bridge there.")
        return 2
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    # NOTE: do NOT set SO_REUSEADDR here -- single-instance idempotency relies on
    # bind() FAILING if another bridge already owns the port, so a second launch
    # (e.g. a second UEFN start) exits quietly instead of racing for the socket.
    try:
        srv.bind((HOST, PORT))
    except OSError:
        print("uefn_cu_bridge: %s:%d already bound -- another instance is running; exiting." % (HOST, PORT))
        return 0
    srv.listen(8)
    print("UEFN-MCP Computer-Use bridge v%d LISTENING on %s:%d (native, session %d)"
          % (BRIDGE_VERSION, HOST, PORT, session_id()))
    while True:
        try:
            conn, _addr = srv.accept()
        except OSError:
            break
        threading.Thread(target=_handle, args=(conn,), daemon=True).start()
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--window-capture-video"]:
        sys.exit(_record_window_child_main())
    if sys.argv[1:] == ["--window-capture-once"]:
        sys.exit(_capture_child_main())
    if sys.argv[1:] == ["--gamepad-once"]:
        sys.exit(_gamepad_child_main())
    sys.exit(main())
