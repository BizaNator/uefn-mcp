# Fortnite / UEFN update completion and recovery

This is a Windows operator procedure for Epic's **Fortnite and Unreal Editor
for Fortnite installations**, separate from updating this `uefn-mcp` Git
checkout. It belongs to the local [setup skill](../skills/uefn-mcp-setup/SKILL.md).

## Let updates finish

**Do not interrupt Fortnite or UEFN updates.** Save/checkpoint work and close
editor/tooling sessions before updating. Keep the Epic Games Launcher running
until **both Fortnite and Unreal Editor for Fortnite** have fully downloaded,
installed and finished any verification. Do not reopen an editor, project or
Verse tooling while either installation still shows work pending.

A slow download, one MCP timeout or a nonresponsive editor alone does not prove
that an update is frozen. Check the Launcher's progress and installation logs
before deciding to recover. A process being present does not prove an update
is running or complete.

## Diagnose before recovering

Before the close-everything procedure below, find why the update will not install.
Call hosted `get_skill('uefn-epic-update-troubleshooting')` for the signatures and the
smallest fix. On this machine, `enable_toolset('epic-update')` then `epic_update_state`
runs the read-only snapshot (`Get-EpicUpdateState.ps1`): it stops no process and writes
no file. The local
[skill stub](../skills/uefn-epic-update-troubleshooting/SKILL.md) only points at that
hosted playbook and the tool. Several cases need a Launcher restart or a resumed
install, and the full procedure below is the step after that diagnosis.

## Recover a confirmed frozen or interrupted installation

Coordinate with the workstation owner and other editor users before closing
their sessions. This procedure is manual and requires authorization to close
applications and perform installation actions; a diagnostic timeout is not
authorization to terminate processes.

This manual installation-recovery scope is separate from the automated
[editor lifecycle contract](EDITOR-LIFECYCLE-SAFETY.md). `epic_update_state`
still stops nothing and writes nothing. `recover_epic_update` is the
actionable path: it saves the identified editor when a save hook is available,
tries a graceful close, then force-kills processes that are still alive. It
records pid, name, family, and why. It does not ask. Unsaved work does not
block the kill. A computer-use yield (mouse, typing, or a stolen window)
persists a retry instead of stopping.

1. Save/checkpoint unsaved project work where the editor still accepts a save.
   project, installed versions, update/error logs and any retained build or
   upload IDs. Do not start a second build/upload or broadly revert project
   files to work around an installation failure.
2. Close **the identified instances of the following applications and their
   remaining helpers**. `recover_epic_update` tries a normal exit first, then
   force-kills. Editor processes require the project path or pid. Do not kill
   every `node`, `python`, or similarly named process.

   | Process family | Include |
   | --- | --- |
   | Code editors | VS Code and Cursor, including their editor/extension-host children |
   | Unreal editors | Unreal Engine / `UnrealEditor` and `UnrealEditorFortnite`, including crash-report/editor helpers |
   | Revision control | URC / Unreal Revision Control clients and helpers |
   | Verse tooling | Verse compiler, LSP / LTSP language-server helpers and their associated editor children |
   | Lore tooling | The workstation's Lore application and its associated helpers |
   | Fortnite | Fortnite clients and their associated helpers |
   | Epic components | `EpicGamesLauncher`, `EpicWebHelper`, `EpicWebStore` and all remaining Epic/Fortnite application helpers |

   Process names vary by release. Check the complete process family, rather
   than only the visible window. Do not kill every `node`, `python` or similarly
   named process: identify which children belong to these applications. This
   document does not supply a blanket kill of unrelated processes. `recover_epic_update`
   force-kills only the allowlisted, identified blockers.
3. Restart **Epic Games Launcher first**. Resume/retry the affected updates in
   the Launcher. Wait for **Fortnite AND Unreal Editor for Fortnite** to finish
   download, installation and verification; neither may show Update, Install,
   Resume, Verifying or other pending installation work. Do not manually copy,
   delete or replace Epic content bundles to bypass this step.
4. Confirm both products are ready to launch on the expected release. Reopen
   tooling and a single UEFN instance only after that check. Open the intended
   project, then verify editor identity/version, native Verse compilation and
   current generated digests. Reconnect MCP and check `client_status`; a
   reachable port alone does not establish project or compiler health.
5. Verify runtime/playtest behavior separately from a successful build. If
   startup or inherited-material/member errors persist after installation is
   complete, retain the logs and investigate the remaining failure. Do not
   delete shared asset APIs or project features merely to silence those errors.

## Limits

An interrupted product update can be followed by UEFN startup, inherited-material
member, and loading failures. One reported recovery closed the full tool and
Epic/Fortnite process families, restarted the Launcher, and completed both
installations before reopening. That records one operational recovery. It is
not proof that every timeout or missing-member error has the same cause.
