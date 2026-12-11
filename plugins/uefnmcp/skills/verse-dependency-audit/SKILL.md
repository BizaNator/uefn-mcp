---
name: verse-dependency-audit
description: "Map a project's Verse dependencies (who calls, uses, subscribes to, or would be affected by a symbol; cycles; layer rules; a first-session project brief). Use before reading every .verse file by hand or before deleting or moving Verse code. Hosted playbook; local graph toolset."
---

# Verse dependency audit

**When to use:** "what uses this?", "why does A depend on B?", "what breaks if I change this?", cycles between folders, layer rules, or learning a project at the start of a session.

Call hosted MCP `list_skills`, then `get_skill('verse-dependency-audit')` through `call_hosted_mcp` for the full playbook. Do not invent parallel flows.

MCP: `enable_toolset('graph')` (off by default), then:

- `verse_graph_bootstrap`: index plus a reusable project brief (modules, Verse devices with `@editable` fields and subscriptions, and placed devices when the editor relay answers). Placed Verse devices are `VerseDevice_C` wrappers; the brief resolves each to its Verse class and reads `@editable` values back. Actors on unloaded data layers are only counted. Run once per session before studying files by hand.
- `verse_graph_search`, `verse_graph_symbol`, `verse_graph_traverse`, `verse_graph_explain`, `verse_graph_impact`, `verse_graph_audit`.
- `verse_graph_open_panel`: Graph and Dependency audit panel in Claude, Codex and ChatGPT; text summary elsewhere.

The parser runs on this PC and writes SQLite under `%LOCALAPPDATA%/uefn-mcp/verse-graph/`. No code is uploaded.

## Verse graph in the uefnmcp portal

Each Studio project has a Verse graph page in the uefnmcp portal. Everyone in that project's Studio can see it. To put the current graph there:

1. Run `verse_graph_index` and note its refresh time in UTC. Save the result of `verse_graph_open_panel`, or its `structuredContent`, to a local file such as `panel.json`.
2. Build the snapshot from the client folder. Pass the index time and the source revision: a full 40-character Git SHA, a Perforce changelist, or a SHA-256 of the source.

   ```
   node scripts/project-verse-graph-snapshot.mjs panel.json 2026-12-10T21:30:00Z p4 12345 > snapshot.json
   ```

   The script keeps symbol labels, dependency resolution and bounded audit findings. It leaves out source, file paths, signatures and policy text, and it labels file and folder nodes `file_<id>` and `folder_<id>`.
3. Confirm that the indexed local project is the same project registered in the target Studio. Use that Studio’s exact `org_id` and the registered `project_id` rather than a folder or display name. Publish it with `call_hosted_mcp`, using tool `studio_verse_graph_share` and args `{ org_id, project_id, request_id, expected_revision, snapshot }`. Use the revision shown for the project, or 0 if nothing has been published yet. Use a new `request_id` for each new snapshot, and retry a lost result with the same `request_id` and arguments.

**It is a heuristic parser, not the Verse compiler.** Every edge is `resolved`, `guessed`, `ambiguous` or `unknown`. Treat `guessed` as a lead, `ambiguous` as "one of these", and `unknown` as "not seen" (often Epic API: check with `get_symbol`). Editor bindings, device wiring, asset references and reflection are not in the graph. Results never say "unused"; they say "unreachable under policy". Confirm with `compile_check` and the editor before deleting or moving anything.
