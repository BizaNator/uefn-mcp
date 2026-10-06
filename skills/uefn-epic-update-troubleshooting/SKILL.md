---
name: uefn-epic-update-troubleshooting
description: Find out why a Fortnite / UEFN update will not install on a Windows box, from the Epic logs, before closing or reinstalling anything. Use when the Epic Games Launcher says Fortnite or UEFN "is still running", an update fails or loops, the launcher shows an IS-xx alert code (IS-EO-ih_early_exit and similar), or UEFN will not update while Fortnite looks fine. Read-only diagnosis plus the fix for each known failure. The close-everything procedure lives in docs/UEFN-EPIC-UPDATE-RECOVERY.md.
---

# Fortnite / UEFN update troubleshooting

[docs/UEFN-EPIC-UPDATE-RECOVERY.md](../../docs/UEFN-EPIC-UPDATE-RECOVERY.md) is the general procedure:
close the tool and Epic process families, restart the launcher, and let both installs finish. This
skill is the step before that. It finds the actual reason from the logs, which is usually not what
the launcher's message says, and maps it to the smallest fix.

The rule that saves the most time: **the launcher's message names a symptom, not the cause.**
"Fortnite is still running" usually turns out to be the launcher's own pending self-update.
`IS-EO-ih_early_exit` turns out to be a build-verification failure written in a different log.

## 1. Snapshot the state (read-only)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File skills\uefn-epic-update-troubleshooting\scripts\Get-EpicUpdateState.ps1
# from an SSH / session-0 shell, point it at the desktop user's profile:
powershell -NoProfile -File Get-EpicUpdateState.ps1 -UserProfile C:\Users\<desktop-user>
```

It stops nothing and writes nothing. It prints processes, launcher self-update state, installed and
pending install records, recent launcher alerts, the newest install-helper verification result, and
free disk. Lines starting `->` are the script's reading of what it found.

Where the evidence lives, if you are reading by hand:

| What | Path |
| --- | --- |
| Launcher log (current session) | `%LOCALAPPDATA%\EpicGamesLauncher\Saved\Logs\EpicGamesLauncher.log` |
| Install-helper logs (where the patcher's errors are) | `%LOCALAPPDATA%\Epic Games\Epic Online Services\InstallHelper\Logs\UE-*.log` |
| EOS self-install helper logs | `C:\ProgramData\Epic\EpicOnlineServices\InstallHelper\Logs\` |
| Launcher self-update | `C:\ProgramData\Epic\EpicGamesLauncher\Data\Launcher.manifest` vs `LauncherUpdate.manifest` |
| Installed / interrupted install records | `...\Data\Manifests\*.item` / `...\Data\Manifests\Pending\*.item` |
| Per-install manifests and staging | `<install dir>\.egstore\` (`bps\` = staged chunks, `Pending\`) |

App names you will see in records and logs: `Fortnite` (`fn:4fe75bbc5a674f4f9b356b5c90567da5`) is the
main app. `Fortnite_Studio` (`fn:1e8bda5cfbb641b9a9aea8bd62285f73`) is **UEFN, installed into the
Fortnite folder as a follower of `Fortnite`.** UEFN never updates on its own: the Fortnite install
has to complete first.

## 2. Check for processes by executable path

Match on `ExecutablePath`, never on command line. A `CommandLine -match 'Fortnite'` filter also
matches the shell running the query, because the word is in its own command, and you get false
"still running" hits. The snapshot script already does this.

`UnrealEditorFortnite-Win64-Shipping`, `FortniteClient-*`, `FortniteLauncher` and
`CrashReportClientEditor` block an update while they run. `EpicGamesLauncher`, `EpicWebHelper`,
`EpicOnlineServices*` and `EOSOverlayRenderer` are the launcher itself and are expected.

## 3. Match the signature

### A. "Fortnite / UEFN is still running", but nothing is

| Evidence | |
| --- | --- |
| Processes | no Fortnite/UEFN binaries from step 2 |
| `LauncherUpdate.manifest` | newer than `Launcher.manifest` |
| launcher log | `LogSelfUpdateService: Already staged and ready.` repeating every few hours, and/or `ResumeActiveInstallation: User actions are currently blocked` |
| launcher process | started days ago |

The launcher has downloaded an update to itself and will not install any app until it restarts.
**Fix:** fully exit it from the tray icon (Exit, not just closing the window) and start it again.
The log should then show `LogSelfUpdateService: Installer complete. Success:1` and the app installs
queue. No repair or reinstall needed.

### B. Launcher alert `IS-EO-ih_early_exit`; the update fails and keeps retrying

| Evidence | |
| --- | --- |
| launcher log | `HandleTaskComplete: ... AlertCode=[IS-EO-ih_early_exit]`, `TaskError: 'ih_early_exit'` |
| newest `UE-*.log` in the install-helper folder | `EBuildPatchInstallError::BuildVerifyFail BV02` (or `BV05`) and a list of `File verification failed on: <path> (cause = N)` |

The install helper finished writing the update, then failed verification on the listed files.
`ih_early_exit` is just how the launcher reports that. Group the failed paths by folder, then check
whether they exist on disk. Seen so far: one folder's worth of files deleted by a previous failed
attempt. A run that did "backup and stage relocation", failed verification and then ran its
"Deleting staging area" cleanup removed every `plugInfo.json` under
`FortniteGame\Binaries\ThirdParty\USD\UsdResources\Win64\X64\plugins\`. The next attempts treated those
files as unchanged, so they never fetched them, and failed verify on them each time.

**Fix:** retry once. The patcher has a repair pass: after a failed verify it logs
`Requiring <N> files`, re-downloads just those, and completes. That is what finished the update in
the case above. If the same `BV0x` repeats with the same file list, run **Library → Fortnite → ⋯ →
Manage → Verify** and let it finish. Do not hand-copy, hand-edit or delete files under the install
folder to get past it: the recovery doc's rule. The files may look reconstructable (the Arm64 twin
of each USD file differs only in its DLL path), but the patcher fetches the real ones for a few KB.

### C. UEFN will not update: `Cannot continue, could not get installed version for including the main app ... Fortnite`

| Evidence | |
| --- | --- |
| launcher log | `CreateInstallRequest: Cannot continue, could not get installed version for including the main app fn:...:Fortnite` then `unable to create Install Task for [...:Fortnite_Studio]`, repeating |
| install records | `Fortnite_Studio` in `Data\Manifests`, but **no** `Fortnite` record there; the `Fortnite` record sits in `Data\Manifests\Pending\` with `bIsIncompleteInstall: true`, possibly weeks old |
| install folder | a `$movedMarker` file whose time matches when the main install stopped |

An earlier Fortnite install or update was interrupted and never resumed, so the follower (UEFN) has
nothing to attach to. **Fix:** resume the main Fortnite install: Library → Fortnite → Resume/Install.
On a box you are driving remotely, the launcher's own link does the same thing, but it has to open
in the **logged-on user's session**, not an SSH/session-0 shell (use a one-off Interactive scheduled
task run as that user):

```
com.epicgames.launcher://apps/fn%3A4fe75bbc5a674f4f9b356b5c90567da5%3AFortnite?action=install&silent=true
```

The log should then show `AppInstallUriHandler: Dispatching install`,
`Queued install for the fn:...:Fortnite`, and `Fortnite_Studio` queued behind it with no
`Cannot continue`. Free disk often jumps once it starts, as the stale `.egstore\bps` staging is dropped.

**Find what interrupted it.** Compare the Pending record's and `$movedMarker`'s time with scheduled
tasks. A daily or watchdog task that force-restarts UEFN (`-Force`, `taskkill`) at a fixed hour
will kill an update that is mid-install, and it will do it again on the next update.

## 4. After any fix

1. Watch for `HandleTaskComplete: AppId [...:Fortnite] AlertCode=[ok]` and then the same for
   `Fortnite_Studio`. Both must finish. The UEFN record version in `Data\Manifests` should then
   match the Fortnite one.
2. Only then reopen tooling and UEFN, then follow step 4 of the
   [recovery doc](../../docs/UEFN-EPIC-UPDATE-RECOVERY.md) (editor version, Verse build, digests,
   `client_status`).

## Provenance

All three signatures were seen on 2026-10-06 on two workstations during the v42.30 rollout:

- **A** on both boxes. Each launcher had been running for days with a self-update staged; restarting
  the launcher was all it took.
- **B** on the first box right after the launcher restart: 51 USD `plugInfo.json` files missing,
  verify failing in a loop for ~2 hours. A later attempt's repair pass re-downloaded them and both
  installs completed.
- **C** on the second box. The main Fortnite install had been stuck in Pending since 2026-08-28
  05:00, the exact minute of a daily scheduled UEFN force-restart. UEFN sat on 42.00 for five weeks.
  Dispatching the Fortnite install through the launcher link queued it.
