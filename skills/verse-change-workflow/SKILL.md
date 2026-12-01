---
name: verse-change-workflow
description: Workflow for any request that ends in Verse or device wiring — intent gate (CLEAR or AMBIGUOUS), short plan, verify_verse_calls + compile_check (+ compile_project), then a two-part review (did it do what was asked, does it follow the rules). Playbook is hosted get_skill('verse-change-workflow').
---

# Verse change workflow

**When to use:** before writing or changing Verse or level wiring for a request, and before telling the user it is done.

**What it covers:** turning a request into checkable acceptance criteria, when to ask instead of guessing, the verify/compile order, and the separate intent and rules reviews.

Call hosted MCP tools `list_skills` / `get_skill('verse-change-workflow')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill`. Tool choice per step: `get_skill('uefn-tool-contracts')`.

**Verse-only push (FORT-1196365, 43.00/43.10):** `push_verse_changes` reads the editor log for that push. `Pushing Verse-only changes leaked objects...` sets `leaked_objects: true` and stays successful. Relaunch the session or do a full Push Changes. Details: `get_skill('verse-change-workflow')` and `get_skill('uefn-verse-pitfalls')`.

**Scene Graph component push (FORT-1198903, Unconfirmed):** `push_verse_changes` stays successful. When the push changed a component class it sets `stale_components_possible`. Components created before the push keep old code and fail casts and `FindDescendantComponents` until the Fortnite client is closed. Restart the session or close the client before testing those casts. When the changed files are not visible, the same note is on `guidance`. Details: `get_skill('uefn-verse-pitfalls')` and `get_skill('uefn-scene-building')`.

**Array literal inference (FORT-1204794, Unconfirmed, UEFN 43.12):** two subclasses that share a base class and the same interface make `array{A, B}` infer `[]comparable` or `[]any`. A `[]base` annotation does not fix it. Assign the first element to a variable typed as the base, then build the array from that value. No local scan. Details: `get_skill('uefn-verse-pitfalls')`.
