# Shared editor, heavy lock, quiet window, import lock

One studio's design, built after a night of shared-editor crashes (one project's
results). Adapt the names and paths; the mechanics are the point.

## Why concurrent lanes and not editor slots

The studio first tried one-agent-per-editor slots. Seats idled for hours waiting for
"GO". The owner's ruling: Verse edits, compiles, validation and most commands need no
slot; only large imports, mass deletes and computer use are single-lane; the editor can
be relaunched after a crash, so lanes work concurrently and only the op pairings that
crashed it are serialized. A stale lane lease kept renewed by a seat's heartbeat after
the seat said "released" blocked others for 4+ hours: if you keep a lease registry,
release must be an explicit call, and "waiting on the editor" should trigger a check of
the registry for stale leases.

## Op classes

| Op | Class |
|---|---|
| Reads (bounded box, one pass), actor transforms/properties, per-instance tags, placements, collision edits, saving your OWN actor packages by explicit list, Verse file edits, native BuildAll, Push Changes | free (quiet check first) |
| `compile_blueprint`, Blueprint save, asset import, `delete_asset` (incl. force), actor delete, any tool that pre-saves dirty packages | heavy: lock, one call, dialog check, release |
| Viewport / camera / screenshots via the editor, computer use, mass deletes, cold reopen, upload | single driver; not while a human is at that editor |

Never, regardless of lock: delete + same-name import in one call; handle reuse across a
compile; Save All; a level/map save while another lane or a human has unsaved work;
clearing another lane's dirty flag; leaving top-level names in the shared relay namespace;
a relay map switch on a production map (a tool that left a strong World reference in the
persistent namespace made a later map switch fail with "World Memory Leaks" and crash);
relay `check_validation` on a very large live map (it froze the editor twice in this project).

## Heavy lock design (file lock, outside the depot)

- `quiet` / `acquire --lane <you> --op "<what>" --wait 300 --ttl <s>` / `release --lane <you>` / `status`.
- The lock is a JSON file `{lane, op, t, at, ttl}`; a journal logs every acquire, release
  and stale takeover.
- Staleness uses the HOLDER's TTL, so a long hold is not stolen by a default-TTL caller.
  This project used 180 s default and >= 600 s for builds and Launch Session.
- Hold the lock from Launch Session until the client has joined: a BuildAll by another
  lane during a join kicked the joining client in this project.
- The lock is only real if everyone reads the same record. A seat that "claimed" the lock
  in a chat-side lane registry left the file lock looking free. Route seats to the one tool.
- Never post "lock free, go" from a peer's earlier report: get a fresh status or acquire.

## The quiet check (log-driven)

Parse the editor log tail; the last marker wins.
- Busy: `LogValkyrie: Verse compile starting`, `GatherAllVersePackages()`, `Cmd: MAP LOAD`.
- Done: `Global Verse compile (...) finished`, `MapCheck: Map check complete`,
  `Script linking completed` - then a 30 s cooldown.
- A start with no end marker after 10 minutes is treated as over (real compiles took
  ~1.5 min here).
- False windows found in practice:
  - Launch Session logs `GatherAllVersePackages()` inside
    `Session -> Start Activity: DistributingToConnectedSession` but compiles nothing;
    `Session -> Complete Activity: DistributingToConnectedSession` ends it.
  - A Verse digest refresh logs a lone `GatherAllVersePackages()`. A real BuildAll blocks
    the game thread, so every following line carries the same frame counter; a later line
    with a different frame ends a gather-only window.
- Keep replay fixtures of real logs for each case and test the parser against them.

Why reads count: answering a Verse Validation Errors modal started a recompile that
logged no "compile starting", then did `MAP LOAD`; a read that had timed out at 30 s was
still queued, and the relay drained up to 8 queued calls per tick, so it ran right after
the reload and crashed the editor (one project's observation of the relay; **verify** for
your client version).

## After a crash

The lead (or the operator agent) relaunches and posts "editor ready". Lanes re-read their
state before continuing; a timed-out call's effect is unknown until read back.

Cross-machine hazard: when another machine submits edits to actors that a long-running
editor has loaded, that editor keeps old revisions and cannot sync while open; any save
there (including a pre-save by a compile tool) silently reverts the change, and a push
from it ships the old state. Keep one do-not-touch list file, sync those paths at the next
close, and push only from an editor that has the change. Also look for writable files that
were never opened (`p4 diff -se`) before trusting "synced to head".

## Import lock (headless Unreal runner shared by several builders)

| Command | Behaviour | Exit |
|---|---|---|
| `run <owner> <purpose> --expect RX [--fixed] [--ok-exit 0,1] [--wait S] [--log P] -- <cmd>` | take lock, wait for the runner's own lock, run, ALWAYS release, verdict | 0 ok, 2 busy, 4 command failed, 5 marker missing |
| `acquire <owner> <purpose> [--wait S] [--runner]` | `mkdir` lock dir (atomic), write holder | 0 / 2 |
| `release <owner>` | holder only | 0 / 2 |
| `status` | holder, age, pid alive, runner, reservation, queue | 0 |
| `reserve <holder> --by <lead> --minutes N` | next acquisition only to that holder | 0 |
| `break <owner> --stale-min M` | only dead pid AND older than M; logged | 0 / 2 |

- Success = marker regex matched in THIS run's output or a log written during this run
  (older logs ignored) AND exit accepted. Write the regex for your success line:
  `errors=0\b` rejects `errors=2`; `(\d+)/\1\b` requires `13/13`.
- A signal exit after the marker (the full editor segfaulting on quit, exit 139 here) can
  be accepted; before the marker it fails. A commandlet's handled ensure may exit 1: list
  it with `--ok-exit` rather than ignoring all non-zero exits.
- FIFO tickets (one file per waiter, named by arrival time) stopped a 25-minute poll race
  where one builder lost every release by seconds. Drop tickets of dead waiters.
- Writing `\b` / `\1` through `ssh "..."` plus a heredoc turned them into control bytes;
  write such lines from a script file in single quotes and check with `od -c`.
- Keep the runner's own one-Unreal-per-workspace lock as a second guard; the import lock
  orders builders before they reach it. Holding only the import lock once produced an
  import that silently never ran.
- Tests that pay off: 8 concurrent acquires -> exactly one winner; non-owner release
  refused; stale break refused while the pid lives; marker in a stale log fails.

## Close/relaunch traps

- A tool that executes Python "code" treated the text as a file path when its first lines
  contained `.py`; keep script names out of leading comments sent through such a tool.
- Some setters do not dirty their package; mark modified and save explicitly, or a
  dirty-package save will skip them.
- Bulk in-editor writes crashed one long session (D3D12 descriptor exhaustion after many
  saves); run bulk writes headless with the editor closed.
- A refused second request on a fresh MCP session (initialize ok, call refused) meant the
  editor was dying: check the process and the log for "Fatal error" before retrying.
