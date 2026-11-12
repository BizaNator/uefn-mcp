---
name: uefn-scene-building
description: Build a UEFN lesson/tutorial scene in the live editor (place Fortnite prefabs + devices, theme it, save, screenshot). Use for Scene Graph prefabs, scene events, and LUF transforms, the 42.30 client OnReceive change (ignored and logged), and 43.10 camera modifier stacks plus experimental Perception. Also for known issues with a custom Verse Scene Graph component, staged .verse cooks, and the 42.30 keyframed-entity camera. Building grid, piece sizes, and galleries are the child skill uefn-building.
---

# UEFN scene-building pipeline

**When to use:** building sample maps/scenes for lessons or capstone islands in the live editor (place, theme, save, screenshot), and for Scene Graph prefab composition, scene events, and LUF transforms, or when a custom Scene Graph component, a staged Verse cook, or a keyframed camera misbehaves, or when Scene Graph OnReceive no longer runs on the client. Corpus/article publishing is Verse Island, not this client.

**Not for:** Fortnite building-grid metrics, piece sizes, and galleries (`get_skill('uefn-building')`). Programmatic level edits are the sibling `get_skill('uefn-level-scripting')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-building')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Child pointers: `get_skill('uefn-building')` (grid, pieces, galleries; breakable GlassProvider glass missing in sessions is FORT-1175079, Unconfirmed — treat it as unreliable); `get_skill('uefn-scene-graph-kits')` (kits as entity trees, per-entity materials, motion, runtime assembly).

Playtest pawn: park the camera a few meters back and above the target (clear of floor/device collision), then `teleport_player_to_viewport` (`ensure_editor_keybinds` installs Ctrl+Alt+F8).

Publish a picture with `enable_toolset('scene')` then `share_screenshot` (`source=viewport`, or `source=path` for an existing `.png` / `.jpg` / `.jpeg` / `.webp` up to 10 MB). The link is public to anyone who has it and expires. `delete_shared_screenshot` removes it. Sign-in is the same hosted OAuth as `search_hosted_kb` (a `uefn_sk_*` key is CI-only). This client does not hold R2 or Cloudflare credentials. `take_screenshot` returns the image inline and publishes only with `share=true`. Always set `title`, a one-line `description`, and a few `tags`; file it with `project_id` (canonical project id) and/or `gallery` (area or subject, reuse a name from `list_shared_screenshots`), plus `studio_gallery` on shared Studio projects. Organize with `update_shared_screenshot` and `manage_screenshot_galleries` (`scope=studio`: viewers read, editors add their own shares, owners delete) instead of asking the user. Pak icons: `extract_pak_icons` writes PNGs on this machine (`out`, or `UEFNMCP_PAK_OUT`, or `<island>/.uefn-mcp/pak-extract/<class>`). `dry_run` and a local extract both need a local CUE4Parse AssetExtractor (`UEFNMCP_PAK_EXTRACTOR`: an executable, or a directory with `extract_assets.cmd`, `extract_assets.sh`, or `AssetExtractor`). This client does not ship that binary. Build it from the AssetExtractor project. `docs/PAK-EXTRACTOR.md` and `client/extract_assets.sh` (`client/extract_assets.cmd` on Windows) describe the CLI, the user-supplied AES key, the matching `.usmap`, and the message when the binary is missing. `dry_run` lists planned paths and `pak-extract/<class>/<slug>.png` keys and writes nothing. `upload=true` is optional and POSTs each PNG (at most 4 MB) to `/mcp-api/pak-extract/<class>/<slug>` only when hosted sign-in already exists; a missing route or sign-in skips upload and the local extract still succeeds. Icons only; skeletons, character meshes, and materials are later scope.

Before inventing SG custom items (Beta v40.20) → `get_skill('uefn-itemization')`. Custom weapons / Armory / `held_item_template` → `get_skill('uefn-custom-weapons')`. Inventory / hotbars → `get_skill('uefn-inventory')`.

**Known issue (FORT-1149996, To Do):** A custom Verse Scene Graph component pulls the whole compiled Verse binary into live memory.

**Known issue (community-measured, no Epic ticket):** Cooking `/ExampleProject` fails when many `.verse` files are staged (`candidate_handler_too_many_staged_files`): measured cap between 969 and 987 (community-measured; no Epic ticket or doc), not total files or assets. Check `check_verse_file_budget` (session, budget 950); `get_session_diagnostics` reports `launchFailure` and the count. **Known issue (no ticket yet):** `FindSweepHits` with a `collision_box` volume has been reported to sweep a flat plane (Extents {25,25,25} along Up acts as if Left were 0); check it in the Chaos Visual Debugger with Draw Sweep Queries on.

**42.30 camera (FORT-1164690, Ready for QA as of 2026-10-05):** A camera on a keyframed entity renders about one frame behind the mesh. Regression from 42.20. **42.30 OnReceive:** Scene Graph OnReceive on the client is ignored and logged (no crash). Rework any setup that depended on that client invocation. Inventory hop: `get_skill('uefn-inventory')`. **43.10:** experimental Scene Graph camera modifier stack and Perception (sight, hearing, touch; cannot publish yet) stay `get_skill('uefn-scene-building')`. Fixed Angle, Fixed Point, and Orbit are replaced by the small-piece modifiers. A user `camera_modifier` moves the camera stack to the server. Loot pools: `get_skill('uefn-inventory')`.
