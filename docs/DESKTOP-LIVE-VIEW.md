# Live view, take over and hand back

Status: design. Nothing in this file is built unless a line says so.

## The experience

1. An agent is working on a Studio PC and hits something only a person can do: an Epic sign-in, a
   two-step code, a Windows prompt, a crash dialog it could not clear.
2. It says so (`studio_status_set` blocked, which already raises `agent_blocked` on every PC) and asks
   for a person (`studio_machine_seat` `request_takeover`, which already exists).
3. The person gets one notice wherever they are: the desktop app, the Portal, and later the phone
   and watch. The notice names the PC, the agent and the reason in one line, with a picture.
4. One tap opens the live view of that PC. "Take over" gives them the mouse and keyboard.
5. They do the one thing. "Hand back" returns the seat to the same agent, with an optional line of
   what they did. The agent continues.

The seat, the blocked status and the hand-off calls exist today. What is new: a live picture, input
from a viewer, and one screen that does steps 3 to 5 on a PC and on a phone.

## What exists (measured in this repo and the hosted service)

- Capture: `client/uefn_cu_bridge.py` on 127.0.0.1:8766, `window_screenshot` by named target, one
  window at a time through PrintWindow, PNG. It starts with UEFN (`init_unreal`), so it is absent
  when the editor is closed, which is exactly when a sign-in or launcher prompt blocks an agent.
- Input: the same bridge (`window_click`, `window_input`, `key`, `type`, `scroll`, `drag`, `hotkey`)
  and `operator_seat_dispatch`, which checks the seat before it acts.
- Seat: hosted `studio_machine_seat` (take, renew, release, handoff, request_takeover,
  respond_takeover, takeover). After a person takes over, the agent's renew answers `not_holder`.
- Timed pictures: `src/machine-stills.js`, one every few minutes, stored.

## Decisions

### 1. The desktop app owns capture and input for the live view

The app captures and injects input itself (Rust, Win32), with no dependence on UEFN running or on
the Python bridge. Reasons: it works with the editor closed; it is one process the PC owner can see
and stop; a stale bridge on :8766 cannot break it. The bridge stays as it is for agents (`cu_*`).

### 2. Two steps for the picture, one protocol for everything else

- **Step 1, frames over a WebSocket.** JPEG frames of what changed, 2 to 5 a second while someone
  watches, none otherwise, relayed through the Studio's Durable Object. Input events go back on the
  same socket. About a quarter to half a second behind. Good enough to type a code, click through a
  dialog, restart something. Works in any browser and in a phone app with no extra service.
- **Step 2, video over WebRTC.** The app publishes one H.264 track to Cloudflare Realtime and viewers
  subscribe. Smooth and fast enough to watch a playtest. Only the picture path changes: the session,
  the seat, the input messages, the banner and every screen stay the same.

Step 1 ships first because every part of it is already in reach.

### 3. What a viewer sees

- The PC's own account sees the whole desktop of the signed-in Windows session.
- Another Studio member sees only the windows of the allowed apps (the list `window-capture.js`
  already has: UEFN, Fortnite, the Epic launcher, Lore, P4V, OBS, VS Code). Everything else is
  blanked.
- Nobody sees the Windows lock screen or an administrator prompt: Windows does not let a normal app
  capture or drive them. The view says "This PC is locked" or "Windows is asking for administrator
  approval at the PC" instead of showing a black picture.

### 4. Who may watch and control

- Only a signed-in person. An agent never gets this path; agents keep the seat and `cu_*`.
- Watching: Studio owner and editors, on a PC that is shared with that Studio.
- Control: the same people, and it always goes through the seat (`takeover`), so the agent is told
  and stops.
- One switch on the PC, "Allow live view and take over", on by default, in the app, the tray and
  Machines. Pause turns it off with everything else.

### 5. The person at the PC is never surprised

- While anyone watches, the app shows a small always-on-top strip: who is watching or controlling,
  and "Stop". The tray icon changes too.
- Moving the real mouse or pressing a real key pauses remote input for a few seconds.
- A session ends when the viewer closes it, after 2 minutes with no viewer, or after 30 minutes of
  control with no input.
- Frames are never stored. A session leaves one Activity line: who, which PC, when, watched or
  controlled, how long.

### 6. Phone first, not phone later

The viewer is a Portal page built for a thumb: pinch to zoom, tap to click, long press for right
click, two fingers to scroll, a text box that sends what is typed or pasted (the way a code gets
entered), and three buttons that never move: Take over, Hand back, Close. The iOS app loads the same
session and adds push notices. Questions that need no screen ("OK to restart UEFN?") are answered
from the notice or the watch and never open the view.

## Protocol (step 1)

Session: `POST /mcp-api/machines/live` by a signed-in person `{ org_id, machine_id }` answers a
short-lived viewer token and a WebSocket address on the Studio's Durable Object. The PC learns of the
session on its next check-in, or at once over the editor relay socket when that is up, and connects
out with its own signed credential. Nothing connects in to the PC.

PC to viewer: `hello { w, h, scope: desktop|apps, state }`, `frame { seq, x, y, w, h, jpeg }`
(changed tiles only, a full frame every 5 seconds), `state { locked | elevation | ok, holder }`.

Viewer to PC, honoured only while that viewer holds the seat: `pointer { x, y, buttons }`,
`wheel { dx, dy }`, `key { code, down }`, `text { value }`, each with the frame `seq` it was aimed at
so a click on a stale picture is dropped.

Either way: `bye { reason }`.

## Build order

1. App: capture (desktop and per-window), tiles, JPEG; input injection; the strip; the switch.
2. Hosted: the session call, the socket relay in the Studio Durable Object, the Activity line.
3. Portal: the viewer page (PC and phone), the button on a Machines card and on an `agent_blocked`
   notice.
4. Hand back with a note, delivered to the agent's inbox.
5. Step 2 video.

## Open

- Sound in the live view (wanted for playtests; step 2).
- More than one monitor: step 1 shows the monitor the blocked window is on, with a switcher.
- A PC with nobody signed in to Windows cannot be reached at all. The app can only say so.
