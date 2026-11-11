---
name: uefn-ai-crew-production
description: Run several AI agents (and humans) on one UEFN project at the same time without crashing the shared editor, overwriting each other's work or losing track of what landed. Covers concurrent lanes on one shared editor with a heavy-op lock only for compile/save/import/delete, the "quiet" window after a Verse compile, relay Python hygiene, closing and relaunching an editor around headless writes, a FIFO import lock with marker-checked runs, multi-agent Perforce discipline (pull first, numbered changelists, never the default CL, shelve-and-hand-off, binary resolve rules), a project guard that blocks bad adds and submits at three layers, a generated skill index so agents find project skills, standing playtest-control authority, stamping which Verse build a client runs, append-only debug-code tables, generated event/tag indexes, crew conduct rules, and how a lead verifies claims at the destination. Use when you set up or run a multi-agent UEFN crew through uefn-mcp, when two agents collide in one editor or depot, or when a lead must judge whether a seat's "done" is real. This is the multi-agent layer; single-agent P4, dialogs, playtests and Verse workflow live in the hosted skills it points to.
---

# Running an AI crew on one UEFN project

One studio's lessons from running 15-30 agent seats on one UEFN island and one
companion Unreal asset project for several weeks (one project's results; mark
anything you adopt as your own convention). The failures were rarely "bad code".
They were collisions: two lanes in one editor frame, a compile that saved another
lane's actors, a submit that swept another seat's files, a ruling made from a
truncated listing, a heartbeat mistaken for work.

## Scope

| Topic | Where it lives |
|---|---|
| P4 basics: real CLI, preview-before-write, typemap, ignores, submit policy, URC/Lore | `get_skill('uefn-p4')` |
| Keep-moving loop, milestone cadence, when to compile / playtest / memcalc | `get_skill('uefn-production-workflow')` |
| Modal dialogs, game-thread timeouts, never Continue on Verse errors | `get_skill('uefn-editor-dialogs')` |
| Which tool does what (client / hosted / Epic MCP), staged Verse file budget | `get_skill('uefn-tool-contracts')` |
| Driving an editor from another PC (LAN / VPN auth) | `get_skill('uefn-mcp-network')` |
| One agent's Verse change: intent gate, compile_check, review | `get_skill('verse-change-workflow')` |
| Bounded playtests, evidence, PASS vs OBSERVED vs NOT_WITNESSED | `get_skill('uefn-playtesting')` |
| Staged-Verse cook cap (`too_many_staged_files`) | `get_skill('uefn-scene-building')` |
| Character pipelines in the same crew | `uefn-character-import`, `blender-to-uefn`, `uefn-character-animation`, `uefn-stylized-characters`, `uefn-modular-characters` |
| **This skill** | Sharing ONE editor, ONE depot and ONE crew between many agents |

Details: [references/shared-editor-and-locks.md](references/shared-editor-and-locks.md),
[references/p4-guard-and-indexes.md](references/p4-guard-and-indexes.md),
[references/crew-rules-and-lead.md](references/crew-rules-and-lead.md).

## The model

- **Lanes.** Each seat owns an area (a feature folder, a level region, a system). One
  builder per area; the crew board card and the ticket name the owner.
- **Resources, not slots.** Editors, workspaces, the import runner and the P4 server are
  shared resources. Only a small set of operations on them is exclusive; everything
  else runs concurrently. "Wait for an editor slot" was the single biggest idle cost
  this crew had, and the owner revoked it.
- **Generated truth.** Anything agents look up often (skills, events, tags, debug codes,
  the build stamp) is generated from source with a `--check` that fails when stale.
  Hand-maintained lists drift within days.
- **Proof at the destination.** A claim is checked in P4, in the log, in the game,
  never in the claimant's own report.

## 1. Session start (every seat, every task)

1. Pull first: sync your scopes to head (scoped paths, never the whole depot on a busy
   workstation) after your own pending work is submitted or shelved.
2. Read the board card and the ticket's latest comments, and run
   `p4 changes -m 20 -l <your paths> | grep <ticket>`: the work may already have landed.
3. Discover tools: `list_skills`, the project skill index, `list_toolsets`, and
   `call_epic_mcp action=list`. Toolset names change between Fortnite releases (below).
4. ACK the order in the thread it came from, then do it, then post the result there.

## 2. One shared editor, many lanes

Classify every relay call before you send it (full table and lock design in
[references/shared-editor-and-locks.md](references/shared-editor-and-locks.md)):

| Class | Examples | Rule |
|---|---|---|
| Free | reads, actor transforms/properties, per-instance tags, placements, saving your own named packages, Verse edits, native BuildAll, pushes | run `quiet` check first; no lock |
| Heavy | Blueprint compile, Blueprint save, asset import, asset delete, actor delete, any tool that pre-saves dirty packages | acquire the heavy lock, ONE relay call, `get_editor_dialogs`, release |
| Single-driver | viewport / camera / computer use, mass deletes, the cold reopen, uploads | only one driver; never while a human is at that editor |

Rules that came from real crashes on one shared editor (one project's results):
- **One asset op per call.** `delete_asset` + a same-name import in one call hung the
  async loader ("Loading is stuck"). Import under a NEW name, or delete, read back,
  then import in a separate call.
- **Nothing in the same frame as a BP compile.** A force delete in the same frame as
  another lane's BP compile+save crashed the editor (access violation). A BP
  compile/save right after Verse linking crashed it and stripped Verse tags.
- **Never reuse handles across `compile_blueprint`.** It replaces subobject wrappers;
  re-gathering the old ones in the same frame crashed.
- **Quiet means quiet for reads too.** A read-only all-actor scan queued during a
  recompile ran right after the map reload and crashed. After any game-thread timeout,
  send nothing until the quiet check passes.
- **Scans are one pass.** Fetch the dirty list once, then match; a per-actor
  `get_dirty_map_packages()` loop froze the game thread for 10+ minutes.
- **Relay namespace persists between calls, across seats.** A leftover global changed
  the next import's collision; a top-level `compile` broke every relay runner. Wrap
  lane code in a uniquely prefixed function, pass every parameter explicitly, never
  shadow a builtin, `del` helpers at the end.
- **Prefer native BuildAll over save-first compile tools.** uefn-mcp `compile_project`
  (and push tools that pre-save) saved EVERY dirty package, including other lanes'
  half-done actors. Native: `unreal.ToolsetRegistry.execute_tool('VerseToolset.VerseToolset', 'BuildAll', '{}')`
  (43.00 name; the pre-43.00 `ValkyrieToolset.VerseToolset` silently does nothing
  **(verify on your build)**).
- **Confirm the compile ran.** The old toolset name logs
  `LogToolsetRegistry: Error: Toolset '<name>' not found` yet returns an async result
  handle. Your compile ran only if `LogValkyrie: Verse compile starting` appears AFTER
  your call, then `Global Verse compile (...) finished: SUCCESS` (or FAILED with
  `VerseBuild: Error`). After an engine update, list toolsets with
  `unreal.ToolsetRegistry.get_all_toolset_json_schemas()`.
- **Never Save All on a shared editor**; save your own packages by explicit list. Never
  clear another lane's dirty flag.
- **Launch Session saves dirty packages.** A temporary repro edit to a placed device
  was written to disk and opened in P4; a launch also saved runtime damage state into
  a placed door. After every launch, `p4 opened -c default` and revert test-only saves.
- **Unknown dirty packages may be a human's.** Ask before discarding; default to keep.

## 3. Headless writes and editor close/relaunch

A headless save fails ("MoveFile unable to move ... to temp") while an editor holds the
package, and `p4 delete` cannot unlink files it holds. Sequence:
1. Identify the editor by its project path on the command line (never by a PID quoted in
   chat). Confirm via the relay that its project file is the one you mean; refuse otherwise.
2. Read its dirty list. Those are someone's unsaved edits.
3. Stop PIE, save the dirty packages you are entitled to save, quit; wait until the PID is gone.
4. Run the headless pass (`-run=pythonscript -script=<file> -nullrhi -unattended -nosplash -nop4`;
   give headless runs their own local DDC path so they do not kill the live editor's cache server **(verify)**).
5. Relaunch with the project path as the first argument and the map you need; from a
   Windows service/agent shell (session 0, no GPU) launch through an interactive
   scheduled task and assert the new process's session id is not 0.
6. Proof: the old PID is gone and the headless save succeeded; the relaunched editor
   reports the expected level; PIE starts and stops.

Never close an editor another seat is driving without a handoff, and never send a
`/Game/...` argument through an MSYS shell (it is rewritten to a filesystem path and the
editor silently opens its default map).

## 4. Import lock (one Unreal writer per workspace)

Hand-written "FREE / mine" lock text is a race. Use an atomic lock (create a directory;
exactly one caller wins) with a `holder.json`, a FIFO queue of tickets, release only by
the holder, and a stale break only when the holder's PID is dead AND the lock is old.
Wrap the run, do not just hold the lock: `run <owner> <purpose> --expect '<regex>' -- <cmd>`
returns success only when THIS run's output (or a log written during this run) matches
your success marker AND the exit is accepted. Details and exit-code semantics in
[references/shared-editor-and-locks.md](references/shared-editor-and-locks.md).

## 5. Multi-agent Perforce discipline

Basics are `get_skill('uefn-p4')`, whose default policy keeps `p4 submit` human-only.
If your project lets agents submit, these rules were what kept a shared client sane
(runbook in [references/p4-guard-and-indexes.md](references/p4-guard-and-indexes.md)):
- Numbered CL first (`p4 --field Files= change -o | p4 change -i`, a real description
  with the ticket), then `p4 edit/add -c <CL>` per file. Never a bare `p4 edit`, never
  the default CL: one default-CL submit took 54 files from other lanes.
- Editor/importer opens land in the default CL; `p4 opened -c default <scope>/...` and
  `p4 reopen -c <CL>` before submit. Scoped reconcile only.
- Shelve pending work on a shared client so peers see it and it survives a dead session.
- **Can't compile or validate it? Shelve and hand off** to the seat that can, naming the
  shelf, the files and the check that is owed. Never submit unverified Verse.
- A pending shelf is not proof the work is unsubmitted: check `p4 filelog` of its files
  for a later submit before anyone unshelves (unshelving a stale shelf reverts newer heads).
- Binaries (`+l`) are a choice, never a merge: outside your lane take theirs (`-at`) and
  rebuild your derived files; never `resolve -af` on a binary.
- `allwrite` clients ignore `noclobber`: a sync overwrites unopened local edits. Run
  `p4 diff -se <paths>` (and `reconcile -n`) before syncing a shared workspace.
- Editor autosave and checkout-and-save are normal: after a batch, diff opened files
  against the intended set, revert unintended opens, submit only the intended files.
- A runaway scripted save: count `p4 opened -a`, check for exclusive locks and for
  "adds" of head-deleted files (resurrection) before anything else.
- Only-on-one-PC files: `p4 reconcile -n -a <project>`, classify by `headAction`
  (never re-add a head-deleted file), submit genuine missing adds with their references.
- Server limits: check your licence (`p4 license -u`) before adding a workspace or user
  per agent; an unlicensed server past its client/user limit restricts everyone
  **(verify current Perforce free-tier terms)**. Share clients with numbered CLs instead.
- A git worktree or copy under `Content/` doubles the Verse file count and leaves a
  stale module registered in the live editor; keep copies outside the project.
- If Verse is also mirrored in git for review, compare the git file with the P4 head
  (line endings differ) before committing; the mirror can lag.

## 6. Project guard: stop drift at the gate

Agents create duplicates, side copies and lab folders unless something refuses them.
Enforce the machine-checkable standards at three layers, each fail-soft (a guard error
is "no opinion", never a block): agent harness hooks (refuse the Write and the
`p4 submit` form), the agents' submit wrapper, and a server change-submit trigger for
everything else (P4V, editor-created `.uasset`s, non-Claude agents). Plus a daily drift
audit of what slipped through. Rule list, exit codes and the allowlist protocol:
[references/p4-guard-and-indexes.md](references/p4-guard-and-indexes.md).

## 7. Generated lookups agents can trust

- **Skill index.** Harnesses list project skills only from one folder (Claude Code:
  `<root>/.claude/skills/<name>/SKILL.md`), but skills belong beside the assets they
  serve. Generate pointer stubs plus an index table; `--check` fails on missing, stale,
  orphaned or duplicate entries; land stubs in the same CL as the skill change.
- **Event index, tag catalog, whole-world-scan list.** Generated from `.verse` sources
  (comments and strings blanked), each with `--write` / `--check`; `--check` ignores line
  numbers so a peer's unrelated edit does not fail yours.
- **Build stamp.** Verse has no runtime build id; write "CL N or later (stamped <time>)"
  between markers in one debug-page constant at each code cut, in a numbered CL.
- **Debug codes.** `page number + row position`, append-only, never renumbered; a
  generator with `--check` catches unnumbered pages and inserted rows.
See [references/p4-guard-and-indexes.md](references/p4-guard-and-indexes.md).

## 8. Playtest control authority

Write ONE dated standing-authority document instead of asking per step: which input,
close/restart, push, platform-switch and recovery operations any seat may do. Keep the
guard rails in it: announce taking control, enumerate and save dirty work first, keep a
timed-out operation's handle and inspect state before another mutation (no duplicate
builds/pushes), a human stop cancels the current action immediately, and compile /
upload / join / observed behaviour are separate stages in the report. Bounded runs and
evidence: `get_skill('uefn-playtesting')`.

## 9. Crew rules (short form; full list in the reference)

- ACK every order in its own thread, then do it, then report there.
- Never wait on a blocking app (open editor, client, P4 lock, launcher prompt): preserve
  the work, close the blocker, finish, report what you saved and closed. Hard limits
  stay: never Continue on a Verse error modal, never revert another seat's work to free a lock.
- Push, don't gate: seats decide routine changes themselves; no approval round-trips,
  no read-only audit phases. Validate before submit (Verse build 0 errors + validator) is not a gate.
- Witnessed before Done; the ticket moves the same hour it is fixed.
- Never revert, shelve or discard another agent's or a human's work; fix forward or ask the author.
- Never replay a send or mutation whose outcome is unknown (timeout); reconcile first.
- Append-only for anything scripts or testers key on (debug codes, travel rows).

## 10. Lead verification

The lead judges seats by CLs and result posts, never by heartbeats (scheduled tasks can
post them while the agent is idle; two identical screenshot hashes in a row = idle).
Checklist in [references/crew-rules-and-lead.md](references/crew-rules-and-lead.md).

## Verification (what counts as proof)

| Claim | Proof |
|---|---|
| Landed | `p4 describe -s <CL>` lists exactly the intended files; filelog shows head |
| Compiled | `Verse compile starting` after your call + `finished: SUCCESS` in the log |
| Lock free | a fresh lock `status` / your own `acquire` returned acquired, not a peer's earlier post |
| Import done | this run's marker matched (`IMPORT_OK 13 errors=0`), not "exit 0" |
| Editor closed | PID gone and the next headless save succeeded |
| Validator clean | exact `VALID` / invalid == 0, not a substring test |
| Fixed | witnessed in a running session (screenshot/clip/log marker), ticket moved the same hour |
| None found | the search exited, was scoped to be able to find it, count stated with its denominator |

## Pitfalls

| Symptom | Cause | Fix |
|---|---|---|
| Every relay call fails for all lanes | a lane shadowed a builtin in the persistent namespace | wrap code in a prefixed function; restart relay namespace |
| Another lane's half-done actors got saved | a compile tool pre-saved every dirty package | native BuildAll; save only explicit lists |
| "Compile SUCCESS" but nothing changed | old toolset name, log shows an earlier compile | check `compile starting` after your call; list toolsets |
| Editor crash on a read-only scan | sent during a recompile/map reload window | `quiet` check; nothing after a timeout until quiet |
| Import "done" but asset missing | lock held but runner refused; exit 0 checked | marker-checked `run` wrapper, runner-lock wait |
| Submit carried other seats' files | default CL or unscoped reconcile | numbered CL, scoped opens, guard on submit |
| Newer work reverted | unshelved a shelf already submitted | filelog before unshelve |
| Players start mid-story after upload | Launch Session saved a test edit | `p4 opened -c default` after every launch |
| Seat "working" for hours, no CL | heartbeat automation | judge by CLs; capture the pane |
| Ruling removed live objects | count taken from `head -N` output | recount in full; exit code of `p4 files` is not existence |
