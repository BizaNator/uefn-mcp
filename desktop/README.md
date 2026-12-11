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

Ordinary PR and manual builds run without signing credentials. The protected stable tag
workflow signs the release and verifies the exact installer against the configured update public
key before publishing it. Preview channels need their own signed installer and feed. A Tauri
signature authenticates the updater artifact and leaves Windows publisher verification separate.

## Channels

Release, Beta and Alpha use separate HTTPS feeds on uefnmcp.com. A channel's publication
writes its signed installer before switching its own feed. Preview subscribers can also
receive a newer Beta or Release build through that build's own feed. `scripts/publish.mjs` is the
publisher client and requires the hosted publication integration and its scoped credential.
The protected stable tag attaches the signed installer and feed to GitHub Releases without
changing the Node client's latest release. Preview feeds remain inactive until approved delivery.

## Develop without Windows

`cargo test` in `src-tauri` runs anywhere. To run the window against a checkout:

```
UEFNMCP_CLIENT_DIR=/path/to/uefn-mcp cargo run
```

Presence only publishes tray state on Windows, so elsewhere the window shows "Starting".

## Not here yet

Publishing the tag's files to `uefnmcp.com/download/desktop/` (today they are attached to the GitHub
release), live view, remote control and take over.

## Taking over from the PowerShell install

The app replaces the background client the PowerShell install starts at sign-in. When the app's
client starts and the one-client lock is held by that older client (`node ...\uefn-mcp\scripts\presence.mjs`
of the same user), it stops that exact process and takes the lock, and an existing
`UEFN-MCP-Presence` sign-in entry is pointed at the app (`--hidden`). An entry the owner removed
stays removed. Any other lock holder is left alone and the window says it is waiting.
`takeOverInstalledClient` in `scripts/presence-child.mjs`. First seen missing on a real PC, 11 Dec 2026.
