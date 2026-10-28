# BMON-1242: exact-window capture, increment 1

This client increment replaces unscoped Computer-Use screenshots and independent
editor-timeout screenshots with one bounded window contract. It does not deploy a
bridge, open an editor, change focus, restore a window, or send input.

## Ownership and existing capabilities

The maintained client is `BizaNator/uefn-mcp`, based here on
`051dc2dea23c14a9719659cdbf7cbabd07f8ea88`. Hosted knowledge/auth remain in
`BiloxiStudios/VerseIsland`. The maintained client already exposes `call_epic_mcp`
and performance-audit helpers. This patch adds neither a second gateway nor an
invented Epic tool schema. Prefer a verified Epic capture API when its installed
schema and target behavior have been established; those facts were not available
in this source-only increment.

## Contract

`cu_screenshot` uses a new `window_screenshot` bridge command. An old bridge must
refuse the command; it cannot ignore new fields and return a desktop image.
Bridge v3 refuses the legacy `screenshot` command. Updating only one side may
therefore make capture unavailable until the existing installation/update process
has deployed both sides. It does not affect the existing input command protocol.

- `target`: `uefn` (default) or `fortnite`, matched to the exact executable basename
  `UnrealEditorFortnite.exe` or `FortniteClient-Win64-Shipping.exe`.
- Without `window`, exactly one eligible unowned top-level window must exist.
  With `window`, all of `hwnd`, `pid`, and `process_started` are required. The latter
  is the decimal process creation FILETIME, not a PID-only identity.
- The bridge checks visible/non-minimized state, physical-pixel DPI awareness,
  bounds and a bounded same-process owner chain. It rechecks identity/geometry
  before and after rendering. It does not inspect command lines or account data.
- `max_edge`: 640, 960 or 1280 (default). Native-size and larger requests refuse.
  Source surface is at most 16,777,216 pixels; encoded PNG at most 8 MiB; the TCP
  response is bounded before JSON parsing. PNG dimensions/digest and the finite
  metadata contract are checked by the client before emitting an image.
- `roi`: `[x,y,width,height]` in window-local physical pixels, requires a prior
  scoped `shot`, and must fit the same unchanged window tuple and rectangle.
  `region` and `monitor` are explicit refusals, not reinterpreted coordinates.
- Output includes the exact window tuple, rectangle, owner chain, ROI, image
  dimensions, scale, physical origin, shot ID, timestamp, SHA-256 and backend.
  A shot is an observation and coordinate mapping, not input authorization.

The capture-only child uses documented `PrintWindow(hwnd, dc, 0)` to render the
entire target into an initialized private bitmap. Screen DCs supply bitmap
compatibility only; they are never pixel sources. The child is the same Python
and exact script, in isolated one-shot mode with no listener/input dispatcher.
It has a two-second communicate deadline after process creation; the parent
kills and waits for that owned child on timeout before releasing the bridge
command lock. OS process creation itself is not interruptible by that deadline. There is no screen-blit,
foreground, restore or retry fallback. All-black output refuses. A nonblack
image is not proof of complete GPU-rendered content or freshness of every pixel.

Microsoft documents `PrintWindow` as synchronous and dependent on the target
application rendering into the supplied DC:
[PrintWindow API](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-printwindow).
The bounded child prevents a hung capture call from indefinitely holding the
bridge, but does not make unsupported renderers compatible.

## Timeout and compatibility

Independent timeout diagnostics use the same verified UEFN capture contract and
write a fresh PNG only after validation. They never capture the whole virtual
desktop, replay the timed-out editor command, or claim that it stopped.

`capture_device_details_panel` previously placed a device and then captured an
absolute desktop region. It now refuses with `scoped_panel_capture_required`
before enumeration, editor mutation, input, or NAS writes. Its automated
window-local layout/export migration is pending. The old implementation remains
private and unreachable for that later migration; no alternate tool exposes it.
Viewport capture and `render_device_thumbnail` are separate existing paths.

## Verification and remaining ticket scope

Fixtures use fake loopback transports, the real MCP SDK registration, injected
Win32 functions, and a disposable Python timeout child. They verify strict
identity/ROI/output refusals, zero desktop fallback, GDI cleanup, and the same
independent-timeout policy. Offline smoke tests check syntax and tool registration.
These are source/fixture results, not native UEFN/Fortnite capture acceptance.
Native Windows capture, DPI/multi-monitor/occlusion/GPU behavior and installed
v2-to-v3 compatibility still need separately authorized host evidence.

BMON-1242 also requests fixed playtest resolution, virtual gamepad, OBS/USB
console feeds, local Qwen screen reading on :7077, and reuse of cleanup/memory
calculation helpers. Those remain separate increments. This patch neither
launches nor configures those services, claims their readiness, nor duplicates
existing Epic/performance tools.
