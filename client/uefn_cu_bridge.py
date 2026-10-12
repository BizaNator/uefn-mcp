# UEFN-MCP Computer-Use desktop bridge (standalone, NON-UEFN process).
#
# WHY THIS EXISTS, separate from uefn_pyrelay.py:
#   The in-editor relay (uefn_pyrelay.py on :8765) can only screenshot the game
#   VIEWPORT via UE's AutomationLibrary -- it can't see or drive the Slate editor
#   chrome (Details panel, menus, dropdowns, toolbars), and UEFN's Slate UI is
#   not Win32/UIAutomation-accessible. So OS-level Computer-Use needs a SEPARATE
#   desktop process that captures the screen and injects OS-level mouse /
#   keyboard input.
#
# STANDARD LIBRARY ONLY, on purpose (v2). The first version used pyautogui +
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
#     screenshot {region?, monitor?, max_edge?}
#                                       -> {ok, format:"png", base64, width, height, scale, origin, shot}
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
# taken with max_edge (downscaled) or a region is NOT in that space -- pass the
# "shot" id it returned with any coordinates read off that image and the bridge
# maps them back.
#
# Loopback-only, so no firewall rule and no file share needed; uefn-mcp connects
# locally on the host.

import base64
import json
import os
import socket
import struct
import sys
import threading
import time
import traceback
import zlib

# Bumped whenever behaviour changes. init_unreal.py replaces a running bridge whose
# version is lower than the deployed script's, and doctor.ps1 / client_status report it.
BRIDGE_VERSION = 2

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

    def add(self, origin_x, origin_y, scale):
        self._seq += 1
        sid = "s%d" % self._seq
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

    # ---- capture ----
    def capture(rect, max_edge):
        """Copy a desktop rectangle (physical pixels) -> (bgra, w, h, scale)."""
        left, top, w, h = rect
        if w < 1 or h < 1:
            raise ValueError("empty capture region %r" % (rect,))
        scale, ow, oh = scaled_size(w, h, max_edge)
        screen = GetDC(None)
        mem = CreateCompatibleDC(screen)
        bmp = CreateCompatibleBitmap(screen, ow, oh)
        old = SelectObject(mem, bmp)
        try:
            SetStretchBltMode(mem, 4)  # HALFTONE: readable text after downscaling
            SetBrushOrgEx(mem, 0, 0, None)
            if not StretchBlt(mem, 0, 0, ow, oh, screen, left, top, w, h, 0x00CC0020 | 0x40000000):
                raise RuntimeError("screen capture failed (is the desktop locked?)")
            SelectObject(mem, old)
            old = None
            info = BITMAPINFOHEADER()
            info.biSize = ctypes.sizeof(BITMAPINFOHEADER)
            info.biWidth, info.biHeight, info.biPlanes, info.biBitCount = ow, -oh, 1, 32
            buf = ctypes.create_string_buffer(ow * oh * 4)
            if not GetDIBits(mem, bmp, 0, oh, buf, ctypes.byref(info), 0):
                raise RuntimeError("GetDIBits failed")
            return buf.raw, ow, oh, scale
        finally:
            if old is not None:
                SelectObject(mem, old)
            DeleteObject(bmp)
            DeleteDC(mem)
            ReleaseDC(None, screen)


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
    out = {"ok": True, "pong": True, "version": BRIDGE_VERSION, "backend": "native", "pid": os.getpid(),
           "python": "%d.%d.%d" % sys.version_info[:3]}
    if not _WIN:
        out.update(usable=False, problem="the bridge only runs on Windows", screen=None)
        return out
    problem = desktop_problem()
    w, h = primary_size()
    out.update(usable=problem is None, screen=[w, h], virtual=list(virtual_rect()), monitors=monitors(),
               session=session_id())
    if problem:
        out["problem"] = problem
    return out


def _do_screenshot(req):
    region = req.get("region")
    monitor = req.get("monitor")
    if region:
        x, y, w, h = (int(v) for v in region)
    elif monitor in ("all", "virtual"):
        x, y, w, h = virtual_rect()
    elif monitor is not None:
        mons = monitors()
        index = int(monitor)
        if index < 0 or index >= len(mons):
            raise ValueError("monitor %d does not exist (have %d)" % (index, len(mons)))
        x, y, w, h = mons[index]
    else:
        # The primary monitor, as the v1 bridge captured: its pixels are desktop coordinates.
        w, h = primary_size()
        x, y = 0, 0
    bgra, ow, oh, scale = capture((x, y, w, h), int(req.get("max_edge") or 0))
    data = encode_png(bgra, ow, oh)
    return {"ok": True, "format": "png", "width": ow, "height": oh, "bytes": len(data),
            "scale": round(scale, 6), "origin": [x, y], "shot": _SHOTS.add(x, y, scale),
            "base64": base64.b64encode(data).decode("ascii")}


def _do_click(req):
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
    x, y = _point(req)
    glide(x, y, float(req.get("duration", 0.0)))
    return {"ok": True, "pos": [x, y]}


def _do_drag(req):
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
    "ping": _do_ping, "screenshot": _do_screenshot, "click": _do_click, "move": _do_move, "drag": _do_drag,
    "scroll": _do_scroll, "type": _do_type, "key": _do_key, "hotkey": _do_hotkey, "position": _do_position,
    "quit": _do_quit,
}
_NEEDS_DESKTOP = {"screenshot", "click", "move", "drag", "scroll", "type", "key", "hotkey", "position"}
_LOCK = threading.Lock()  # one mouse, one keyboard: never interleave two requests


def _run_one(req):
    cmd = req.get("cmd") or req.get("command")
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
        line = f.readline()
        if not line:
            return
        req = json.loads(line.decode("utf-8"))
        out = _run_one(req)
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
    sys.exit(main())
