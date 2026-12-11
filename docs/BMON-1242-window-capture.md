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
  `UnrealEditorFortnite-Win64-Shipping.exe` (the image `setup.ps1`,
  `relaunch_editor.ps1`, `uefn-watchdog.cmd` and `get_editor_dialogs` use; JS reuses
  `EDITOR_PROCESS_NAME`) or `FortniteClient-Win64-Shipping.exe`.
- Without `window`, the bridge picks the main window and never the dialogs: owned
  windows (dialogs, menus) are never the default. One unowned window wins; with
  several, `uefn` prefers the one titled `Unreal Editor for Fortnite` (or
  `<project> - Unreal Editor for Fortnite`); otherwise, when all candidates are one
  process, the strictly largest. Two main-titled windows (two editors) stay
  `window_ambiguous`. Titles rank and label only; they are never identity.
- Every capture reports the other windows of the captured process in `dialogs`
  (`hwnd`, `rect`, `owned`, `title`, at most 16), so an open modal is visible
  without a second call.
- With `window`, `hwnd` is required and `pid` / `process_started` (decimal process
  creation FILETIME) are optional pins that must match. `hwnd` alone accepts what
  `get_editor_dialogs` or `dialogs` returned, so a dialog, owned or not, can be
  captured directly. The executable must still match `target`.
- The bridge checks visible/non-minimized state, physical-pixel DPI awareness,
  bounds and a bounded same-process owner chain. It rechecks identity/geometry
  before and after rendering. It does not inspect command lines or account data.
- `max_edge`: any positive integer, clamped to 280–1568 (default 1280). The long
  side shrinks to `max_edge`; if the short side would fall under 280 the image is
  scaled up (even past 1:1, e.g. a small dialog) until it reaches 280, without the
  long side passing 1568. Only an aspect ratio beyond 1568:280 can leave a side
  under 280. This keeps captures in the TypeSafe Jev input range. `0` / native
  size refuses. Source surface is at most 16,777,216 pixels; encoded PNG at most
  8 MiB; the TCP response is bounded before JSON parsing. PNG dimensions/digest
  and the finite metadata contract are checked by the client before emitting an image.
- `format`: `png` (default) or `jpeg` (`quality` 1–100, default 85). The bridge
  always returns PNG; the client re-encodes the verified PNG to baseline JPEG
  (dependency-free, `src/capture-image.js`) and reports the JPEG's own `sha256`
  and `bytes`, plus `png_sha256` of the verified source.
- `capture_timeout`: seconds the bridge waits for the capture child, 1–30
  (default 8, or `UEFN_CU_CAPTURE_TIMEOUT` in the bridge's environment).
- `roi`: `[x,y,width,height]` in window-local physical pixels, requires a prior
  scoped `shot`, and must fit the same unchanged window tuple and rectangle.
  `region` and `monitor` are explicit refusals, not reinterpreted coordinates.
- Output includes the exact window tuple, rectangle, owner chain, ROI, image
  dimensions, scale, physical origin, shot ID, timestamp, SHA-256 and backend.
  A shot is an observation and coordinate mapping, not input authorization.

The capture-only child calls `PrintWindow(hwnd, dc, PW_RENDERFULLCONTENT)` (0x2)
to render the entire target, including DWM-composed GPU content such as the UEFN
viewport and the Fortnite client, into an initialized private bitmap. If Windows
rejects the flag (pre-8.1), it clears the bitmap and retries once with flags 0;
`print_mode` reports `full_content` or `legacy`. Screen DCs supply bitmap
compatibility only; they are never pixel sources. The child is the same Python
and exact script, in isolated one-shot mode with no listener/input dispatcher.
It has a `capture_timeout` communicate deadline (default 8 s) after process
creation; the parent kills and waits for that owned child on timeout before
releasing the bridge command lock. OS process creation itself is not
interruptible by that deadline. There is no screen-blit, foreground, restore or
desktop fallback.

Near-black or near-uniform output refuses with `window_capture_blank`: the bridge
samples at most 4096 pixels on a stride coprime with the width (C-level slicing,
not a per-byte loop) and rejects the image when the 99th-percentile luma is at
most 16 or the 1st–99th percentile spread is at most 6. A passing image is still
not proof of complete GPU-rendered content or freshness of every pixel.

Microsoft documents `PrintWindow` as synchronous and dependent on the target
application rendering into the supplied DC:
[PrintWindow API](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-printwindow).
The bounded child prevents a hung capture call from indefinitely holding the
bridge, but does not make unsupported renderers compatible.

## Timeout and compatibility

### Console app windows (BMON-1312)

Bridge v7 exposes the `xbox` capture target. The route IDs shared with the
[console runner draft](https://github.com/BizaNator/uefn-mcp/pull/256) are:

| Route ID | Capture status |
| --- | --- |
| `xbox` | Requires `XboxPcApp.exe` or `XboxPcAppCE.exe` from package family `Microsoft.GamingApp_8wekyb3d8bbwe` |
| `ps_remote_play` | Disabled pending verification of the local PS Remote Play installation |
| `chiaki` | Disabled pending verification of the local Chiaki installation |

The `xbox` target can capture Remote Play content when it is rendered in an
eligible native Xbox app window. General-purpose browser, shared shell, and
WebView host windows are outside this target. Console capture uses a visible,
unowned, uncloaked top-level window in the same interactive session. For an
explicit selector, pass all three fields from a prior shot: `hwnd`, `pid`, and
`process_started`. Multiple eligible processes or tied windows require a
selector. Title text cannot establish app identity.

The Xbox response carries `capture_version: 1` and `backend: "printwindow"`.
Its `window` includes the full selector plus
`executable`, `window_class`, `owner_chain`, `cloaked`, and `package_family`.
Capture leaves the foreground alone. From bridge v11, Xbox shot IDs support
window-local recapture and accept `window_input` and `window_click` (controller,
click, key and text), under the same identity, foreground and hit-test guards as
other windows.

Dragoncrew witnessed window-only Xbox Remote Play capture through an
`ApplicationFrameWindow`. The bridge accepts that class only for the Windows
system Application Frame Host with one distinct visible app content window
owned by an approved Xbox executable and Gaming App package. The host and
child identities are rechecked after capture. A matching title, a generic
frame, another package or ambiguous child ownership is insufficient. The
From bridge v11 the frame accepts scoped input, like the directly owned Xbox
app window. The existing `cu_click`, `cu_move`, `cu_scroll` and `cu_drag`
tools accept its shot ID. The bridge refuses changed focus or a hit outside
the verified app content.

References: [Windows window cloaking](https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwmwindowattribute),
[installed package identity](https://learn.microsoft.com/en-us/windows/win32/api/appmodel/nf-appmodel-getpackagefamilyname),
[Xbox Remote Play](https://www.xbox.com/en-US/consoles/remote-play),
[PS Remote Play for PC](https://www.playstation.com/en-ca/support/games/playstation-remote-play-on-pc-and-mac/),
and [Chiaki Windows builds](https://github.com/chiaki-ng/chiaki-ng/blob/main/.github/workflows/build-msys2.yml).

### Existing editor capture paths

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
Before merge, a real Windows box must show a non-black `cu_screenshot` of both
`target=uefn` (viewport visible) and `target=fortnite`. DPI/multi-monitor/occlusion
behavior and installed v2-to-v3 compatibility also still need host evidence.

BMON-1242 also requests fixed playtest resolution, virtual gamepad, OBS/USB
console feeds, local Qwen screen reading on :7077, and reuse of cleanup/memory
calculation helpers. Those remain separate increments. This patch neither
launches nor configures those services, claims their readiness, nor duplicates
existing Epic/performance tools.

### Shared Studio operator seat

An official owner check-in that identifies this machine as shared for a named
Studio enables the seat guard for desktop input. The local installation
remembers that registration across restarts and Gateway outages. Input to an
already-known shared machine requires bridge v12 and an active seat. Unmanaged
machines keep accepting the original desktop commands. Capture, ping,
cancellation and input status keep their original routes.

For each input, the desktop client asks the official Gateway for a short-lived
single-use receipt bound to the signed-in caller, exact seat generation, enrolled
PC and the SHA-256 of the input bytes. The bridge redeems it after it acquires
the input lock, using a local child process and the PC owner's installed
noninteractive sign-in. The caller's bearer remains in the client. An expired,
changed or consumed receipt fails before the desktop handler runs. If another
operator takes over while a request waits, the earlier request is rejected.

On a shared PC, if seat admission outlasts the screenshot freshness window,
a UEFN or Fortnite click and a Fortnite drag recapture the same window-local
crop. The bridge compares dimensions and image digest before pressing a mouse
button. A drag keeps checking the exact window and hit target during movement,
and releases the button on interruption. It reports `window_pixels_changed`
if the crop changed. For an animated viewport, take a normal `cu_screenshot` first. Pass that shot to a second
`cu_screenshot` with a window-local `roi` around the static control. Use the
new shot and coordinates within the crop for `cu_click` or both endpoints of a Fortnite `cu_drag`. If the control
changed, take another screenshot and choose the point from the new image.

The supervised machine owner must use the same Windows account as the desktop
bridge so both processes can read the local registration. An already-running
v11 bridge reports the managed dispatch command as unsupported until the client
update and normal editor restart replace it. Neither the receipt nor the
machine capability is written to disk.

### A deliberate Fortnite preview or camera pan

Use these intents only with the active managed operator seat and a current,
unobstructed Fortnite game view. Start with `cu_screenshot` targeting
`fortnite`, then take a window-local crop from that shot. Find stable, visible
features within the crop for both the intended board area and the current
turn or mode. Retake the same crop and pass `gameplayGuards`. Its `state`
box and `targets` boxes use `[x, y, width, height]` in the rendered crop's
pixels. Keep the state box separate from all target boxes. Choose features
with visible detail. Blank or flat patches cannot establish a target.

- For one preview click, select one target box around the chosen point. Use
  `cu_click` with `gameplayIntent: "preview_cell"`, the new shot, the exact
  `hwnd`, `pid`, and `process_started`, and the point inside the box. Verify
  the current turn and armed piece and that no preview is pending. Never
  repeat the click to confirm placement or spend resources.
- For one camera pan, disarm first and close trays and menus. Select three
  target boxes around the start, midpoint, and end of a short path inside
  the visible board. Use `cu_drag` with `gameplayIntent: "pan_camera"`, the
  new shot and exact window, both crop-relative endpoints, `button: "right"`,
  and a duration of one second or less.

The guarded observation expires after ten seconds and can be used once. The
bridge checks the exact state and target patches again after seat admission
under the local input lock. Ambient pixels outside those patches may change.
A changed or obscured feature calls for a new operator observation and
selection. The bridge cannot infer game state that the selected patches do
not show. Confirm the preview or camera result in the game trace and visible
view after input. Ordinary clicks and drags keep their existing checks.
