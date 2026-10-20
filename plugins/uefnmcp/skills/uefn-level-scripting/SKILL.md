---
name: uefn-level-scripting
description: Edit a UEFN level from Python through the uefn-mcp relay — place devices, move actor clusters, wire Verse @editable references, and verify the changes actually reached disk. Use whenever changing actors programmatically instead of by hand in the editor, and especially before trusting that a save succeeded.
---

# Scripting level edits in UEFN

**When to use:** changing actors programmatically instead of by hand, and especially before trusting that a save succeeded.

Call hosted MCP tools `list_skills` / `get_skill('uefn-level-scripting')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Object-typed `@editable` writes stay on this client: `bind_verse_editable_reference` / `inspect_verse_editable_reference`.

**Known issue (FORT-1176314, Unconfirmed):** Guard Spawner guards with chrome weapons or the Unstable Bow lose the weapon on switch or upgrade. Details: `get_skill('uefn-level-scripting')`.
