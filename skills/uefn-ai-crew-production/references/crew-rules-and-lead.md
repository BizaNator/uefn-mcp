# Crew rules and lead verification

Distilled from one studio's crew conventions (about 70 numbered rules, many superseded
in place) and its lead's lessons. Present these to your crew as options; several were
reversed at least once before they settled, and the reversals are noted.

## Crew rules (any project)

1. **ACK, then do.** Every order is acknowledged in the thread it came from within
   ~10-15 minutes, then done, then the result posted in the same thread. Relay the
   owner's words verbatim. A missing ACK is a stall: check the seat.
2. **Never wait on a blocking app.** An open editor, a game client, a P4 lock, a
   launcher or installer prompt: preserve the work, close the blocker, finish, report what
   was saved and closed. On a shared editor "preserve" means save the packages you are
   entitled to and ask about unknown dirty packages (they may be a human's live edits);
   this studio's owner allowed Save All in that case, which conflicts with the shared-editor
   rule, so decide which wins for your crew. Hard limits stay: never press Continue on a
   Verse build/validation modal, never revert another seat's work to clear a lock.
3. **Pull first.** Sync to head before each task and each submit. A crew shutdown in this
   studio was caused partly by seats not pulling.
4. **One owner per area.** Board card + ticket name the builder; never edit another
   builder's area. A map lock applies only to data-layer STATE changes (adding a layer,
   changing its load state), not to working inside a layer.
5. **Ticket everything, decisions the same hour.** Every CL names its ticket. Move a ticket
   to Done (or Verification) in the same step you post "fixed in CL N"; tickets left open
   after a fix comment were re-dispatched and re-diagnosed. Read the ticket's latest
   comments and grep CLs for its key before assigning it. A CL tagged with a backlog key may
   fix one item, not the backlog.
6. **Witnessed, not claimed.** Nothing is fixed until seen in a running session. Report
   source / compiled / uploaded / joined / observed / human-accepted separately.
7. **Small numbered CLs**, never the default CL, guard before submit.
8. **Build, don't audit; push, don't gate.** Seats decide routine changes (a pole move, a
   preset, an anchor) without asking. No read-only phases, approval rounds or verification
   launches unless asked. NOT a gate: validate before submit (Verse build 0 errors + the
   validator 0 blocking errors, result in the CL description); this was added after a seat
   kept submitting playtest blockers.
9. **No editor slots; never queue lanes behind a push.** Only computer use, mass deletes,
   the cold reopen and the upload are exclusive. Give every seat its parallel task at once.
   (Reversal history: one-agent-per-editor was the earlier rule.)
10. **Playtests are interruptible.** Never pause work because a session is running; only
    edits on the host machine show in its session.
11. **Never revert another agent's or a human's work**, not even shelved and recoverable,
    not even to unblock a build. Fix forward or get the author.
12. **Never replay an unknown send.** A timeout leaves the outcome unknown; reconcile
    receipts and state, then decide. Never re-run a timed-out mutating call.
13. **Judge seats by CLs and result posts, never heartbeats.** A 200 from a send API is not
    delivery; check whether the recipient woke.
14. **Append-only** for anything keyed by scripts or testers (debug codes, travel rows).
15. **New UEFN assets private** (a public one failed Launch Session with
    `CandidateApiJsonInvalid Missing public assets` in this project).
16. **Placed Verse devices hidden in game**, if that is your convention.
17. **Times in one zone**, checked with `date` before writing any time or deadline.
18. **Reports with honest WITNESSED / NOT WITNESSED labels** and images.
19. **Human sign-off gates are few and named** (here: save-system/player-data changes,
    lighting, a protected set of hot-path files). Everything else an owner requests is
    pre-authorized by the request.
20. **Write back to the role, not the session.** Lessons, runbooks and live state go in the
    role's folder as you work; nothing important only in a session folder.
21. **Token budget.** Only approved seats run; idle seats run no polling loops; on-demand
    roles start for one task and stop.
22. **Blocked 5-15 minutes: decide or move on.** Ask your question, set a timer, then act
    on the most likely answer or pick up the next item. A stuck machine goes straight to
    whoever can reboot or force-close it, with host, what is stuck, what was tried.
23. **State a disagreement once**, on the ticket, then move on.

## Lead verification checklist

- **Verify at the destination.** `p4 describe -s` / `p4 filelog` for landings, the log for
  compiles, the board for status, the screenshot for visuals. Never from a seat's report,
  your own report, or a lead's CURRENT file (run `p4 changes -m10 -s submitted | grep <key>`
  first: "still needed" steps had already landed).
- **State the denominator.** Every count says what it covered. Never rule from output cut
  by `head -N`: one ruling would have removed 14 bound objects after counting 4 of 18.
- **A test that never failed is not a test.** Feed a known positive before trusting an
  all-clear. A validator wrapper that tested for the substring "VALID" also matched
  "INVALID"; test the exact enum.
- **Shelf receives:** check for a later submitted CL of the same files first.
- **Heartbeat hashes:** two identical screenshot hashes in a row, or no CL/result for ~45
  minutes plus no answer to a direct question = idle. Capture the pane; look for a typed but
  unsent message in the composer.
- **Runaway saves:** count `p4 opened -a -C <client>`, exclusive locks, and adds of
  head-deleted files before reacting; shelve to a recovery CL, revert, reload without
  saving, confirm 0 opens before saying locks are cleared.
- **Restore orders:** confirm host, workspace and file mtime before ordering any sync/restore;
  old unopened local diffs on a human's workstation may be theirs.
- **Before approving a new workspace/user per agent:** check the server licence usage.
- **Crossed messages:** decide once and don't reverse; flip-flopping orders in minutes cost
  more than either choice.
- **Owner remarks are not reassignments**: a fragment describing a seat's work is context,
  not a new order.
- **Atomic threads:** one coordination thread per deliverable, 2-5 participants, a named
  coordinator; split when it drifts.

## Seat launch (generic shape)

Register the seat (name, role, host, model, effort, working dir; no secrets in prompts),
give it its first task, add it to the crew group, then verify at the destination: roster,
group membership, and a board card showing assignee and working. A relaunch is an explicit
call; silence is not proof of work. Each new seat takes a ROLE whose charter it reads first
and whose memory folder it writes back to.
