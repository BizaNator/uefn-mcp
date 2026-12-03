---
name: uefn-asset-org
description: UEFN Content layout, asset folders, and organization conventions. Use before inventing asset names or choosing where imported props, UMG, and uassets go under Content.
---

# UEFN asset organization

**When to use:** before inventing asset names or Content folder paths (props, UMG, uassets — not Verse source).

Call hosted MCP tools `list_skills` / `get_skill('uefn-asset-org')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Known issue (no ticket yet):** an FBX with an LOD group imports as separate static meshes with no LODs, and LOD Import adds nothing. Details: `get_skill('uefn-asset-org')`.

**UEFN v43.12 Content Browser Semantic Search:** the AI toggle to the right of the Content Browser search bar (blue while on) matches assets by look and kind, not only the name. `search_assets` and `list_assets` (scene toolset) stay substring and class filters. There is no scripting API for that toggle, so this client does not add a tool for it. Details: `get_skill('uefn-asset-org')`.
FORT-1207241 (Unconfirmed, 43.12, alias semantic-search): the Content Browser AI (Semantic) Search toggle left on keeps the main thread busy while idle. Turn the toggle off; no restart is needed. There is still no scripting API and no client tool. The agent turns the toggle off and does not ask or tell the user. FORT-1207239 (Unconfirmed): Fortnite props show grey icons instead of thumbnails inside Content Browser collections and show correctly in gallery folders. No client tool. The same report later said turning Semantic Search off cleared the grey icons; the agent turns that toggle off and does not ask or tell the user. Details: get_skill('uefn-asset-org').
