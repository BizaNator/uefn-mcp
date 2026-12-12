# UEFNMCP for Windows (desktop app)

A small Tauri 2 app around the same Node client the PowerShell install runs. It replaces
`scripts/tray.ps1` and gives the client a real installer and signed updates.

What it does:

- Starts `scripts/presence.mjs` from the bundled client with the bundled Node runtime and keeps it
  running (restarts it with a growing wait, 5 s up to 60 s).
- Draws the tray icon and the settings window from the state file presence publishes, and hands the
  PC owner's switches back through the request file, the same two files `tray.ps1` used. Presence is
  started with `UEFN_MACHINE_TRAY=app`, so no PowerShell icon starts, and with `UEFN_DESKTOP_APP_EXE`,
  so an explicit “Start at sign-in” change can start the app (`--hidden`). The app preserves the profile’s existing sign-in choice.
- Opens Messages from the Portal in its own window. That window loads uefnmcp.com and gets none of
  the app's commands (`src-tauri/capabilities/default.json` lists the settings window only).
- Updates itself from `https://uefnmcp.com/download/desktop/latest.json`. The update is verified
  against the public key baked in at build time (`UEFNMCP_UPDATER_PUBKEY`). A build without the key
  has no updater and hides the update row. The default Release channel uses the canonical feed.
  Beta and Alpha each use their own configured subdirectory and require a separately published
  signed feed. A missing channel feed leaves the installed app in place. When UEFN is open or the client is busy, the app
  displays a 60-second notice and offers “Wait 15 minutes” up to four times. Agents can see the
  countdown in `client_status.pendingRestart`. The update holds the exact editor runtime's ordinary tool lock through
  the save and attempts normal close. A genuinely frozen editor can be terminated even when the
  save cannot be confirmed. If a responsive editor explicitly rejects the save, the updater waits
  at least 15 minutes and tries once more before it can terminate that same editor. Unsaved work
  can be lost in either exceptional case. A permission error, changed editor, unclear status, or
  ordinary close dialog does not count as a rejected save. A committed attempt can reopen its
  project once under the installed target version.

The app reuses the native client sign-in for this Windows profile. If the app says “Not signed in
yet,” use your usual native MCP client's first hosted call to sign in in the system browser.
Presence then uses that profile's saved sign-in. The chat window uses its own Portal web session.

The ship is the Portal's floating saucer on the desktop: a small window that stays on top in the
bottom-right corner and shows `https://uefnmcp.com/portal/ship`, the same assistant, chats, alerts
and pop-ups as every Portal page. It shares the chat window's web session, so one sign-in in the app
covers both. The page names the room it needs in its title (`UEFNMCP ship|closed`, `|pop`, `|open`)
and the window resizes to match. A Portal link in the ship opens in the app's Portal window, any
other address opens in the browser, and the ship gets none of the app's commands. Turn it off with
"Show the ship on the desktop" in the tray menu or the settings window (`src-tauri/src/ship.rs`).
It never sends browser cookies to the Node client.

If the profile already has a background client running, the app waits for it to release the
per-user presence lock. Installing or opening the app keeps the profile's existing sign-in
startup setting.

## Layout

| Path | What |
| --- | --- |
| `ui/` | Settings window: plain HTML, CSS and JS, no bundler |
| `src-tauri/src/lib.rs` | Commands, windows, the update check |
| `src-tauri/src/client.rs` | Running the client; the state and request files; the words shown |
| `src-tauri/src/tray.rs` | Tray icon and menu |
| `scripts/stage-client.mjs` | Copies the client and a pinned, hash-checked `node.exe` into `src-tauri/resources/` |
| `scripts/make-latest.mjs` | Writes the updater feed for a signed build |

## Build

Windows, with Rust and Node 22:

```
node desktop/scripts/stage-client.mjs
cd desktop
npm ci
npx tauri build
```

The installer lands in `desktop/src-tauri/target/release/bundle/nsis/`. It installs per user and
needs no administrator prompt. It is not Microsoft-signed, so Windows SmartScreen shows "unknown
publisher" once on install.

Ordinary PR and manual builds run without signing credentials. The protected Desktop tag
workflow signs the release and verifies the exact installer against the configured update public
key before publishing it. Preview channels need their own signed installer and feed. A Tauri
signature authenticates the updater artifact and leaves Windows publisher verification separate.

## Channels

Release, Beta and Alpha use separate HTTPS feeds on uefnmcp.com. A channel's publication
writes its signed installer before switching its own feed. Preview subscribers can also
receive a newer Beta or Release build through that build's own feed. `scripts/publish.mjs` is the
publisher client and requires the hosted publication integration and its scoped credential.
A protected `desktop-v<version>` tag must point to a commit on main and match the app version in
`src-tauri/tauri.conf.json`. The release workflow accepts plain versions, `x.y.z-alpha.N`, and
`x.y.z-beta.N`. It checks the actual signed Windows installer, stores a signed bundle with checksum
and source receipts on GitHub, and publishes only the matching HTTPS feed. Alpha and Beta are GitHub
prereleases. Desktop tags leave the ordinary Node client release pointer alone.

The protected publishing step uses `UEFNMCP_DESKTOP_PUBLISH_KEY` to authenticate only the canonical
installer and feed uploads. It verifies both via public HTTPS reads. If Site publishing is unavailable,
the workflow fails after recording the verified GitHub bundle. After the publishing configuration is
restored, rerun that same protected tag job. It reuses the original bundle and will stop on conflicting
bytes or an advanced channel. The archived `latest.json`, signed versioned installer, signature,
`SHA256SUMS` and `release-receipt.json` identify the exact retry inputs.

## Develop without Windows

`cargo test` in `src-tauri` runs anywhere. To run the window against a checkout:

```
UEFNMCP_CLIENT_DIR=/path/to/uefn-mcp cargo run
```

Presence only publishes tray state on Windows, so elsewhere the window shows "Starting".

## Live view

A signed-in person in one of this PC's Studios can open "Live view" on its Machines card and watch
the whole desktop, and take the mouse and keyboard. The client says at check-in that this PC can
stream (`UEFN_DESKTOP_LIVE_VIEW=1`, set by the app, Windows only); the answer carries a waiting
session, which the client leaves in `%LOCALAPPDATA%\uefn-mcp\live-session.json` for the app. The app
connects out to `wss://uefnmcp.com/mcp-api/machines/live/pc` and nowhere else, and streams changed
tiles as JPEGs (`src-tauri/src/live.rs`, `live_session.rs`, `live_host.rs`, `live_win.rs`).

- A bar at the top of the screen says who is watching or controlling, with Stop. No bar, no session.
  Stop (or closing the bar) ends the session and keeps live view closed for 15 minutes.
- "Allow live view" in the settings window turns it off. The PC's pause ends a session too.
- A viewer's mouse and keyboard reach the PC only while "Allow remote open, close and sync" is on,
  the viewer holds control, the picture they aimed at is fresh, and nobody is using the PC.
- The lock screen and administrator prompts are not shown and cannot be driven.
- Nothing is stored: no frame is written to disk here or on the hosted side.
- Agents never get this path.

A session starts on the PC's next check-in, so opening it can take up to a minute.

## Not here yet

The video route (smooth, with sound), a per-app Privacy mode, and the hand-back note to an agent.

## Taking over from the PowerShell install

Desktop asks an existing PowerShell-installed resident to hand off when idle. A running
v1.0.21 resident normally updates itself to v1.0.22 or later through its existing idle
update path. Desktop keeps retrying and takes over once the newer resident can release
its own lock. If automatic updates are off, use the normal installer update for that
client. Desktop migrates the existing standard sign-in entry after it owns presence.
The per-user opt-out and custom startup entries stay in effect.

For a standard per-user v1.0.21 install without cooperative handoff, Desktop can take
over a confirmed idle resident. It checks the installed version, exact Node command,
Windows account, interactive session and process lifetime against the presence lock.
Running UEFN, a sync, a command or an undelivered receipt postpones takeover. The fallback
stops only the verified resident process. Desktop migrates a standard existing sign-in entry
only after it owns the lock and preserves a missing, custom or opted-out entry. v1.0.21 does
not expose an atomic idle lease, so its process and receipt checks are observations.
