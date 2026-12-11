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
  has no updater and hides the update row. Manual and automatic installation both wait for the owned presence process to confirm that UEFN is closed and its work has drained.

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

CI (`.github/workflows/desktop.yml`) builds an unsigned installer on every pull request that touches
the app. A `desktop-v<version>` tag builds the signed installer and `latest.json`; it needs the
approved `desktop-release` environment with `TAURI_SIGNING_PRIVATE_KEY`, an optional
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and the `UEFNMCP_UPDATER_PUBKEY` variable.
The tag must be protected and point to a commit on main. Pull requests and manual CI builds produce
unsigned artifacts without signing credentials. Tauri verifies the update artifact against its
baked-in key. Windows SmartScreen publisher trust remains separate.

## Develop without Windows

`cargo test` in `src-tauri` runs anywhere. To run the window against a checkout:

```
UEFNMCP_CLIENT_DIR=/path/to/uefn-mcp cargo run
```

Presence only publishes tray state on Windows, so elsewhere the window shows "Starting".

## Not here yet

Publishing the tag's files to `uefnmcp.com/download/desktop/` (today they are attached to the GitHub
release), live view, remote control and take over.
