# UEFNMCP for Windows (desktop app)

A small Tauri 2 app around the same Node client the PowerShell install runs. It replaces
`scripts/tray.ps1` and gives the client a real installer and signed updates.

What it does:

- Starts `scripts/presence.mjs` from the bundled client with the bundled Node runtime and keeps it
  running (restarts it with a growing wait, 5 s up to 60 s).
- Draws the tray icon and the settings window from the state file presence publishes, and hands the
  PC owner's switches back through the request file, the same two files `tray.ps1` used. Presence is
  started with `UEFN_MACHINE_TRAY=app`, so no PowerShell icon starts, and with `UEFN_DESKTOP_APP_EXE`,
  so an explicit “Start at sign-in” change can start the app (`--hidden`). Starting the app preserves an existing sign-in choice and does not migrate it.
- Opens Messages from the Portal in its own window. That window loads uefnmcp.com and gets none of
  the app's commands (`src-tauri/capabilities/default.json` lists the settings window only).
- Updates itself from `https://uefnmcp.com/download/desktop/latest.json`. The update is verified
  against the public key baked in at build time (`UEFNMCP_UPDATER_PUBKEY`). A build without the key
  has no updater and hides the update row. Updates are hands off (owner, 11 Dec 2026). When UEFN is open or the client is busy, the app shows a
  60 second notice with "Wait 15 minutes" (up to four times) and "Update now", and writes
  `%LOCALAPPDATA%\uefn-mcp\update-notice.json`, which agents read as `client_status.pendingRestart`.
  Then the client saves every unsaved package, closes UEFN the normal way, the app installs, restarts
  and reopens the project. If UEFN shows its unsaved-work prompt during the close, the client answers it with Save (Enter on
  the prompt). An update never waits on the editor: if UEFN is frozen or will not close, it is closed by force after
  the save attempt. Channels: Release follows `download/desktop/latest.json` every 6 hours; Beta and
  Alpha follow `download/desktop/<channel>/latest.json` every 30 minutes.

The app reuses the native client sign-in for this Windows profile. If the app says “Not signed in
yet,” use your usual native MCP client's first hosted call to sign in in the system browser.
Presence then uses that profile's saved sign-in. The chat window uses its own Portal web session.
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

CI (`.github/workflows/desktop.yml`) signs every build (owner, 11 Dec 2026): pull requests, manual
runs and `desktop-v<version>` tags all produce the signed installer, its `.sig` and `latest.json`
with the secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (the dedicated
UEFNMCP update key). Its public half is `plugins.updater.pubkey` in `tauri.conf.json`, which CI also
bakes in as `UEFNMCP_UPDATER_PUBKEY`. A build without the private key fails; for a local unsigned
build pass `--config '{"bundle":{"createUpdaterArtifacts":false}}'`. A tag must
match the app version and point to a commit on main, fails without the key, and attaches the files to
a GitHub release. Tauri verifies the update against its baked-in key. Windows SmartScreen publisher
trust remains separate.

## Channels

The next release's number lives in `tauri.conf.json`. Every push to main that touches the app or the
client builds `<version>-alpha.<run>` and publishes it to the Alpha feed; a manual run of the workflow
on main with `channel` set publishes Alpha or Beta; a `desktop-v<version>` tag publishes the release to
Release, Beta and Alpha. `scripts/publish.mjs` puts the installer and the feeds on uefnmcp.com
(VerseIsland `uefnmcp-site`, `src/desktop-download.ts`) with the secret `UEFNMCP_DESKTOP_PUBLISH_KEY`.
Without that secret a channel build is made and kept as a workflow artifact, not published.

## Develop without Windows

`cargo test` in `src-tauri` runs anywhere. To run the window against a checkout:

```
UEFNMCP_CLIENT_DIR=/path/to/uefn-mcp cargo run
```

Presence only publishes tray state on Windows, so elsewhere the window shows "Starting".

## Not here yet

Publishing the tag's files to `uefnmcp.com/download/desktop/` (today they are attached to the GitHub
release), live view, remote control and take over.
