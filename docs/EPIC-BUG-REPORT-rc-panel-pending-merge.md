# DRAFT — Epic upstream bug report (UEFN Revision Control panel)

> Status: ready for owner (bizanator) to submit via the Epic Creator Portal / UEFN
> feedback channel or Forums (needs the Epic account — not submittable by an agent).
> Author: vs-fable, 2026-07-22. Grounded in the 2026-07-20 CCA incident (EROS).
> Companion studio-side ticket: SBAI-5499 (LoreGUI surfaces/repairs the same state).

---

## Title

UEFN Revision Control panel reports "not found" / disconnected when the local URC
repo is in a pending-merge / diverged-branch state — masks a recoverable condition
as a connection failure

## Summary

When a local Unreal Revision Control (`.urc`) repository enters a pending-merge or
cross-branch-diverged state, the UEFN editor's Revision Control panel displays a bare
"not found" and behaves as if the repo/connection is broken. The `lore` CLI meanwhile
works normally against the same repo (`status`, `history`, `diff`, `sync` all succeed)
and shows the actual, recoverable state. The panel gives the user no indication that a
merge is pending or that branches have diverged, and no resolve/abort path — the state
is only diagnosable and recoverable from the CLI.

## Environment

- UEFN (Fortnite ~36.x era, 2026-07), Windows 11 Pro
- Project: Template_CharacterCamerasAndNPCs (island GUID fc5225b444898440e753a381cff7fde6)
- `lore.exe` from `Fortnite\FortniteGame\Binaries\Win64\`

## Repro / how the state arises

1. Repeatedly `lore sync <sig> --reset` across revisions that live on two different
   `main-*` branch heads (e.g. while bisecting a regression).
2. Local repo ends up with: two local branches `main-<a>` / `main-<b>`,
   `Pending merge, incoming revision <sig>`, and hundreds of staged `.uasset`
   reserialization byproducts from editor open/save cycles.
3. Open the project in UEFN.

**Observed:** Revision Control panel shows "not found" (reads as disconnected /
repo missing). No mention of the pending merge or divergence. Editor offers no
resolve, abort, or hard-sync action. `lore commit` from the CLI fails with
"Recursion task failed" while this state persists.

**Also observed:** `lore sync <sig> --reset` reverts working files correctly but does
NOT clear the pending-merge/staged state — it persists across syncs, so the panel
stays wedged.

**Expected:** The panel distinguishes "repository unreachable" from "repository needs
resolution", surfaces the pending merge (incoming revision) and branch divergence,
and offers explicit actions: abort merge / complete merge / discard staged /
hard-sync to a chosen revision.

## Why it matters

- The misleading "not found" sends users down a connectivity/reinstall rabbit hole for
  what is actually a local, fully recoverable merge state (remote was healthy the whole
  time — the "incoming" sig WAS the healthy remote head).
- Recovery currently requires CLI spelunking that most UEFN creators won't know:
  diagnose via `lore status`, then fresh `lore clone urcs://…/<repoId> <newDir>
  --branch main` from the intact remote.

## Secondary issue (same area)

CLI `lore stage`/`commit` does not detect working-tree edits made outside the editor
("No changes staged" even after a file modification) — commits appear to be
editor-driven only. If CLI commit is not intended to be supported, `lore commit`
should say so rather than silently no-op; if it is intended, it needs working-tree
change detection.

## Attachments to include on submission

- `lore status` output from the wedged repo (corrupt local dir preserved on EROS as a
  bug artifact — the original CCA project dir, pre-recovery).
- Screenshot of the RC panel "not found" state (re-openable from the preserved dir).
