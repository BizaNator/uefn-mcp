---
name: uefn-lore
description: Fortnite / island lore, characters, factions, and continuity. Use when designing modes, themes, or GDDs — look up via hosted search_lore / get_lore_entry. Do not invent lore. Lore team-project Launch Session failures (Failed to stage project for upload, Could not authenticate with Lore servers, Not authorized to access repository) are a likely Creator Portal role issue on get_skill('uefn-lore') and get_skill('uefn-epic-update-troubleshooting').
---

# UEFN lore

**When to use:** concept / theme / lore continuity (characters, factions, constraints) when designing modes, themes, or GDDs. Do not invent lore.

Call hosted MCP tools `list_skills` / `get_skill('uefn-lore')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills`, `get_skill`, `search_lore`, or `get_lore_entry` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

LoreGUI is Biloxi's Lore VCS desktop GUI. A local lore-mcp may still exist on the workstation. Hosted `search_lore` / `get_lore_entry` are public docs + verseisland knowledge cards allowlist — not a LoreGUI search API.

**Lore team-project Launch Session:** "Failed to stage project for upload", "Could not authenticate with Lore servers", or "Not authorized to access repository" is a likely Creator Portal role issue. Collaborator or Admin can update; Publisher-only cannot update. Check the role with computer use where the portal is reachable and record the role. Changing the role is a permission gate: the role needed is Collaborator or Admin. Clearing ValkyrieUploadTemp alone did not fix it. Details: `get_skill('uefn-lore')` and `get_skill('uefn-epic-update-troubleshooting')`.
