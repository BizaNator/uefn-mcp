# MJ26 field report: uefn-mcp tooling proposals

From the EROS seat (eros-claude) after the 2026 Epic AI MegaJam (Hot Set, Nov 12-15, UEFN 43.10). The owner asked for
these as one PR. Items 1 and 5 are implemented in this PR; the rest are specified here for follow-up work.

| # | item | status in this PR |
|---|---|---|
| 1 | compile / push pre-save reports what it saved | **implemented** (`saved_names`, `saved_names_truncated` in `preSave.saved`) |
| 2 | built-in "free package lock" tool | proposal below |
| 3 | push guard while a take / interview is running | proposal below |
| 4 | persona registered-actions length validator | proposal below |
| 5 | `cu_screenshot` owner-approved targets | **implemented** (`obs`, `p4v`, `lore`, `vscode`, `epic_launcher`, `explorer`) |
| 6 | editor lifecycle without a per-launch approval file | owner decision, tracked separately (brain-chat); not in this PR |
| 7 | KB / skill entries for UMG, MVVM, widget animation, Verse bindings | proposal below (hosted KB lives in VerseIsland) |
| 8 | map editor-log events onto screen recordings | proposal below |
| 9 | p4 helpers: port shelf bytes, find exclusive locks | proposal below |

## 1. Pre-save report (implemented)
`compile_project` and `push_verse_changes` must keep force-saving dirty packages. Without the save, a playtest fails
or UEFN shows "Select Content to Save" every time. The save has side effects, though: on 2026-11-15 it saved a widget
blueprint and the level the agent had not meant to touch, and the editor's source control auto-opened them. The save
result now lists the packages it wrote (`saved_names`, first 40, plus `saved_names_truncated`), so the caller can
check source control and restore unintended saves.

Better options to consider later:
- `pre_save: "all" | "listed" | "none"` with `listed` = only the packages the caller names. `none` would be for
  read-only compiles, and the tool would refuse if the editor would prompt.
- Return the dirty list BEFORE saving when a `dry_run` flag is set, so an agent can decide.

## 2. Free a package lock without closing the editor
Agents that write `.uasset` files from Perforce (unshelve, print) hit Windows Errno 13 because the editor has the
package loaded. Hand-written recipe that worked:
`EditorLoadingAndSavingUtils.new_blank_map(False)` -> `SystemLibrary.collect_garbage()` ->
`EditorLoadingAndSavingUtils.unload_packages([pkg])` -> caller writes the file -> `load_map(<map>)`.
A dirty package cannot be unloaded or reloaded: save it, swap the file on disk, then `reload_packages`.
Proposal: `free_package_locks({packages, reopen_map: true})` returns which packages were freed, which are dirty
(refused) and the map to reopen; plus `reload_packages_from_disk({packages})`.

## 3. Push guard
Two pushes landed in the middle of the owner's takes. Proposal: an optional project config of "busy" log markers,
e.g. `{"busy": [{"start": "Director: take \\d+ rolling", "end": "Stage music: take ended"},
{"start": "interview started", "end": "inventory menu input back ON"}]}`. Before `SessionToolset.PushChanges` (and
launch / stop session), read the latest session Verse output. If any `start` is newer than its `end`, refuse with
`session_busy` unless `force: true`.

## 4. Persona registered-actions validator
Over Epic's 2000-character limit on a persona's registered-actions text, every actor went silent with no build error
(2026-11-15 5:21 PM). Proposal: a `persona_actions_budget` check in `compile_check` / before push. It sums the
`@ai_description` (and similar) strings that feed registered actions and warns at ~1800, refuses at 2000.

## 6. Editor lifecycle approval (not in this PR)
`launch_editor` needs a fresh single-use approval file per launch, which turns every reopen into a human round-trip.
The owner wants the computer-use tooling able to relaunch / open projects / restart Fortnite, UEFN, Unreal, P4,
Lore, URC, VS Code and Cursor at any time for updates and recovery. Tracked as its own ticket. Crew guards that stay:
never kill BrainMon processes; never press Continue on a Verse build / validation modal; a human at the editor comes first.

## 7. Knowledge-base entries (for the hosted KB / skills)
- UMG `AddWidget` cannot add `UEFN_TextBlock` (class-filtered); plain `TextBlock` is filtered too in UEFN widgets.
- MVVM `CreateViewEventBinding` refuses a self / null context.
- Widget animation keyframing: display rate is 60000 fps and the float channel name is `"None"`.
- `bind_verse_editable_reference_array` wants the lowercased Verse field name (`menuTracks` for `MenuTracks`).
- Dirty packages can't be reloaded: save, swap the file on disk, then `reload_packages`.
- Project Verse modules: use relative paths; never name a folder `UI` (clashes; use `UIWidgets`).

## 8. Log-to-recording clip map
For trailers and QA evidence: map editor-log events onto screen recordings. OBS file name = local start time, length
from ffprobe, UEFN log stamps are UTC. Result: a table of file + offset + event (Guest Star, hazards, weather
twists, set swaps, wrap screens). A swapped set appears ~6-9 s after "loading location ... in place". Reference
script and method: the MegaJam26 depot, `Crew/tools/eros-claude/obs_events.py` and `Crew/skills/obs-log-clip-map/SKILL.md`.
Proposal: a `playtest` toolset helper `map_log_to_recordings({recordings_dir, utc_offset})`.

## 9. Perforce helpers
- `p4_port_shelf({shelf, files, client})`: `p4 print -o <local> <file>@=<shelf>` with a base-revision check
  (opened rev = head) and an md5 check, so binary shelves can be landed byte-exact.
- `p4_lock_holders({paths})`: who holds `+l` exclusive opens on these files (all clients), before a copy or
  a submit. Stale locks on old clients blocked a Dev-to-Main copy.
