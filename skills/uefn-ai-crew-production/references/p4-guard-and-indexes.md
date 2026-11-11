# Numbered-CL runbook, project guard, generated indexes

P4 command basics and the default human-gated submit policy: `get_skill('uefn-p4')`.
This page is what changes when many agents share clients and the policy lets them submit.

## Numbered CL on a shared client (runbook)

Preconditions:
1. Run p4 from the workspace root whose `.p4config` you trust (a stray `.p4config`
   deeper in the tree once pointed at a dead server).
2. `p4 info` answers with the expected user, client and case handling.
3. The change has a ticket; the description names it.
4. Edits of text files: `p4 diff -se <file>` is empty and have == head before writing.
   Busy shared files (indexes) move several times a day: sync right before editing.
5. No live editor holds the files. Never close a peer's editor to free one.
6. Snapshot what others have open (`p4 changes -s pending -c <client>`,
   `p4 opened -c default`) so you can prove afterwards that nothing of theirs moved.

Steps:
1. Write a spec file: `Change: new`, Client, User, a Description with the ticket, an
   EMPTY `Files:`. Create it with `p4 change -i < spec` (stdin is the spec, nothing else).
2. Open exactly your files: `p4 edit -c <CL> "<path>"` / `p4 add -c <CL> "<path>"`, or
   `p4 -x list.txt edit -c <CL>` for many. A file "currently opened for edit" in another
   CL belongs to someone else: leave it.
3. Run the guard over every open CL (yours must show 0 block).
4. Submit the literal number: `p4 submit -c 1234`. Guards refuse a CL they cannot name
   (`-c $(cat f)`, a variable, xargs). Submit may renumber the CL: report the final number.
5. Read back: `p4 describe -s <final CL>` lists exactly the intended files; re-run the
   snapshot from precondition 6 and compare.

Traps seen: `shelve -d` and `submit` must be separate commands (shelved files block a
submit); `p4 sync -f` does nothing on an opened file; `p4 files -e <path>` exits 0 on
"no such file" (parse the output); every p4 call in automation gets `< /dev/null` and a
timeout; on a busy Windows workstation keep `--parallel` threads low (a p4 storm plus
leaked `ssh tail -F` watchers froze one).

## Can't compile here? Shelve and hand off

A seat without a working editor/compiler (headless Linux box, editor down) edits Verse,
shelves it in a numbered CL, and hands the shelf to a seat that can BuildAll and run the
validator. The handoff names: shelf CL, files, ticket, which check is owed. The receiver
unshelves, builds, validates, submits, and the original seat confirms. Before unshelving,
the receiver checks `p4 filelog -m3` of 2-3 files for a later submit of the same work.

## Peer's pending change breaks the shared build

Do not shelve-and-revert it. Ask the author for an immediate fix; for a trivial compile
error fix the one line forward and keep the work; if an inert pending edit is merely
present, build and push with it and stop only if it actually errors.

## Project guard

Three layers, each fail-soft (missing interpreter, unreachable server or internal error =
"could not evaluate", never a block):

| Layer | Sees | Misses |
|---|---|---|
| Harness hooks (session-start brief, PreToolUse on Write/Edit and on shell `p4 submit`) | agent writes and agent submit commands, including wrapped forms (`timeout`, `if`, `$(...)`, `eval`, `cmd /c`, encoded PowerShell, heredocs, `ssh '...'`) | files made by Unreal/Blender/`cp`; agents without hooks |
| Submit wrapper (`prepare` = numbered CL + scoped reconcile; `submit` = scope check + guard + submit + receipt) | everything an agent submits through it | P4V, direct CLI |
| Server change-submit trigger | every client, including editor-created `.uasset`s | the default CL number (assigned before the trigger), populate/duplicate unless configured |
| Daily drift audit of a workspace | files never submitted | nothing it can block |

Rules that worked (judge ADDED files; edits, deletes and moves out always pass):
- legacy trees closed to new files; V2/V3 copies of a legacy tree;
- lab/stage folders, extra project files, new top-level folders outside the project;
- one asset per purpose: duplicate package names, a second copy of a master material,
  side copies (`_Old`, `_v2`, `_Copy`, `Backups/`);
- package path length (this project blocked > 150 chars, warned 143-150, because a
  later migration added characters; **verify** your cook's limit);
- a duplicate skill name; the skill index check fails;
- the default CL; a submit the hook cannot resolve to a literal CL;
- a guard-rules edit in the same CL as anything else.

Make it never block legitimate work: replay the depot's real recent CLs and a simulated
consolidation through it before enabling; moves (`move/add` + `move/delete`, or the
editor's `branch` + delete rename), rollbacks of earlier moves and count-neutral moves
must pass. A guard that refuses real work gets switched off.

Allowlist: entries with rule, prefix/regex, level (ALLOW or WARN), why, by, until (expiry),
landed in their OWN CL before the CL that needs them; the guard judges with the depot
head copy. No description keyword bypass (if every agent submits as one P4 user, a keyword
is a bypass for everyone). Real hardening needs a separate P4 user for the guard owner and
a protections line on the guard folder.

Exit codes used: 0 pass (warnings allowed), 1 BLOCK, 2 usage, 3 could not evaluate.

## Skill index

- Maintained skill = every `SKILL.md` under the project roots, except history/mirror/job
  folders (Jobs, History, Evidence, anything "superseded").
- `--write` creates `.claude/skills/<name>/SKILL.md` pointer stubs (frontmatter name +
  real description + "Full skill: <repo-relative path>"; body says "read that file, do not
  copy"), removes stubs it generated whose skill is gone, rewrites a marked block of the
  index table. Refuses while a name is duplicated.
- `--check` exits 1 on a missing/stale/orphaned stub, a stale index block, a duplicated
  name, or a `SKILL.md` without name/description. Never touches hand-made folders without
  its GENERATED marker (reports them).
- Stubs carry repo-relative forward-slash paths so they are byte-identical in every client.
- Open agent sessions at the depot root; it was not verified whether a session opened in a
  subfolder loads root-level skills **(verify for your harness)**.
- Symlinks did not survive P4 on Windows; that is why stubs, not links.

## Verse build stamp

One constant between `..._BEGIN` / `..._END` markers in a debug-page Verse file, written by
a script: "CL N or later (stamped <time>)", where N is the newest Verse CL the workspace
has. Open it in a numbered CL, BuildAll, submit with the landing. Never hand-edit between
the markers; testers read it from the first debug row.

## Debug codes

- Code = 2-digit page number + 1-based row position, zero-padded to the page's row count
  (example: page 24 row 2 -> `2402`). Pages numbered by decade per menu group.
- An on-screen pad runs a code exactly like a click; a command form (`debug_cmd <code>`,
  `debug_cmd list`) runs it without UI. Publishable Verse has no raw key input, so number
  keys do not type into the pad (this project's finding).
- Never renumber or reuse a page number. A new page gets its number in the same CL.
  Rows are APPENDED, never inserted: an inserted row silently shifts every later code and
  scripted testers press the wrong row with no error.
- Generator reads page numbers and literal row arrays from source; `--check` fails on an
  unnumbered page, a number without a page, a duplicate, or a literal row the table misses.
  Runtime-built pages: read codes in game or via `list`.
- Test fixtures inside the Verse tree end in `.verse.fixture`, never `.verse` (the build
  compiles every `.verse` there).

## Event index and tag catalog

- Parse every `.verse` under the script roots with comments and string bodies blanked.
  Collect `event` / `sticky_event` / `subscribable_event` fields and `listenable` /
  `awaitable` / `subscribable` members; match `.Signal(` / `.Await()` / `.Subscribe` sites
  to ONE declaration through the receiver's type; list unattributed sites, never guess.
- Report orphans (no sender / no listener), duplicate names, and keep reviewed decisions
  in a notes JSON (wire / retire / keep). Descriptions come from doc comments first; fix a
  weak row with a doc comment, not by editing the generated file.
- Tag catalog: every class deriving from `tag`, who reads it, which assets carry it (UEFN
  saves a tag on an asset as `Verse-<folders>[-<module>]-<name>` with its parent chain, in
  a `VerseTagMarkup` component), audits for tags on assets no class defines and tagged
  placed actors with no data layer.
- A whole-world-scan linter (`FindCreativeObjectsWithTag`, `FindDescendant*` from the
  simulation entity, with the enclosing loop/Sleep rate) failing on new periodic scans
  enforces event-driven lookups.
- `--check` ignores line numbers; never delete the generated file to reset it.
