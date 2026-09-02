# uefn-mcp canonical installer — design

**Date:** 2026-07-30
**Author:** verse-eros (EROS)
**Status:** approved, ready for implementation plan

## Problem

`git pull uefn-mcp` does not currently get you a working automation stack. `client/setup.ps1`
exists and is close, but it is **internally inconsistent**, and the inconsistency fails
silently.

The stack has three moving parts:

| Part | Port | Lifetime |
|---|---|---|
| `uefn_pyrelay.py` — in-editor relay, game-thread `unreal` API | 8765 | owned by the UEFN process; dies and re-arms with the editor |
| `uefn_cu_bridge.py` — Computer-Use desktop bridge, pyautogui | 8766 | detached `pythonw`; outlives the editor |
| `init_unreal.py` — auto-arm hook, run by UEFN on Python startup | — | `<Project>\Content\Python\` |

`setup.ps1` deploys the first two to a machine-wide `$PipelineRoot` (step 5) and the third
into `<Project>\Content\Python\` (step 6). It **never** sets `UEFN_PYRELAY` or
`UEFN_CU_BRIDGE` — verified by grep, there is no `setx` and no
`[Environment]::SetEnvironmentVariable` anywhere in the file. So the installed hook falls
through to its hardcoded default:

```python
_relay = os.environ.get("UEFN_PYRELAY", r"A:\BrainDeadPipeline\uefn_pyrelay.py")
```

**The installer writes to one path and the hook reads from another.** It works on the
current box only because `$PipelineRoot` happens to equal `A:\BrainDeadPipeline`. Install
against any other root and the hook points at files that were never written there.

Two failure modes observed on EROS on 2026-07-30:

1. **`A:` is session-scoped.** From inside the editor,
   `os.path.exists("A:\\BrainDeadPipeline")` is `True`. From any agent shell (Git-Bash or
   PowerShell) it is `False`, and `A:` appears in neither `net use`, `HKCU:\Network`, nor
   `Win32_LogicalDisk` — while `B:`/`H:`/`R:`/`S:`/`V:` all do. It is a `subst`-style
   mapping owned by the interactive desktop session. Consequence: agents cannot read or
   edit the scripts driving their own bridge.

2. **Arm failure is silent.** When the relay path did not resolve, the in-project fallback
   (`Content/Python/uefn_pyrelay.py`) did not exist either, and the `try/except` printed
   only on *exception*, never on not-found. `:8765` was simply dead with nothing in the
   editor log to say why.

## Goal

`git pull` → one command → a project whose next editor launch arms the full stack, and a
second command that proves it did or names the exact fault.

## Design

### 1. `client/setup.ps1` — make it self-consistent

Deploy **all three** scripts into `<Project>\Content\Python\`, not just `init_unreal.py`.
The project becomes self-contained: it carries everything needed to arm itself, and the
scripts are visible to agent tooling.

`-PipelineRoot` keeps its existing job (watchdog + log destination) and gains a new
`-SharedScripts` switch that *additionally* drops the relay and bridge there, for anyone
who wants a fleet-shared copy. The hardcoded `A:\BrainDeadPipeline` stops being
load-bearing — resolution happens through the search order below, so there is no longer a
path the installer writes but the hook does not read.

Preserve what already works: `SupportsShouldProcess`/`-WhatIf`, idempotent re-runs, the
`.uefnproject` backup before editing `bEnablePythonForProject`, `-SkipNpm`, `-SkipTask`.

### 2. `client/init_unreal.py` — canonical again

The copy in `Template_CharacterCamerasAndNPCs\Content\Python\` is currently **ahead** of
`client/init_unreal.py`; it was hand-patched on 2026-07-30. Fold those three changes back
into `client/` so that tree is the single source of truth, then let `setup.ps1` redeploy from it.

1. **Search order** for both scripts: `env override → in-project → pipeline root`.
   In-project sits ahead of the shared root so a project is self-sufficient by default,
   while `UEFN_PYRELAY`/`UEFN_CU_BRIDGE` still let a shared install win.
2. **Log which path armed**, and warn loudly when none did — this is the specific
   regression being fixed. Not-found must never be indistinguishable from success.
3. **`_find_pythonw()` from `USERPROFILE`.** The hardcoded
   `C:\Users\Home\miniconda3\pythonw.exe` never matched on this box (profile is
   `C:\Users\Biza`) and fell through to the WindowsApps interpreter by luck. Note it does
   resolve to the real PythonSoftwareFoundation 3.12 package, not the Store alias stub.

### 3. `client/doctor.ps1` — new

One line per check, non-zero exit on any fault:

- `.uefnproject` located under the given project root
- `bEnablePythonForProject` is enabled
- all three scripts present in `<Project>\Content\Python\`
- `:8765` is listening **and owned by an `UnrealEditorFortnite` PID**
- `:8766` is listening **and owned by a `pythonw` PID**
- last `init_unreal:` line from the newest editor log, echoed verbatim
- pipeline root reachability, explicitly flagged when it is visible to the editor but not
  to the shell — the `A:` trap

Port *ownership* matters, not just that something is listening. A port answering from the
wrong process is exactly the class of false-green that made `get_build_status` report
success against an editor that had never compiled the project.

### 4. `package.json`

```json
"setup":  "powershell -NoProfile -ExecutionPolicy Bypass -File client/setup.ps1",
"doctor": "powershell -NoProfile -ExecutionPolicy Bypass -File client/doctor.ps1"
```

Discoverable from the repo you just pulled. No `postinstall` hook — installing into a
project requires a project path that `npm install` cannot know, and silently writing into
a UEFN tree as a side effect of dependency installation would be wrong.

### 5. Docs

Update `client/SETUP.md` and the `client/README.md` quick start to match. Record the
session-scoped-drive finding so the next person does not re-derive it.

## Error handling

This is the substance of the change, not a footnote. Every path that currently skips
silently gets a named failure naming the file, port, or PID involved. The bar: a broken
install must be diagnosable from one `npm run doctor` without reading editor logs.

## Testing

The live EROS box is the rig — the stack is currently up, so it can be verified against
truth rather than assumption.

1. `npm run doctor` against `Template_CharacterCamerasAndNPCs` reports all-green while the
   stack is confirmed running (`:8765` → `UnrealEditorFortnite-Win64-Shipping` PID 88720,
   `:8766` → `pythonw3.12` PID 113012 at time of writing).
2. `npm run setup -- -ProjectPath <CCA> -WhatIf` shows no destructive surprises.
3. Real `setup` run, then `doctor` again — still green.
4. Next editor bounce logs `init_unreal: relay armed from ...Content\Python\uefn_pyrelay.py`.
5. Negative test: temporarily rename the in-project relay, confirm `doctor` fails with a
   named fault instead of reporting green.

Test 5 is the one that matters. The bug being fixed is a false green.

## Out of scope

Watchdog behavior, an adopt-all/fleet mode, and the MCP server's own tool surface.

## Prior art — VerseIsland compile brokers (verse-cortex, 2026-07-30)

`verse-cortex` hit the identical class of bug building the compile brokers and confirmed
the diagnosis. Their answers change several decisions above; folded in here rather than
left as an open question.

**Never a drive letter.** Their worker has no path default that can "work by coincidence":
`client/provision_worker.cmd` writes a gitignored `worker.env`, generates a `run_worker.cmd`
that loads it, and `compile_worker.py` reads only those values. For anything that must be
reachable from both the editor and an agent shell, use a UNC path or a real local path —
they standardized on `C:\UEFN\VIC`. **This supersedes keeping `A:\BrainDeadPipeline` as
even a last-resort fallback**: §1's search order keeps the shared-root tier, but the
shipped default must be a real local path, not a mapped letter.

**Why `A:` behaves the way it does.** It lives in the interactive console-session logon
token. A plain `ssh` logon token does not carry it, so `A:\...` is "path not found" from an
agent shell while `os.path.exists()` is `True` inside the editor. Their worker only works
because it runs in the console session, via a scheduled task registered with
`schtasks /it /ru <user>` — the same trick required to launch any GUI app from SSH.
**The detection rule: a path whose existence DISAGREES between the editor and an agent
shell is the giveaway. Always test both contexts, never one.**

**Two neighbours that present as something other than an error:**

- **Session-0 means no GPU.** An editor running as a session-0 service returns compile
  PASS without really compiling — a rubber stamp. Implausibly clean verdicts should
  trigger a check of which session the editor is in.
- **Gate-directory mismatch presents as a silent hang, not a failure.** Their guidance:
  extend "log which path armed" to **log the path BOTH sides resolved**, so a mismatch is
  visible in one line.

**Verdict source rule — never trust the RPC.** Both `compile_project`'s reply and
`get_build_status.errorCount` are **advisory** and can carry the *previous* build's
numbers; it returned `ok=False` on a genuine success for them. The build **log** is the
sole source of truth (their PR #468). Independently confirmed on EROS the same day:
`get_build_status` reported `success / 0 errors` while reading
`UnrealEditorFortnite.log`, which belonged to a different editor instance that had never
compiled the project — the real result was in `_2.log`. Same false-green, two different
routes to it.

**Error regex.** The real log emits a **four**-number span, `(4,9, 4,23)`, in both `):`
and `) :` spacings. A two-number regex silently never matches, so a fix-loop gets zero
detail while looking healthy. Test regexes against verbatim log lines, never a guessed
format.

**Premature reads.** Reading a verdict before UEFN finishes its file scan and build
returns the previous build's state. Allow generous trigger-to-read waits.

### Consequent additions to `doctor.ps1` (§3)

- report **which session** the editor process is running in (session 0 ⇒ flag it)
- for every configured path, report whether it resolves **from this context**, and where
  possible whether it also resolves from the editor's — disagreement is the fault, not
  absence
- a **canary compile**: gate "healthy" on a known-bad + known-good pair, never on "the
  process is running". Port ownership plus a canary is the difference between "something
  is listening" and "the thing actually works".

## The canary — authoritative health check (vi-lead, 2026-07-30)

`vi-lead` (islandcrew lead, owns the compile-JOB half of the broker) pushed back on
`doctor.ps1` as designed, and the pushback is correct: **it tests arm-ness, not
function.** Their failure mode is an editor/worker gate-directory mismatch where the
editor watches one `_gate` dir and the worker writes to another. Nothing errors, the port
is open, the process is alive, the job hangs to timeout with nothing in any log. It
survives every liveness check, because every component genuinely *is* alive.

Their framing: `editor-open ≠ worker-registered ≠ bridge-up` are three layers that fail
independently, and every port/PID check they wrote confirmed the wrong layer.

### The pattern to build

Periodically feed the stack a **deliberately bogus module** — source whose *correct*
answer is a compile FAILURE:

- returns FAIL → **honest**, it really is compiling, clear it
- returns PASS → **rubber stamp**, it is not actually compiling → quarantine, no real
  work until it re-passes

This catches the whole silent class at once — wedged editor, unresolved path, session-0
with no GPU, stale relay — without enumerating causes, because it verifies the **output**
rather than the plumbing.

**`doctor.ps1` and the canary are both built; only the canary is authoritative.** Doctor
tells you a port is owned by the right PID. The canary tells you the thing behind that
port still does its job.

**Gate on a positive pass, never on absence-of-failure.** A relay that silently never
armed produces no errors, and "no errors" reads as green. §2's loud-warn-when-nothing-
armed is the right instinct; the canary takes it further by making the armed path prove
itself.

**Critical caution from `verse-cortex`:** the known-good half of the canary must prove it
compiled **our** project, not merely that a SUCCESS line exists somewhere — otherwise the
canary is vulnerable to the very bug it is checking for. Use the `VerseProject/<name>`
digest-path tell.

### Canary interface — pinned by vi-lead, build to this

The canary's verdict core is **shared with islandcrew's broker**, so it is Python, not
PowerShell. `doctor.ps1` calls into it rather than reimplementing it — one implementation,
no drift. This overrides the implicit "everything is PowerShell" assumption elsewhere in
this spec.

1. **Pure verdict function, no side effects.** Takes a project root and a log path,
   returns `{identity_ok, compiled, packages, verdict, evidence_line}`.
   Keep `identity_ok` and `compiled` as **separate fields** so a caller cannot collapse
   them — they are orthogonal, as established above.
2. **Both halves, and the known-good half asserts TWO things.** Known-good passes only on
   `identity_ok` **AND** `packages >= 1` **AND** SUCCESS — the project must be provably
   ours *and* a compile must provably have occurred. Known-bad must FAIL. A stack passing
   the bogus half is quarantined — their broker already models this as
   `hermetic_ok=false`, `last_verdict=RUBBER_STAMP`, no real jobs until it re-passes.

   `verse-cortex` underlined this specifically, and it is the trap most likely to be
   coded wrong: **`VerseBuild: SUCCESS` is identical in both cases, so a known-good half
   that greps for SUCCESS passes on an editor that compiled nothing.** Positive-pass
   gating does not save you if the positive signal is the ambiguous one. Both assertions,
   separately, or the canary inherits the bug it exists to catch.
3. **Tri-state, never boolean:** `PASS` / `FAIL` / `INDETERMINATE`. Unknown, unreadable,
   `not_ingested`, or unprovable identity must be `INDETERMINATE` and must **not** satisfy
   the gate. vi-lead asked specifically that this rule not be softened. Absence of failure
   is not a pass.

### Lift this regex verbatim

Production code from `client/compile_worker.py:365-368`, proven against real logs. It is
the exact discriminator for the known-good half:

```python
_NO_PACKAGES = "No packages found requiring compilation"
_VERDICT_RE = re.compile(
    r"Global Verse compile \([^)]*?(\d+) packages compiled[^)]*\) "
    r"finished: (SUCCESS|FAILED)")
```

With the branch at `:440` — `_NO_PACKAGES` classifies as `not_ingested` (a retry, **not**
a pass), otherwise `_VERDICT_RE` must match. A bare `VerseBuild: SUCCESS` never matches,
which is precisely the property needed given that line appears identically in the
nothing-compiled case.

### Canary gotcha — save before reading

**UEFN only ingests a just-written `.verse` after a SAVE.** Their worker does
`save_editor` then polls-compile until the editor actually processes the package. If the
canary writes its known-good file and reads the log without forcing a save first, it reads
the empty case and — if `No packages found` is treated as anything other than "not yet" —
produces a **false verdict in both directions**. This is why `not_ingested` must map to
`INDETERMINATE`, not to either pass or fail.

### Derive from one root

`vi-lead`'s other structural lesson: their gate dir is **derived, not configured** —
`GATE_DIR = %PROJECT_DIR%\Content\Verse\scripts\_gate`. One knob (`/project`), not two.
Two independently-settable paths that must agree is a bug generator. Apply the same rule
here: everything derives from `-ProjectPath`, and no second path may be set independently
of it.

Note their precedence order is CLI flag → env file → process env → hardcoded default, with
`provision_worker.cmd` always writing explicit absolute paths so the hardcoded default is
never exercised on a provisioned box. Same shape as §2's search order.

**Do not copy their literal paths.** They have live drift — `STAMP-COMPILE-BOX.md` and
`provision_worker.cmd` say `C:\UEFN\VIC` while `relaunch_editor.cmd` hardcodes
`C:\VerseIsland\projects\VIC`. Copy the derive-from-one-root pattern, not the values.

## Required companion fix — `get_build_status` instance identity

Not strictly installer work, but `doctor.ps1` must not be built on a lying primitive, so it
belongs in this change.

`get_build_status` reads `.../Saved/Logs/UnrealEditorFortnite.log` unconditionally and
reports whose-ever build it finds. UEFN numbers concurrent instances `.log`, `_2.log`,
`_3.log`. On EROS with three editors running it returned `success / 0 errors` from an
instance that had never compiled this project.

`verse-cortex` traced the downstream damage: `compile_worker.py` took `log_path` from
`get_build_status.logFile` and never checked whose log it was. Their structure absorbed
the common case by luck — the wrong instance's "No packages found" maps to their
`not_ingested` branch — but **if another editor finishes a real build of ITS project
inside the read window, that unrelated `SUCCESS` becomes the verdict for code that may
never have compiled.** That is a live rubber-stamp path, filed as SBAI-5833, fixed in
their PR #579.

Fix on our side, mirroring theirs:

1. Derive the expected project name from the project root already known to the caller.
2. Prove the reported log actually builds **that** project — a real project build logs
   `Global Verse compile (incremental, N packages compiled in …) finished: SUCCESS` and
   writes digests under `VerseProject/<ProjectName>`. `No packages found requiring
   compilation` plus digests under `VerseProject/FortniteGame` means wrong instance.
3. When it does not match, sweep sibling `UnrealEditorFortnite*.log` newest-first.
4. **Raise when none can be proven** rather than reading a verdict out of a stranger's
   log. Unknown or unreadable counts as not-ours.

### Coordination note

`vi-lead` is now islandcrew lead and owns the compile-JOB half of the broker. Nothing in
this spec changes broker behaviour, so no handover is required — but they have asked for
the **canary to be built generically so they can pull it back into their broker**. Build
it as a standalone, reusable piece rather than welding it into `doctor.ps1`, and ping them
on AgentComms thread `uefn-mcp-installer` when it exists.

Worth lifting from their repo when the watchdog work happens (explicitly out of scope
here): `client/relaunch_editor.cmd` — `tasklist → taskkill → clear broken live .verse →
relaunch → reverify`, where the clear step is load-bearing because broken files block
autolaunch — plus `worker_watchdog.cmd`, `uefn-watchdog.ps1`, and
`client/STAMP-COMPILE-BOX.md` as the shape for the `npm run setup` doc.
