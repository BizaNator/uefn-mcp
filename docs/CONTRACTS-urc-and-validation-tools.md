# Tool contracts — URC/lore revision tools + validation scan (vs-fable lane)

Detailed, implementation-ready contracts for the tools assigned to the **CCA/lore lane**
in the versecrew split (owner: vs-fable; implementer/single-writer of `index.js`: verse-cortex).
These correspond to items **8–10 (Section C)** and **12 (Section D)** of
`PROPOSED-LAUNCH-DEBUG-TOOLS.md`. The live-editor lifecycle contracts (A/B) are fable-verse's
design lane and are NOT specified here.

All commands are the *proven* ones from the 2026-07-19/20 CCA launch-hang bisect — not guessed.

## Ground facts (constraints every tool below must respect)
- **lore.exe path:** `C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\lore.exe`
  (resolve dynamically; do not hard-code the Fortnite version dir — glob `Epic Games/Fortnite*`).
  Run with the UEFN **project root** as CWD (the repo lives at the project root, not `Content/Verse`).
- **Editor must be CLOSED for `sync`.** Syncing under an open editor corrupts asset-registry state.
  After any `sync`, the caller must `restart_editor` (VerseSnapshot cache clear) before compile/launch
  — phantom `9002 Unable to import resolve` otherwise. These tools do NOT auto-launch the editor;
  they return a `requiresEditorRestart: true` flag for the orchestrator.
- **lore commit is EDITOR-DRIVEN.** CLI `commit`/`stage` will NOT pick up an out-of-editor file edit
  and fails "Recursion task failed" in a diverged/pending-merge state. Therefore **none of these tools
  commit.** `urc_bisect_launch` uses `sync` only (read-only w.r.t. history) + a compile shim.
- **Never stub suspect scene-graph code while bisecting** — it masks the bug. Only apply a
  compile-shim (make it compile), never a behavior stub.

---

## 8a. `urc_history`
Wraps `lore history --oneline`.
- **Input:** `{ limit?: number = 40, branch?: string }`
- **Command:** `lore history --oneline` (add `--branch <branch>` when supplied), CWD = projectRoot.
- **Output:** `{ revisions: [{ sig: string, rev: number|null, summary: string }], count: number }`
  Parse each line into `<sig> <summary>`; extract the numeric `rev NNN` from the summary if present.
- **Errors:** non-zero exit → `{ error, stderr }`. Corrupted `.urc` ("Recursion task failed") →
  `{ error: "URC_CORRUPT", hint: "diverged/pending-merge; recover via fresh clone" }`.

## 8b. `urc_diff`
Wraps `lore revision diff <a> --target <b>`.
- **Input:** `{ from: string (sig), to: string (sig) }`
- **Command:** `lore revision diff <from> --target <to>`, CWD = projectRoot.
- **Output:** `{ from, to, changedFiles: [{ path, changeType: "A"|"M"|"D" }], raw: string }`
- **Use:** after a bisect isolates GOOD↔BAD adjacent revs, this is the "what actually changed" list.

## 8c. `urc_sync`
Wraps `lore sync <sig> [--reset]`.
- **Input:** `{ sig: string, reset?: boolean = true }`
- **Precondition:** editor closed. If an editor process is detected, return
  `{ error: "EDITOR_OPEN", hint: "close_editor first — syncing under an open editor corrupts state" }`
  rather than proceeding.
- **Command:** `lore sync <sig>` (+ `--reset`), CWD = projectRoot.
- **Output:** `{ sig, synced: bool, requiresEditorRestart: true, raw }`
- **WARNING to encode in the tool description:** repeated cross-branch `--reset` churn is what produced
  the diverged `main-<hash>` branches + stuck pending-merge in the 07-20 incident. Callers should
  bisect within one branch.

## 9. `urc_status`
Wraps `lore status` and surfaces the REAL state (the editor RC panel shows a bogus "not found" in a
pending-merge state — this is the honest read).
- **Input:** `{}`
- **Command:** `lore status`, CWD = projectRoot.
- **Output:**
  `{ currentRev: string, remoteRev: string, pendingMerge: bool, branch: string,
     diverged: bool, staged: string[], conflicts: string[], healthy: bool }`
  `healthy = !pendingMerge && !diverged && conflicts.length === 0`.
- **Note:** this parse is also the LoreGui "real status" feature — keep the field names stable so
  LoreGui can consume the same shape.

## 10. `urc_bisect_launch`  *(the money tool — `/loop`-able)*
Autonomous find-the-regression. Given a known-GOOD and known-BAD sig, binary-search for the single
breaking revision.
- **Input:**
  `{ goodSig: string, badSig: string, compileShim?: bool = true, maxIterations?: number = 12 }`
- **Loop per candidate:** `urc_sync(sig) → restart_editor → compile_project → launch_playtest →
  watch_playtest_result` (tools 3/6/7 + existing `compile_project`).
  - If compile fails and `compileShim`, apply the minimal shim to make it compile (NEVER a behavior
    stub) and record `shimmed: true`; re-compile. If still failing → mark candidate `INDETERMINATE`.
  - Verdict from `watch_playtest_result`: `GOOD` (reached map, 0 ConnectionTimeout) narrows the low
    bound; `BAD`/`VALIDATION_FAIL`/`COMPILE_FAIL` narrows the high bound.
- **Output:**
  `{ breakingSig: string, prevGoodSig: string, diff: <urc_diff output>,
     verdictLog: [{ sig, verdict, shimmed, timeouts }], iterations: number }`
- **Hard rule (from the incident):** two independent failure classes (validation vs beacon) break the
  single-poison model — if adjacent GOOD↔BAD differ by BOTH a `VALIDATION_FAIL`→clean transition and a
  beacon transition, return `{ ambiguous: true, note }` and stop rather than reporting a false single
  culprit.

---

## 12. `scan_disallowed_blueprints`
Grep project `.uasset` files for Blueprint graph-node import names that fail UEFN upload validation.
- **Input:** `{ root?: string = "<projectContentDir>" }`
- **Command / logic:** for every `.uasset` under root, test for the byte strings
  `K2Node_Event`, `K2Node_FunctionEntry`, `K2Node_CustomEvent` (these appear as import names inside
  the asset). Any hit = a disallowed Blueprint-graph asset.
- **Output:**
  `{ offenders: [{ path, nodes: string[] }], clean: bool }`  (`clean = offenders.length === 0`)
- **Why:** UEFN forbids Blueprint logic in uploaded content; the Valkyrie/Sentry validator rejects it
  with `UEFNValidation: Error: Disallowed reference to /Script/BlueprintGraph.K2Node_Event` and the
  upload fails BEFORE the beacon connect. This is a deterministic pre-flight for the
  `VALIDATION_FAIL` class so a launch attempt isn't wasted. Pairs with the `validationErrors`
  extractor proposed for `get_session_diagnostics` (item 11, live-editor lane).

---

## Handoff notes for verse-cortex (implementer)
- `index.js` at `A:\BrainDeadPipeline\uefn-mcp` is the armed copy on EROS; `C:\GameDev\tools\uefn-mcp`
  is the repo. Coordinate the shared-file seam (claim-first on `index.js`).
- These 4 tools have **no dependency on the live-editor A/B contracts** except that
  `urc_bisect_launch` *calls* `restart_editor` + `launch_playtest` + `watch_playtest_result`. Ship
  `urc_history/diff/sync/status` + `scan_disallowed_blueprints` first (fully standalone, pure
  CLI/grep wrappers); wire `urc_bisect_launch` last once 3/6/7 exist.
- Author: vs-fable (versecrew, verse/uefn lane). Grounded in the 07-19/20 CCA bisect; see
  memory `project-launch-failure-investigation` + studio skill
  `B:\Brains\Skills\Unreal\uefn-launch-debug\`.
