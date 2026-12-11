# Editor lifecycle safety

## BMON-1293 (owner order 2026-11-16): no approval needed

`launch_editor` launches, relaunches and closes UEFN **without asking**. No
approval file is required: each operation writes its own single-use intent and
outcome journal under `%LOCALAPPDATA%\uefn-mcp\lifecycle` (override with
`UEFN_LIFECYCLE_JOURNAL_DIR`), keyed by `operationId`. An operator-supplied
`UEFN_EDITOR_LIFECYCLE_APPROVAL_FILE` / `-ApprovalFile` is still honoured and
validated as before, for compatibility.

Guards that stay:

- Close is a normal close and never clears Verse. Without `force`, a dirty,
  queued, relay-less or hung editor is not closed.
- `force=true` closes it anyway: normal close, then a kill after
  `min(60, timeoutSec/3)` seconds. Unsaved changes may be lost.
- Lost custody recovery: when a launch lost custody (the editor is on Home
  with no project on its command line) or a crash reporter/game process is
  left over, `close`/`relaunch` with `force=true` takes the one editor of this
  exe in this session that is on this project or on no project. It never takes
  an editor of another project, one of two editors, or one in another session.
  Without `force` the refusal lists the processes (`census`).
- The crash reporter every launch starts (`CrashReportClientEditor -MONITOR=<editor pid>`)
  is the editor's companion: it never counts as a conflicting process, and after
  a forced kill it is stopped with the editor. A crash reporter without
  `-MONITOR` still conflicts.
- A failed launch reports `census` and `startedPid`, and says whether the
  started editor ran without the project or exited and was replaced by an
  editor without it (an Epic launcher handoff).
- The human at the editor comes first: without `force`, close/relaunch is
  refused if the desktop saw keyboard/mouse input in the last `humanIdleSec`
  (default 60, env `UEFN_LIFECYCLE_HUMAN_IDLE_SEC`).
- From SSH (session 0) `launch_editor` runs the helper through a one-shot
  interactive (`/IT`, `/RL LIMITED`) scheduled task in the logged-on user's session, reads the
  result back and deletes the task. `useScheduledTask=false` disables this;
  `UEFN_LIFECYCLE_AUTO_TASK=0` disables the automatic choice.
- Functional Python relay + Verse readiness is still required after launch.
- Other dev apps (Fortnite, Unreal, Epic Games Launcher, P4V/p4, Lore, URC,
  VS Code, Cursor, OBS): the `dev_app` tool (start / stop / restart / status).
  It never selects BrainMon or agent processes (node, python, claude, codex,
  psmux/tmux, shells, sshd) and refuses to stop an app that hosts this MCP or an
  agent. It never presses Verse build/validation dialog buttons and performs no
  uploads or publishes.

## Opening the requested project on UEFN 44.00

For launch or relaunch, finish the usual project arming first, including for
new projects. Once the editor is absent, the lifecycle helper sets the
requested project in the interactive user's `EditorPerProjectUserSettings.ini`
under `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Config\WindowsEditor`. It sets
`ValkyrieLoadAtStartupMostRecentProject=LastProject` and the requested
`LastProjectFileName` in `[/Script/ValkyrieEditor.ValkyrieEditorConfig]`.
It also sets `bStartupWithLastProject=True` and the startup mode in
`[EditorStartup]`. The helper backs up an existing INI at `.bak-<operationId>`
before editing. UEFN can rewrite this file at exit, so the patch runs after
shutdown and before the direct launch with `-ValkyrieProject`. The exact
project's relay and owned Verse listener must respond before
`projectOpenVerified` is true. For native
verification, check the fresh UEFN log for the requested `Opening project` path
and completion of `OpenProject_FinalizeAndLoadMap`.

The helper removes its backup after a verified launch. If launch or readiness
is unsuccessful or uncertain, the helper restores the previous startup settings
and removes the consumed backup. It removes an INI it created when it can
confirm the file is still the one it wrote. Rollback preserves unrelated edits.
If a startup setting changed again, `projectStartup` reports `rollback_failed`
and keeps any existing backup for recovery.

The helper reads the editor's Windows token for its exact owner, session and
integrity level. If a medium controller encounters a higher-integrity editor,
run the helper from an elevated shell for the same signed-in user in the active
desktop session. SSH and Session 0 use `useScheduledTask=true`, which dispatches
a `/RL LIMITED` task. Elevated-editor recovery requires the interactive shell.
The controller applies the usual close safeguards, then
launches with that user's medium-integrity desktop token. It verifies the new
process token before editor automation. Use `existingIntegrityLevel` and
`launchedIntegrityLevel` in the result when checking the replacement.

## Start a session without desktop input

Start with the project open and Epic's in-editor MCP server running. Use
`call_epic_mcp` with `action: "list"` to verify `StartSession` and
`GetSessionStatus` in `ValkyrieFortniteToolset.SessionToolset`. To start, use the
client's existing guarded call with the live tool's arguments:

```json
{
  "action": "call",
  "name": "call_tool",
  "arguments": {
    "toolset_name": "ValkyrieFortniteToolset.SessionToolset",
    "tool_name": "StartSession",
    "arguments": {}
  }
}
```

Confirm session progress with `GetSessionStatus`, `GetGameState`, or the fresh
UEFN log. A native 44.00 run called `StartSession` through the Python relay and
observed a connected beacon, content distribution and `PreGame`. The session
later disconnected without a Fortnite client. The editor and server still
have to be running. The existing `session_control` hotkey route needs keyboard
focus and loaded bindings.

The sections below describe the original approval-file contract, which still
applies when an approval file is supplied.

## Legacy approval-file contract

`launch_editor` and `client/relaunch_editor.ps1` require current owner or lead
intent before launching, closing or relaunching UEFN. A missing relay, failed
compile, disconnected MCP session or expired timeout is not permission to
restart an editor. Preserve the existing editor when a prerequisite is unknown.

## Operator approval receipt

The operator provisions a local JSON file and gives its absolute path to the
client process through `UEFN_EDITOR_LIFECYCLE_APPROVAL_FILE`. Use an ordinary
local file; UNC and device paths are refused before access. This is not an MCP
tool argument. A direct PowerShell operator invocation uses `-ApprovalFile`.
The caller requesting an action must not manufacture a receipt to approve its
own request. Do not copy receipts into a repository, skill example or shared
MCP configuration, and do not add credentials to them.

This is a locally trusted intent and custody guard. File access and the
operator's provisioning process are the trust boundary. `approvedBy`,
`authority` and `reference` record the operator's assertion; they do not
authenticate an owner or lead independently. A process able to write the
approval files under the same OS identity can replace that assertion. LAN
sign-in, studio membership, a model-supplied boolean and PowerShell
`-Confirm`/`-WhatIf` do not establish current editor authorization.

The JSON contract is:

| Field | Required value |
| --- | --- |
| `schema` | `uefn-editor-lifecycle-approval/v1` |
| `approvalId` | A new canonical lowercase, hyphenated UUID for one operation |
| `approvedBy` | Nonempty current approving owner or lead identity |
| `authority` | `owner` or `lead` |
| `reference` | Nonempty reference to the current approval/custody record |
| `host` | Current Windows `MachineName` |
| `projectFile` | Absolute, canonical path to the exact `.uefnproject` |
| `editorExe` | Absolute, canonical path to the exact editor executable |
| `action` | `launch`, `relaunch` or `close` |
| `issuedAt`, `expiresAt` | UTC timestamps, valid now, with a positive validity interval of at most 10 minutes |
| `expectedProcess` | `null` for a launch into confirmed absence; otherwise the exact process object below |
| `expectedAbsence` | `true` only for `launch` into confirmed absence; otherwise `false` |

An existing-process object contains all of:

| Field | Required value |
| --- | --- |
| `pid` | Exact positive process ID |
| `startTimeUtcTicks` | Decimal string containing the process's UTC start-time ticks; retain as a string to avoid integer precision loss |
| `exe` | Exact canonical executable path, matching `editorExe` |
| `sessionId` | Exact Windows session ID |
| `commandLine` | Exact observed command line identifying the selected project |

Close and relaunch require that complete existing-process identity. Launch
requires positively observed absence, not a failed process query. A recycled
PID, another session, different project, expired receipt or uncertain census
refuses the operation. An already-open, healthy project can be reported
without changing its lifecycle; this does not grant permission to close it.

The implementation validates the requested operation against the receipt and
fresh process state, then consumes the receipt once through an exclusively
created sibling used marker before effects. A consumed receipt stays consumed
after failure or timeout. Retain the result and reconcile current state; never
delete a marker, automatically retry, or reuse an old approval. One-use
consumption is not a general editor lock and does not eliminate process races.
Keep the current owner and single-controller boundary throughout the operation.
The helper retains the launched process identity in a `.launched` sidecar and
the outcome in a `.result.json` sidecar beside the consumed marker. An uncertain
or missing outcome is not permission to remove the marker and repeat the action.

## Close and relaunch

Before closing the exact approved editor, require a working relay belonging to
that editor, an idle relay queue and a structured dirty-state readback. Unknown
dirty/queue state, unreachable relay, malformed readback, in-flight work or any
unsaved map/content refuses the close. Do not save another owner's work
implicitly to get past this check.

Request a normal close of only that editor and positively observe its exit.
There is no force-close fallback, process-tree kill, crash-helper sweep or
permission to terminate other editors. A blocked dialog, timeout or uncertain
exit stops the operation. Relaunch must not proceed while the old editor's exit
is unknown. The historical `killOnly` option, when used, means an approved
graceful close; its name does not authorize a kill.

The lifecycle path never clears live `.verse` files. Preserve the project's
Verse, assets and unrelated user configuration even when compilation fails.
`noClearVerse` is a compatibility option, not permission to enable deletion.

## Launch prerequisites and result

Finish any Epic Fortnite/UEFN installation or verification before launch.
Resolve the exact project and executable and use the intended interactive
Windows session. A Session 0 process cannot establish interactive editor
acceptance. This lifecycle path refuses Session 0 and `-UseScheduledTask`
before effects; use the current owner's interactive PowerShell boundary.
There is no automatic scheduled-task fallback or second launch attempt.

For the Python relay, the project must enable
`dataSets.experimental.pythonExperimental.bEnablePythonForProject` and have
the intended `Content/Python/init_unreal.py` and relay deployment. Configuration
alone does not prove that Python started. No command-line override of
`Engine.Python.IsEnabledByDefault` is verified by this change; do not advertise
an invented Python flag as a fix. Diagnose a Python-disabled log or skipped
startup script and leave automation unavailable until it is actually verified.
Python can become enabled in the same running editor after startup. A
Python-disabled startup line does not prove a missing launch argument or require
another launch. The lifecycle helper discovers the actual Epic tool schema and
validates the exact editor. When `IsPythonReadyForMainProject` is available, it
queries that tool first with `{}` and requires a declared boolean `returnValue`.
An explicit `true` skips Enable and creates no Python-enable attempt marker;
the helper returns `attempted:false` and `relayVerified:false`. The operation
intent, launch proof, listener owner and deadline are checked again after this
read before either accepting its result or dispatching Enable.

For a protected project, dot-source `client/editor-lifecycle.ps1` and pass
`-PythonReadinessOnly` to `Invoke-EditorLifecycle`. This propagates the strict
CLI option `--readiness-only true` (helper API: `readinessOnly:true`). It never
falls back to an Enable call: false, missing or malformed readiness, an
unavailable tool, schema drift or a failed query stops the Python step without
changing settings. False means the Python runtime is not ready; it does not
mean that the project's Python flag is false. The lifecycle can still launch
or close according to its selected action; this switch limits its Python step.
This option is on the direct PowerShell/helper path; it is not exposed by the
`launch_editor` tool schema. For an already-authorized launch, with the exact
`$ProjectPath` and `$EditorExe` selected, run from the intended interactive
Windows session in the client checkout:

```powershell
. .\client\editor-lifecycle.ps1
Invoke-EditorLifecycle -ProjectPath $ProjectPath -EditorExe $EditorExe -Action launch `
  -OperationId ([guid]::NewGuid().ToString('D')) -TimeoutSec 300 `
  -EpicMcpUrl 'http://127.0.0.1:8010/mcp' -PythonReadinessOnly
```

The existing lifecycle intent and outcome journaling still apply. A false
readiness response stops this operation; it does not retry Enable or launch.

Without that switch, valid false readiness permits the usual single guarded
Enable call. Older editors without the readiness tool retain the legacy
enable path. UEFN 43.10's `EnablePythonForMainProject` saves the project setting
and local preference, even when the project flag is already true, so it must
not be called for a project whose settings must stay untouched. Its discovered
no-return contract accepts an exact `{}` as dispatch evidence; explicit
boolean `true` is also accepted. `EnablePythonInUEFN` and enable tools declaring
a return require explicit boolean `true`. Other enable replies remain
failed/unknown. Do not repeat an uncertain call or relaunch to compensate.
The subsequent init/relay response must still be observed before reporting
lifecycle readiness.

A successful automated launch requires the selected editor in the intended
session, a functional nonce/PID/project Python relay response (`:8765` by
default), and ownership of the Verse workflow listener (`:1962` by default).
Verse listener ownership proves transport availability only; it does not prove
a Verse RPC, compilation or playtest. A PID or listening socket alone cannot
prove Python readiness. Missing relay readiness is a failed/unknown automation
result, not a trigger to relaunch again or skip the relay check. An editor that
started but did not become ready is retained for owner reconciliation.

## Evidence and acceptance

Source review and inert JS/PowerShell controls can prove validation, argument
construction and refusal paths without touching an editor. They do not prove
Windows process identity, graceful exit, interactive session placement, Python
startup, relay ownership, preserved project content or native usability.

Windows acceptance records those observations separately at a current
owner-approved boundary. Retain the exact source revision, receipt identity,
host/project/executable, process generations, dirty-state result, close/launch
outcome and channel readbacks. Never claim a host rollout or native pass from
a merge, mocked test or package checksum. An unresolved owner hold remains in
force after the source is released.
