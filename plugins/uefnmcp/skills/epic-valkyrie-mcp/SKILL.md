---
name: epic-valkyrie-mcp
description: Use Epic's built-in UEFN MCP server (the Valkyrie toolsets, shipped in Fortnite Ecosystem v42.00) alongside uefn-mcp — connecting it past the port trap, wiring Verse @editable references, editing UMG widget trees, binding Verse event fields to UMG, driving pushes/playtests, and the 43.10 Fab Toolset. Use when an agent needs editor capabilities uefn-mcp does not provide, when Epic's MCP returns 500s, or when a dialog used to stall MCP.
---

# Epic's built-in UEFN MCP (Valkyrie toolsets)

**When to use:** Epic's in-editor MCP (Valkyrie) — connect past the port trap, wire Verse `@editable`s, edit UMG widget trees, bind a Verse event field to UMG, or drive pushes/playtests. Complementary to uefn-mcp, not a replacement.

Call hosted MCP tools `list_skills` / `get_skill('epic-valkyrie-mcp')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Object-typed `@editable` writes stay on this client: `bind_verse_editable_reference` / `inspect_verse_editable_reference`; arrays of native refs (`[]creative_prop`, `[]trigger_device`) use `bind_verse_editable_reference_array` (SetDeviceProperty with actor paths and ObjectTools.set_properties leave them empty).

**42.30:** Epic MCP can bind a Verse event field to a UMG widget. Dialog popups no longer stall MCP waiting for user input.

**43.00:** `call_epic_mcp` `action=instructions` reads initialize instructions when the server sends them (omitted before 43.00; a reconnect does not add them). Pass `toolset_name` and `tool_name` separately; the relay splits a dotted `tool_name` only when `toolset_name` is absent. MCP settings are reported under Editor Settings. Offline schema lookup without an editor is core `get_epic_tool_catalog` (snapshot, not live availability; native `access_mode` is not a permission, and a Get/List name can still be `execute`). Before execute, take names from `call_epic_mcp` `action=list`. Not run against a live 43.00 editor. Details: `get_skill('epic-valkyrie-mcp')` → 43.00.

**43.10:** Epic MCP adds a Fab Toolset. Names come from `call_epic_mcp` `action=list` on the live editor. Search, listing details, library reads, and free installs run. A paid license purchase stays on `UEFN_MCP_AUTONOMY_SPEND` (default confirm). Details: `get_skill('epic-valkyrie-mcp')` → 43.10. Not run against a live 43.10 editor.

If Epic's `list_toolsets` omits `ValkyrieToolset.EntityToolset`, fetch the hosted checks first: `call_hosted_mcp` with `get_skill('epic-valkyrie-mcp')` and `get_skill('uefn-mcp-connectivity')`. uefn-mcp `enable_toolset` only toggles this client's tool groups. When `ValkyrieToolset.ValkyriePythonToolset` is also absent, `describe_toolset` returns not found and enabling Python is unconfirmed.

**Known issue (FORT-1174293, 42.40; Closed as Fixed Oct 21, 2026, update UEFN first):** UEFN can crash in `python311.dll` about 1 s after `VerseBuild: SUCCESS` when `VerseToolset.BuildAll` follows a burst of `VerseToolset.WriteFile` calls through Epic's MCP. The build worked; this is not a compile error. Pace or batch the writes and call `BuildAll` on its own. UEFN bundles its own Python 3.11.8, so never tell users to change their system Python. Epic asks for the CrashGUID; collect it from `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Crashes`. Details: `get_skill('epic-valkyrie-mcp')` → Known issues.

**Known issue (FORT-1205554, Unconfirmed, 43.12):** `EXCEPTION_ACCESS_VIOLATION` during or after `VerseToolset.BuildAll` over the editor MCP. `parse_editor_crash` returns the callstack and the recovery (save, close Fortnite, `launch_editor`, retry the build). The agent performs it and never asks or tells the user. Details: `get_skill('epic-valkyrie-mcp')`.

**Current native discovery:** `refresh_editor_tools` publishes installed first-class `epic_` / `unreal_` schemas; `discover_editor_capabilities` reads instructions and a filtered catalog. Hosted MCP also exposes the captured 43.00 catalog through the authenticated project/machine `_relay` queue. Read `get_skill('uefn-production-loops')` for direct native calls and `get_skill('uefn-playtesting')` for the hosted/local runner boundary. A captured schema is not an installed-editor or execution receipt. LLM session practice (hosted aliases llm-session, epic-mcp-prompts) stays in this skill. Python batching is `get_skill('uefn-python-scripting')` (`route_python_script`). Epic announced Unreal Assistant and expanded Python APIs for UEFN (aliases `unreal-assistant`, `v44-unreal-assistant`). Check the installed editor for availability. Do not compare them to editor tools. Details: `get_skill('uefn-python-scripting')`. Cinematic and profiling checks still call `discover_editor_capabilities` before native tools and upload private receipts with `upload_playtest_evidence`. The offline catalog is not live proof. Do not auto-execute destructive native tools. Uncertainty is not retried.
