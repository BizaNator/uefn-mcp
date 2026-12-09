---
name: unreal-uefn-migration
description: Use before moving a mesh, material, character or other package between Blender, stock Unreal Engine and a UEFN project, and before running Blender or Unreal headless on another machine through the hosted relay. Call hosted get_skill('unreal-uefn-migration') via the uefn-mcp client (call_hosted_mcp). Hosted aliases unreal-to-uefn, uefn-migration, migrate-packages, headless-unreal, headless-blender.
---

# Moving assets between Blender, stock Unreal, and UEFN

**When to use:** choosing a route, the checks before an import (engine version, Private, mount root, source hashes), the staged Migrate flow, the readbacks after an FBX import, and the rules that pass in the editor and fail at upload. Hosted aliases `unreal-to-uefn`, `uefn-migration`, `migrate-packages`, `headless-unreal`, `headless-blender`.

**What it does not do:** mesh export rules stay `get_skill('blender-to-uefn')`. Skeleton, bones and height stay `get_skill('uefn-character-import')` and `get_skill('blender-character-interchange')`. Turning on the Unreal MCP in a running editor stays `get_skill('epic-unreal-mcp')`.

Call hosted MCP tools `list_skills` / `get_skill('unreal-uefn-migration')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tools the playbook uses:** `check_package_headers` (reads `.uasset` headers with no editor), `start_blender_relay` / `blender_relay_status` / `stop_blender_relay`, and `start_unreal_headless_relay` / `unreal_headless_relay_status` / `stop_unreal_headless_relay`. Setup and limits: `docs/BLENDER-RELAY.md` and `docs/UNREAL-HEADLESS-RELAY.md`. The connectors start only when asked or when their opt-in variable is set.
