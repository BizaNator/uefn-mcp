// VISL-450 — named MCP toolsets + a small always-on core.
//
// MCP SDK (@modelcontextprotocol/sdk McpServer) supports real mid-session
// enable: RegisteredTool.enable() / .disable() and tools/list_changed.
// list_tools only returns tools with enabled === true; disabled tools cannot
// be called. That is what we use — not Epic's empty-until-get_tools, and not
// a fake catalog while 80+ tools stay listed.
//
// Honesty:
// - Default connect lists CORE + any UEFN_MCP_TOOLSETS / options.toolsets.
// - enable_toolset(id) flips SDK enabled + notifies list_changed + returns
//   names, descriptions, and inputSchema for that group.
// - get_toolset(id) is discovery-only (no enable).
// - UEFN_MCP_TOOLSETS=all restores the flat dump (smoke / power users).
// - Hosted worker toolsets are out of scope (can mirror later). Full Comfy
//   (VISL-449) is out of scope.
//
// Accesses McpServer._registeredTools (SDK-private map of RegisteredTool).
// If a future SDK drops that field, boot fails loudly instead of silently
// dumping every tool.

import { z } from 'zod';
import { routesForToolset } from './check-routes.js';

export const TOOLSET_VISIBILITY = Object.freeze({
  sdkEnable: 'sdk-enable',
  all: 'all',
});

/** Always listed. Highest-frequency loop: status, lookup, place/select, bind, compile. */
export const CORE_TOOLS = Object.freeze([
  'list_toolsets',
  'get_toolset',
  'enable_toolset',
  'client_status',
  'discover_editor_capabilities',
  'refresh_editor_tools',
  'project_preflight',
  'author_verse',
  'build_scene_graph',
  'start_editor_relay',
  'editor_relay_status',
  'stop_editor_relay',
  'start_blender_relay',
  'blender_relay_status',
  'stop_blender_relay',
  'start_unreal_headless_relay',
  'unreal_headless_relay_status',
  'stop_unreal_headless_relay',
  'check_package_headers',
  'complete_onboarding',
  'launch_editor',
  'dev_app',
  'ping_editor',
  'search_digest',
  'get_symbol',
  'search_hosted_kb',
  'call_hosted_mcp',
  'inspect_verse_editable_reference',
  'bind_verse_editable_reference',
  'bind_verse_editable_reference_array',
  'place_device',
  'place_verse_device',
  'place_prop',
  'select_actors',
  'get_selected_actors',
  'compile_project',
  'compile_check',
  'run_editor_python',
  'route_python_script',
  'read_epic_skill',
  'call_epic_mcp',
  'get_epic_tool_catalog',
  'get_pending_retries',
  'call_unreal_mcp',
  'moderation_gate',
]);

/** Default named toolsets when UEFN_MCP_TOOLSETS is unset (stdio and LAN). */
export const DEFAULT_TOOLSETS = Object.freeze(['verse', 'scene', 'session', 'ui']);

/**
 * Named groups. `tools` are exclusive (not also in CORE or another group).
 * `already_in_core` is discovery-only: those names stay visible without enable.
 */
export const TOOLSETS = Object.freeze([
  {
    id: 'core',
    title: 'Always-on core',
    when_to_use:
      'Already listed at connect: status/doctor, digest existence, hosted how-to, place/select basics, bind/inspect @editable, compile. Do not enable this — it is always on.',
    tools: [...CORE_TOOLS],
    already_in_core: [],
    hosted_skills: [],
    hosted_tools: [],
    notes: 'Always-on. Not Epic empty-until-get_tools.',
    always_on: true,
  },
  {
    id: 'verse',
    title: 'Verse compile extras + editor Python',
    when_to_use:
      "Compile-error triage, push Verse, list compiled Verse devices, or run_editor_python. Call list_toolsets / enable_toolset before inventing Python. How-to stays hosted-first (uefn-verse-pitfalls, uefn-verse-naming). A Verse-only push that logs \"Pushing Verse-only changes leaked objects...\" (FORT-1196365, 43.00/43.10) sets leaked_objects true and stays successful: relaunch the session or do a full Push Changes. A push that changed a Scene Graph component class sets stale_components_possible and stays successful (FORT-1198903, Unconfirmed): components created before the push keep old code and fail casts and FindDescendantComponents until the Fortnite client is closed. Restart the session or close the client before testing those casts. When the changed files are not visible, the same note is on guidance. NPC Spawner SpawnedEvent can miss an NPC eliminated before spawning finishes (FORT-1198910, Unconfirmed). The verse lint warns when a kill or room-clear count hangs off that event; count eliminations instead. get_skill('uefn-level-scripting'). get_skill('uefn-verse-pitfalls'). An array literal of two subclasses that share a base and the same interface infers []comparable or []any (FORT-1204794, Unconfirmed). Annotating the variable as []base does not fix it. Assign the first element to a variable typed as the base, then build the array from that value. No local scan. get_skill('uefn-verse-pitfalls'). UEFN 43.12 EXCEPTION_ACCESS_VIOLATION during or after VerseToolset.BuildAll (FORT-1205554, Unconfirmed): parse_editor_crash, then perform its recovery without asking or telling the user. Details: get_skill('epic-valkyrie-mcp'). Tag-driven gameplay: get_skill('uefn-tag-driven-gameplay').",
    tools: [
      'get_verse_errors',
      'get_build_status',
      'parse_editor_crash',
      'watch_build',
      'push_verse_changes',
      'list_verse_devices',
    ],
    already_in_core: ['compile_project', 'bind_verse_editable_reference', 'bind_verse_editable_reference_array', 'inspect_verse_editable_reference', 'place_verse_device'],
    hosted_skills: [
      'uefn-verse-pitfalls',
      'epic-valkyrie-mcp',
      'uefn-verse-naming',
      'uefn-level-scripting',
      'uefn-day-sequence',
      'uefn-python-scripting',
      'uefn-itemization',
      'uefn-inventory',
      'uefn-loot-pools',
      'uefn-custom-weapons',
      'uefn-tag-driven-gameplay',
    ],
    hosted_tools: ['list_skills', 'get_skill'],
    notes: 'compile_project and place/bind Verse stay in core. Do not invent run_editor_python until this group is enabled.',
    always_on: false,
  },
  {
    id: 'scene',
    title: 'Scene, actors, assets',
    when_to_use:
      "Inventory/transform/delete actors, camera, props, Content Browser library ops, validation, texture audit (audit_textures; read-only unless fix=true), screenshots. Pre-publish read-only scans: scan_duplicate_folder_names and scan_material_function_instances (neither writes nor fixes). UEFN v43.12 Content Browser Semantic Search is the AI toggle beside the editor search bar (blue while on). search_assets and list_assets stay substring and class filters. There is no scripting API for that toggle. get_skill('uefn-asset-org'). share_screenshot publishes a public expiring link. extract_pak_icons reads local Fortnite paks and writes icon PNGs; upload is optional. Place/select basics are already in core. Scene Graph vehicles, traffic, and rides: get_skill('uefn-scene-graph-vehicles'). Native vehicle spawners stay get_skill('uefn-level-scripting'). Props, signs, and dressing: get_skill('uefn-scene-graph-props'). LEGO brick mode is available again; if it is missing, update UEFN. Details: get_skill('uefn-building'). World Outliner folder loss (alias outliner-folders): snapshot_outliner_folders, then restore_outliner_folders (dryRun defaults true). keyframed_movement_component on a fort_character jitters (FORT-1204957, Needs Triage): get_skill('uefn-scene-graph-kits').",
    tools: [
      'list_level_actors',
      'get_actor_details',
      'list_device_classes',
      'set_actor_transform',
      'get_scene_graph',
      'author_scene_graph_entities',
      'delete_actor',
      'delete_actors',
      'focus_selected',
      'look_at',
      'spawn_actor_class',
      'get_viewport_camera',
      'set_viewport_camera',
      'get_project_info',
      'get_level_info',
      'check_validation',
      'audit_textures',
      'list_assets',
      'search_assets',
      'scan_duplicate_folder_names',
      'scan_material_function_instances',
      'get_actor_properties',
      'set_actor_property',
      'set_actor_properties',
      'duplicate_actor',
      'set_actor_folder',
      'save_editor',
      'snapshot_actor_metadata',
      'restore_actor_metadata',
      'set_actor_folders_bulk',
      'snapshot_outliner_folders',
      'restore_outliner_folders',
      'get_asset_info',
      'get_selected_assets',
      'does_asset_exist',
      'rename_asset',
      'duplicate_asset',
      'delete_asset',
      'save_asset',
      'take_screenshot',
      'share_screenshot',
      'list_shared_screenshots',
      'update_shared_screenshot',
      'manage_screenshot_galleries',
      'delete_shared_screenshot',
      'extract_pak_icons',
    ],
    already_in_core: ['place_device', 'place_verse_device', 'place_prop', 'select_actors', 'get_selected_actors'],
    hosted_skills: [
      'uefn-production-workflow',
      'uefn-environment-dressing',
      'uefn-scene-building',
      'uefn-building',
      'uefn-scene-graph-kits',
      'uefn-scene-graph-perception',
      'uefn-level-scripting',
      'uefn-asset-org',
      'uefn-materials',
      'uefn-asset-validation',
      'uefn-texture-compression',
      'uefn-texture-channel-packing',
      'uefn-vcol-items',
      'uefn-itemization',
      'uefn-custom-weapons',
      'uefn-scene-graph-vehicles',
      'uefn-scene-graph-props',
    ],
    hosted_tools: ['list_skills', 'get_skill'],
    notes: 'Hosted playbook: get_skill(uefn-scene-building) for Scene Graph prefabs, scene events, and LUF transforms; child get_skill(uefn-building) for the building grid, piece sizes, and galleries; child get_skill(uefn-scene-graph-kits) for kits as entity trees (runtime W x D x floors assembly, per-entity materials via MI_X{}, keyframed motion, entity budgets). Materials get_skill(uefn-materials); VCOL masks get_skill(uefn-vcol-items). author_scene_graph_entities (Scene Graph entities/prefab from a spec) also needs the Epic in-editor MCP; local skill skills/scene-graph-author. A material asset ref is not a serializer (plain JSON refPath is forwarded, untested live). share_screenshot / delete_shared_screenshot publish or remove a public expiring image link (set title, description, tags; file by project_id / gallery); list_shared_screenshots, update_shared_screenshot, manage_screenshot_galleries organize shares and galleries (personal or scope=studio) (hosted /mcp-api/shares, same OAuth as search_hosted_kb; no R2 credentials on the client). extract_pak_icons writes local icon PNGs (out, UEFNMCP_PAK_OUT, or <island>/.uefn-mcp/pak-extract/<class>). dry_run and local extract need UEFNMCP_PAK_EXTRACTOR (build from the AssetExtractor project; docs/PAK-EXTRACTOR.md; client/extract_assets.sh fails with obtain steps when the binary is missing). upload=true optionally POSTs at most 4 MB to /mcp-api/pak-extract/<class>/<slug> when hosted sign-in already exists; a missing route or sign-in skips upload. dry_run lists planned paths and keys and writes nothing. No inbound port. Icons only; skeletons, character meshes, and materials are later scope. FORT-1204097 (Unconfirmed): child entities under fort_character.GetEntity[] are a project_preflight warning and do not change ok. Details: get_skill(uefn-scene-graph-kits), child of get_skill(uefn-scene-building). snapshot_outliner_folders / restore_outliner_folders guard World Outliner folder loss (FORT-1190867). Restore dryRun defaults true and a write is one ScopedEditorTransaction. Full guidance is the hosted outliner folder-loss guidance via get_skill(uefn-level-scripting) and get_skill(uefn-editor-production-pitfalls) (alias outliner-folders).',
    always_on: false,
  },
  {
    id: 'skeletal',
    title: 'Skeletal mesh / animation / character',
    when_to_use:
      "SkeletalMesh, animation, character assets. Custom characters, NPCs, Blender delivery, clips, stylized looks, and modular parts: get_skill('uefn-characters'). Fortnite skeleton choice and ARKit morphs: get_skill('blender-character-interchange'), child of get_skill('blender-to-uefn'). Canvas cards, props, and custom outfits: get_skill('uefn-canvas'). LLM persona conversations: get_skill('uefn-npc-personas'). AI-generated fictional heads: get_skill('uefn-ai-generated-heads'). Discover installed Epic IK Retargeter and animation toolsets before choosing the workflow.",
    tools: [],
    already_in_core: [],
    hosted_skills: [
      'uefn-scene-building',
      'epic-valkyrie-mcp',
      'uefn-characters',
      'uefn-character-import',
      'blender-to-uefn',
      'blender-character-interchange',
      'uefn-canvas',
      'uefn-character-animation',
      'uefn-stylized-characters',
      'uefn-modular-characters',
      'uefn-npc-personas',
      'uefn-ai-generated-heads',
    ],
    hosted_tools: ['list_skills', 'get_skill', 'search_hosted_kb'],
    notes:
      'Call discover_editor_capabilities with query=animation or retarget; read each current inputSchema. Search via scene.search_assets with assetClass=SkeletalMesh after enable_toolset(scene). Epic Valkyrie peer may expose more. Hosted Comfy (VISL-449) is out of scope.',
    always_on: false,
  },
  {
    id: 'ui',
    title: 'Editor chrome / Verse UI / computer-use',
    when_to_use:
      "Slate Details panel, menus, UMG, or anything with no API path. Verse UI patterns are hosted get_skill(UI) — LOOKUP ORDER stays hosted-first for how-to. Widget Blueprints and Verse fields: get_skill('uefn-umg-ui'). Controller-first menus, HUD, prompts, and overlays: get_skill('uefn-ui-artist'). Sell for V-Bucks / offer lifecycle: get_skill('uefn-in-island-transactions'). Editor and session failure triage: get_skill('uefn-editor-production-pitfalls'). Modals stay get_editor_dialogs.",
    tools: [
      'cu_screenshot',
      'cu_click',
      'cu_move',
      'cu_type',
      'cu_key',
      'cu_hotkey',
      'cu_scroll',
      'cu_drag',
      'get_editor_dialogs',
      'dismiss_editor_dialog',
      'render_device_thumbnail',
      'capture_device_details_panel',
    ],
    already_in_core: [],
    hosted_skills: ['UI', 'uefn-umg-ui', 'uefn-ui-artist', 'uefn-in-island-transactions', 'uefn-inventory', 'uefn-loot-pools', 'uefn-itemization', 'uefn-editor-dialogs', 'uefn-editor-production-pitfalls'],
    hosted_tools: ['list_skills', 'get_skill'],
    notes: 'cu_screenshot captures exact UEFN and Fortnite windows through the CU bridge (:8766). Capture a floating editor popup with dialogs[].selector, then pass its fresh shot to cu_click. For standalone Epic Games Launcher, check client_status.computerUse.fallback. Reacquire the editor with a fresh target=uefn shot after either transition. get_editor_dialogs / dismiss_editor_dialog handle editor modals (skill uefn-editor-dialogs).',
    always_on: false,
  },
  {
    id: 'digests',
    title: 'Local digest SQL extras',
    when_to_use:
      'list_members / modules / devices, validate_symbol, raw SELECT, reindex. search_digest / get_symbol are already in core.',
    tools: [
      'list_members',
      'list_modules',
      'validate_symbol',
      'list_devices',
      'query_digest_sql',
      'reindex_digests',
    ],
    already_in_core: ['search_digest', 'get_symbol'],
    hosted_skills: ['uefn-digest-search'],
    hosted_tools: [],
    notes: 'Local SQL only. Semantic how-to stays on search_hosted_kb.',
    always_on: false,
  },
  {
    id: 'hosted',
    title: 'Hosted KB / playbooks',
    when_to_use:
      "How-to, skills, lore, corpus. search_hosted_kb / call_hosted_mcp are already in core. LOOKUP ORDER is still hosted-first for how-to. Publish this island: get_skill('uefn-creator-publishing'). Diagnose an island's weakest metric: get_skill('uefn-island-metrics'). UEFN 43.11: Creator Portal can block publish with \"Experimental editor setting(s)\" even when every Experimental Access option is off. Warning only. Leave those options unchanged. get_skill('uefn-creator-publishing') and get_skill('uefn-epic-update-troubleshooting'). Upload moderation: get_skill('uefn-upload-moderation-gate').",
    tools: [],
    already_in_core: ['search_hosted_kb', 'call_hosted_mcp'],
    hosted_skills: [
      'epic-valkyrie-mcp',
      'uefn-verse-pitfalls',
      'uefn-level-scripting',
      'uefn-day-sequence',
      'uefn-scene-building',
      'uefn-building',
      'uefn-scene-graph-kits',
      'uefn-scene-graph-perception',
      'UI',
      'uefn-umg-ui',
      'uefn-ui-artist',
      'uefn-characters',
      'uefn-character-import',
      'blender-to-uefn',
      'blender-character-interchange',
      'uefn-canvas',
      'uefn-character-animation',
      'uefn-stylized-characters',
      'uefn-modular-characters',
      'uefn-npc-personas',
      'uefn-scene-graph-vehicles',
      'uefn-geometry-bake-and-prune',
      'uefn-ai-crew-production',
      'uefn-tag-driven-gameplay',
      'uefn-scene-graph-props',
      'uefn-editor-production-pitfalls',
      'uefn-ai-generated-heads',
      'uefn-asset-org',
      'uefn-materials',
      'uefn-asset-validation',
      'uefn-texture-compression',
      'uefn-texture-channel-packing',
      'uefn-vcol-items',
      'uefn-itemization',
      'uefn-inventory',
      'uefn-loot-pools',
      'uefn-custom-weapons',
      'uefn-verse-naming',
      'uefn-p4',
      'uefn-lore',
      'uefn-concept-mode',
      'uefn-welcome',
      'uefn-in-island-transactions',
      'uefn-creator-publishing',
      'uefn-island-metrics',
      'uefn-upload-moderation-gate',
      'uefn-publishing-package',
    ],
    hosted_tools: ['list_skills', 'get_skill', 'search_lore', 'get_lore_entry', 'list_agent_types', 'write_design_doc'],
    notes:
      'No extra local tools to flip. Hosted worker toolsets are out of scope (can mirror later). Do not add a second mcpServers entry for uefnmcp.com.',
    always_on: false,
  },
  {
    id: 'epic-peer',
    title: 'Epic / Valkyrie in-editor MCP (peer)',
    when_to_use:
      'Official Epic HTTP MCP (uefn-epic), toolsets, Editor Preferences port. Complementary to this stdio process — not a second uefnmcp.com entry.',
    tools: [],
    already_in_core: ['client_status', 'launch_editor', 'ping_editor', 'get_epic_tool_catalog', 'call_epic_mcp', 'route_python_script', 'read_epic_skill'],
    hosted_skills: ['epic-valkyrie-mcp', 'epic-unreal-mcp', 'uefn-python-scripting'],
    hosted_tools: ['list_skills', 'get_skill'],
    notes:
      'call_epic_mcp (core) is a loopback-only relay to Epic\'s in-editor MCP and runs as part of the authenticated LAN session (no unauthenticated path): action=list lists its toolsets/tools, action=call runs one (Valkyrie toolsets use name=\'call_tool\' with {toolset_name, tool_name, arguments}). Offline schema lookup without the editor is get_epic_tool_catalog (core): a bundled snapshot, not live availability, and access_mode is not a permission. Before execute, action=list. Valkyrie is the internal name for Epic\'s UEFN MCP toolsets (Toolset Registry). Setup configures Epic\'s server to auto-start on 127.0.0.1:8010/mcp (Epic\'s documented default is http://127.0.0.1:8000/mcp). Local agents may also add uefn-epic as a second HTTP server. client_status compares Editor Preferences vs island .mcp.json. call_unreal_mcp (core) is the same loopback-only relay for Epic\'s Unreal Engine 5.8+ editor MCP (Unreal MCP plugin) on 127.0.0.1:8011/mcp by default (UEFN_UNREAL_MCP_URL or UEFN_UNREAL_PROJECT_PATH); playbook get_skill(\'epic-unreal-mcp\'). Unconfirmed UE 5.8.4 report (aliases blueprint-inspection, read-graph-dsl, get-node-type-pins; forum https://forums.unrealengine.com/t/2876706): read_graph_dsl and get_node_type_pins were reported to dirty Blueprints on Unreal Editor MCP. This is not a UEFN claim. This client relay does not implement those tools and this repo does not show that mutation. If a package is dirty after an inspection call, do not save. No client repair. Not tested in a live UEFN editor. PCG Toolset dotted call_tool names (aliases pcg-dotted-tool, dotted-tool-name; forum https://forums.unrealengine.com/t/2876693): Epic staff moved the vague not-found fix to v44.10 (December 17). As of 4 December 2026 that date had not arrived and the post does not say v44.10 has shipped. Pass separate toolset_name and tool_name from action=list. Do not send one dotted string. call_epic_mcp splits a dotted tool_name only when toolset_name is absent; that split is not the editor fix and was not re-tested. Not tested in a live UEFN editor. Details: get_skill(\'epic-valkyrie-mcp\').',
    always_on: false,
  },
  {
    id: 'concept',
    title: 'Concept / GDD / project docs',
    when_to_use:
      'Concept, theme, or GDD. Hosted-first: get_skill(uefn-concept-mode) then list_agent_types / write_design_doc. Persist the markdown pack with write_project_doc under Content/Docs/<slug>/ (dryRun first).',
    tools: ['write_project_doc'],
    already_in_core: ['search_hosted_kb', 'call_hosted_mcp'],
    hosted_skills: ['uefn-concept-mode', 'uefn-concept-loop', 'uefn-lore'],
    hosted_tools: ['list_skills', 'get_skill', 'list_agent_types', 'write_design_doc', 'search_lore', 'get_lore_entry'],
    notes:
      'write_project_doc is the local persist half. Hosted MCP does not write the island. Prefer dryRun. Do not invent lore — get_skill(uefn-lore).',
    always_on: false,
  },
  {
    id: 'p4',
    title: 'Perforce',
    when_to_use:
      "Depot path, opened files, where, sync preview, status, and p4_sync_cycle (close UEFN normally, p4 sync with it closed, reopen). Submit stays human-gated. Playbook: get_skill(uefn-p4). Unreal Revision Control is Lore-backed UEFN source control, not Perforce. A hang on autosave, sync, or check-in (FORT-1205553, Unconfirmed, watch-only; aliases urc-hang, revision-control-hang, fort-1205553) has no tool and no fix: leave it running, do not disable revision control, and do not delete .lore or .urc. Playbook: get_skill('uefn-lore'). Unconfirmed (no FORT number; aliases lore-repository-not-found, urc-repository-not-found; forum https://forums.unrealengine.com/t/2876753; UEFN 43.12): every new project created with Lore checked can fail Revision Control connect with Repository not found while the editor title shows the same repository id. This is not the FORT-1205553 hang. A fresh sign-in is not a repair. Do not invent lore.exe flags. lore.exe revision sync then lore.exe revision restore stays the missing .uefnproject recovery, not this error. Do not move or delete .lore or .urc. No client repair. Not tested in a live UEFN editor. Details: get_skill('uefn-p4'). Several agents on one editor or depot: get_skill('uefn-ai-crew-production').",
    tools: ['p4', 'p4_sync_cycle'],
    already_in_core: [],
    hosted_skills: ['uefn-p4', 'uefn-ai-crew-production', 'uefn-crew-machines'],
    hosted_tools: ['list_skills', 'get_skill', 'studio_machine_command', 'studio_machine_book'],
    notes: 'p4 is read-only. p4_sync_cycle runs p4 sync only with the editor closed (UEFN_MCP_AUTONOMY_P4_SUBMIT). Never submit / edit / add / delete from this client.',
    always_on: false,
  },
  {
    id: 'fab',
    title: 'Fab UEFN Source package',
    when_to_use:
      'Prepare a Fab UEFN Source listing. Epic has no in-editor export — scan blockers, scrub .py, zip one complete island. enable_toolset(fab) then prepare_fab_source. Hosted verify_verse_calls hard-gate is ON by default (requires uefn_version; fail-closes on reject). Opt out: UEFN_FAB_ZIP_HARD_GATE=0.',
    tools: ['prepare_fab_source'],
    already_in_core: [],
    hosted_skills: ['uefn-asset-org', 'uefn-verse-naming'],
    hosted_tools: ['list_skills', 'get_skill', 'verify_verse_calls'],
    notes:
      'CLIENT scan/scrub/zip. Hosted verify_verse_calls hard-gate is ON by default (FAB_ZIP_HARD_GATE.wired) — requires uefn_version, reports digest_version, fail-closes on reject / unknown version / hosted error. Opt out: UEFN_FAB_ZIP_HARD_GATE=0 / false / off / no. Epic: https://dev.epicgames.com/documentation/fab/en-us/upload-unreal-editor-for-fortnite-source-to-fab',
    always_on: false,
  },
  {
    id: 'performance',
    title: 'Memory / performance evidence and reports',
    when_to_use:
      "Publish memory, Project Size, Memory Snapshot, Spatial Profiler, Timing Insights, Primitive Stats, or A/B history. Cook/size gamefeatureset_unavailable / ContentBeaconV2.FailedToGenerateContentPackage for retired GameFeatureSet delmargfs has no client remediation. errors.com.epicgames.cookplugin.cookfailure on publish or Project Size is a server-side cook failure: file an Epic bug with the cook job IDs. Not a local fix. Linux server cook failures (Epic FORT-1201205, since 21 Nov 2026) show as cook.timeout / cookplugin.cookfailure / versebuildscripterror on linux-server-vm / ServerReadyForClientsTimeout / FailedToBuildManifestServer / 'Content Download Error #2', while client cooks and edit sessions work. Treat it as a likely Epic server-side problem: don't edit Verse or re-push repeatedly. Details: get_skill('uefn-creator-publishing'). get_skill('uefn-performance-audit') first, then enable_toolset(performance) and build_performance_audit. dryRun defaults true. Profiling names come from discover_editor_capabilities. build_performance_audit does not upload; selected private files use upload_playtest_evidence. get_toolset returns check_routes. Geometry bake and prune: get_skill('uefn-geometry-bake-and-prune'). This client does not bake or delete content.",
    tools: ['build_performance_audit'],
    already_in_core: [],
    hosted_skills: ['uefn-performance-audit', 'uefn-geometry-bake-and-prune'],
    hosted_tools: ['list_skills', 'get_skill'],
    notes:
      'CLIENT local evidence only. Normalizes to a versioned schema, renders offline HTML, and writes a no-network upload plan. build_performance_audit does not upload, control UEFN, or delete content. check_routes points a selected private receipt at upload_playtest_evidence after a project run exists.',
    always_on: false,
  },
  {
    id: 'materials',
    title: 'Vertex-color / material convert',
    when_to_use:
      'MASK/BAKE vcol convert of props: UV+normal split, bake, split-by-color, family MI, CreativeProp wrap, stamp original colors (Details pickers + CPD A=1), optional windOnLeaves (vertex A). enable_toolset(materials) then convert_mesh_to_vcol. How-to: get_skill(uefn-vcol-items). No hosted converter.',
    tools: ['convert_mesh_to_vcol'],
    already_in_core: [],
    hosted_skills: ['uefn-materials', 'uefn-asset-validation', 'uefn-texture-compression', 'uefn-texture-channel-packing', 'uefn-vcol-items'],
    hosted_tools: ['list_skills', 'get_skill'],
    notes:
      'CLIENT GeometryScript. Never assign the M_ graph to a mesh. Family MI + instance CPD; optional BuildingProp duplicate for 1–2 copies; optional windOnLeaves paints vertex A. Playbook: get_skill(uefn-vcol-items). Convert is CLIENT-only — no hosted converter.',
    always_on: false,
  },
  {
    id: 'audio',
    title: 'Imported audio convert',
    when_to_use:
      'Shrink a file before UEFN import, measure integrated LUFS and true peak, or transcribe audio to MIDI for Song Sync, a Patchwork player, or a drum device. enable_toolset(audio) then analyze_audio (read-only size checks: silence, loops, fake stereo, sample rate) / optimize_audio / measure_audio_loudness / audio_to_midi. How-to: get_skill(uefn-audio-optimize) / get_skill(uefn-audio-midi).',
    tools: ['optimize_audio', 'analyze_audio', 'measure_audio_loudness', 'audio_to_midi'],
    already_in_core: [],
    hosted_skills: [
      'uefn-audio',
      'uefn-audio-optimize',
      'uefn-audio-midi',
      'uefn-audio-metasound',
      'uefn-audio-sync',
      'uefn-audio-patchwork',
    ],
    hosted_tools: ['list_skills', 'get_skill'],
    notes:
      'CLIENT file conversion via client/audio_convert.py (soundfile, soxr, mido). measure_audio_loudness shells out to ffmpeg loudnorm (ebu-scan family) and does not rewrite the file. pip install -r client/requirements-audio.txt. Machine Python, not run_editor_python. MetaSound preset repair stays on preset_audio.py.',
    always_on: false,
  },
  {
    id: 'playtest',
    title: 'Playtesting, scene review and evidence',
    when_to_use: 'Run a bounded game scenario, judge layout/reference/UI, review capture streams, upload private evidence and generate a hosted report, record an explicit Windows playtest window with record_playtest_clip, or QA a finalized local recording with check_clip. Preflight and Epic capability discovery are core. Cinematic and level checks use discover_editor_capabilities, then upload_playtest_evidence. get_toolset returns check_routes. Recording playbook: get_skill(uefn-recording). Private mic playback uses list_audio_devices and play_clip_to_virtual_mic (get_skill(uefn-voice-lines)). This client cannot detect a live public party voice channel.',
    tools: ['playtest', 'review_scene', 'placement_probe', 'review_placement', 'run_playtest', 'playtest_status', 'stop_playtest', 'list_playtest_sources', 'capture_playtest_frame', 'list_playtest_scenarios', 'upload_playtest_evidence', 'link_editor_frame', 'triage_project', 'record_playtest_clip', 'share_playtest_clip', 'check_clip', 'list_audio_devices', 'play_clip_to_virtual_mic', 'check_virtual_mic_loopback', 'install_virtual_audio_cable', 'install_recorder', 'start_recording', 'stop_recording', 'recording_status'],
    already_in_core: ['discover_editor_capabilities', 'project_preflight'],
    hosted_skills: ['uefn-playtesting', 'uefn-production-loops', 'uefn-recording', 'uefn-voice-lines', 'uefn-audio-routing', 'uefn-validation-loops', 'uefn-reports', 'uefn-voice-loop-test', 'uefn-persona-voice-test', 'uefn-console-playtest'],
    hosted_tools: ['visual_review', 'judge_state', 'list_visual_checks', 'playtest_run_list', 'playtest_report_get'],
    notes: 'Use playtest for bounded runs; run_playtest is a deprecated compatibility alias to the same runner. Private project evidence and reports; local deterministic bounded input. No editor-wide playtest lock. Stream inputs require a separately verified window mapping. PASS requires deterministic evidence; reports do not upgrade outcomes. Do not auto-execute destructive native tools. The offline catalog is not live availability. Stdio tool record_playtest_clip records an explicit Windows window for 2–120 seconds. check_clip provides finalized-recording QA. Use upload_playtest_evidence with kind=video for a private run. Use share_playtest_clip only to publish an explicit public share with optional Studio gallery filing. LAN lists local-only tools under missing. list_audio_devices and play_clip_to_virtual_mic play one named Windows playback device and change no default device, microphone, or game setting. Stdio tool install_virtual_audio_cable installs the VB-Audio Virtual Cable from the vendor when it is missing (one administrator prompt; reboot_required when Windows has not listed it). Stdio tools install_recorder, start_recording, stop_recording and recording_status run a private OBS Studio kept in the folder of this client: a take is the Fortnite or UEFN window with game, voice_in and mix audio tracks, start_recording returns film_started_at, and stop_recording returns the check_clip arguments. An OBS already installed on the machine is never read, changed, or closed. After a change to UI animation, input bindings, visuals, gameplay, scoring, accolades, or persistence run get_skill(uefn-validation-loops); reports and review cards are get_skill(uefn-reports). This client cannot detect a live public party voice channel.',
    always_on: false,
  },
  {
    id: 'session',
    title: 'Playtest session + logs',
    when_to_use:
      'Start/stop/refresh playtest, teleport pawn to viewport, session diagnostics, raw log tails, runtime Verse errors, Launch Session .verse file-count budget (candidate_handler_too_many_staged_files). Lore team-project Launch Session logs "Failed to stage project for upload", "Could not authenticate with Lore servers", or "Not authorized to access repository": Read the member\'s Creator Portal role and record it. Owner or Administrator is the role to report as needed. Collaborator or Publisher-only can fail Launch Session or push. Changing the role is a policy gate. get_skill(\'uefn-epic-update-troubleshooting\').',
    tools: [
      'session_control',
      'teleport_player_to_viewport',
      'ensure_editor_keybinds',
      'get_session_diagnostics',
      'get_log_tail',
      'get_runtime_errors',
      'check_verse_file_budget',
    ],
    already_in_core: [],
    hosted_skills: ['uefn-scene-building', 'uefn-epic-update-troubleshooting'],
    hosted_tools: ['list_skills', 'get_skill'],
    notes: 'Hotkeys load at editor start; call ensure_editor_keybinds then bounce UEFN.',
    always_on: false,
  },
  {
    id: 'graph',
    title: 'Verse dependency graph (local)',
    when_to_use:
      'Who calls / uses / subscribes to a Verse symbol, why A depends on B, what a change would affect, cycles and layer-rule violations, or a first-session "learn the map" brief (verse_graph_bootstrap). Parses this project\'s .verse files on this PC into local SQLite; uploads nothing. Every edge is labelled resolved / guessed / ambiguous / unknown and none is compiler-verified. verse_graph_open_panel shows the Graph / Dependency audit panel.',
    tools: [
      'verse_graph_index',
      'verse_graph_search',
      'verse_graph_symbol',
      'verse_graph_traverse',
      'verse_graph_explain',
      'verse_graph_impact',
      'verse_graph_audit',
      'verse_graph_bootstrap',
      'verse_graph_open_panel',
    ],
    already_in_core: ['search_digest', 'get_symbol', 'compile_check'],
    hosted_skills: ['verse-dependency-audit'],
    hosted_tools: ['get_skill'],
    notes: 'Off by default. Project code only: Epic / Verse API symbols show as unknown; check them with search_digest / get_symbol. "Unreachable under policy" is never "unused".',
    always_on: false,
  },
  {
    id: 'editor-settings',
    title: 'UEFN editor preferences (typed, registry-gated)',
    when_to_use:
      "Read or change an editor preference such as periodic autosave, save on launch, or automatically launching the client when testing, instead of hand-editing the INI or writing Python. enable_toolset(editor-settings) then editor_settings_list / editor_settings_get; change with editor_settings_preview then editor_settings_apply; undo with editor_settings_restore. Local skill: skills/uefn-editor-settings.",
    tools: [
      'editor_settings_list',
      'editor_settings_get',
      'editor_settings_preview',
      'editor_settings_apply',
      'editor_settings_restore',
    ],
    already_in_core: ['run_editor_python'],
    hosted_skills: [],
    hosted_tools: [],
    notes:
      'Off by default. Only registered settings are writable; reflected discovery is read-only. Every row keeps engine_default, effective_live and persisted apart. mode=ini patches only the selected keys with a sha256 preimage, receipt, backup and readback, and is refused while an editor runs (it may overwrite the INI on exit). mode=live sets the running editor only, is not persisted, and is experimental where the setter is unverified. Never saves assets; never starts or closes an editor.',
    always_on: false,
  },
  {
    id: 'epic-update',
    title: 'Epic Fortnite / UEFN update snapshot',
    when_to_use:
      "A Fortnite or UEFN update will not install (launcher says still running, an update fails or loops, UEFN will not update). enable_toolset(epic-update) then epic_update_state. How-to: get_skill('uefn-epic-update-troubleshooting'). Separate from this repo git update (client_status.update). UEFN 43.11: Creator Portal can block publish with \"Experimental editor setting(s)\" even when every Experimental Access option is off. Warning only. Leave those options unchanged. get_skill('uefn-creator-publishing'). Watch only: Launch Session at 30% with Uploading Assets at 0 bytes ([Commit-Progress] 0/N bytes then [AwaitPushChanges], one report). No client tool. The new Verse VM was rolled back on 23 Nov 2026 because it can affect persistent player data. Live sessions use the previous VM, and creators need to take no action. Details: get_skill('uefn-epic-update-troubleshooting'). On mobile, an Input Trigger set to Standard Action (Fire) fires twice per tap (FORT-1202592, Needs Triage). Use a Creative Input Action or debounce. Details: get_skill('uefn-epic-update-troubleshooting'). Launch Session and Push Changes (FORT-1202789, Needs Triage, UEFN 43.12 since 24 Nov 2026) fail after Cooking finished: Failed to connect to beacon or Server connection lost, and the client shows errors.com.epicgames.common.processing. Turn Use Verse VM off (computer use on the dropdown next to Launch Session; no direct tool), retry the launch or push, and record that it was done. Details: get_skill('uefn-epic-update-troubleshooting'). ",
    tools: ['epic_update_state', 'recover_epic_update'],
    already_in_core: [],
    hosted_skills: ['uefn-epic-update-troubleshooting'],
    hosted_tools: ['list_skills', 'get_skill'],
    notes:
      'CLIENT read-only snapshot via Get-EpicUpdateState.ps1. Processes are matched by executable path. The snapshot stops no process and writes no file. recover_epic_update saves, graceful-closes, then force-kills identified blockers. The signatures and fixes are hosted.',
    always_on: false,
  },
]);

export const TOOLSET_IDS = Object.freeze(TOOLSETS.map((t) => t.id));

const TOOLSET_BY_ID = new Map(TOOLSETS.map((t) => [t.id, t]));
const stateByServer = new WeakMap();

export function isToolsetId(id) {
  return TOOLSET_BY_ID.has(String(id || '').trim());
}

export function getToolsetDef(id) {
  return TOOLSET_BY_ID.get(String(id || '').trim()) || null;
}

/** Every tool name that belongs to exactly one exclusive group (or core). */
export function classifiedToolNames() {
  const names = new Set();
  for (const ts of TOOLSETS) {
    for (const name of ts.tools) names.add(name);
  }
  return names;
}

/**
 * Tools that appear in more than one exclusive `tools` list (a catalog bug).
 * `already_in_core` does not count.
 */
export function duplicateExclusiveTools() {
  const seen = new Map();
  const dups = [];
  for (const ts of TOOLSETS) {
    for (const name of ts.tools) {
      if (seen.has(name)) dups.push({ name, a: seen.get(name), b: ts.id });
      else seen.set(name, ts.id);
    }
  }
  return dups;
}

export function parseToolsetBoot(options = {}, env = process.env) {
  const raw = options.toolsets !== undefined ? options.toolsets : env.UEFN_MCP_TOOLSETS;
  if (String(raw ?? '').trim() === 'core') {
    return { mode: 'filter', enabledIds: ['core'], unknown: [] };
  }
  if (raw == null || String(raw).trim() === '') {
    return { mode: 'filter', enabledIds: ['core', ...DEFAULT_TOOLSETS], unknown: [] };
  }
  const list = Array.isArray(raw)
    ? raw.map((s) => String(s).trim()).filter(Boolean)
    : String(raw)
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  if (list.some((id) => id === 'all')) {
    return { mode: 'all', enabledIds: ['all'], unknown: [] };
  }
  const enabledIds = ['core'];
  const unknown = [];
  for (const id of list) {
    if (id === 'core') continue;
    if (!isToolsetId(id)) unknown.push(id);
    else if (!enabledIds.includes(id)) enabledIds.push(id);
  }
  return { mode: 'filter', enabledIds, unknown };
}

export function registeredToolMap(server) {
  const map = server?._registeredTools;
  if (!map || typeof map !== 'object') {
    throw new Error(
      'MCP SDK McpServer._registeredTools is missing; cannot enable/disable toolsets. This build expects @modelcontextprotocol/sdk RegisteredTool.enable().'
    );
  }
  return map;
}

function getState(server) {
  let state = stateByServer.get(server);
  if (!state) {
    state = { mode: 'filter', enabledIds: new Set(['core']) };
    stateByServer.set(server, state);
  }
  return state;
}

export function toolsetState(server) {
  const state = getState(server);
  return {
    mode: state.mode,
    enabledIds: [...state.enabledIds],
    visibility: state.mode === 'all' ? TOOLSET_VISIBILITY.all : TOOLSET_VISIBILITY.sdkEnable,
  };
}

export function inputSchemaJson(inputSchema) {
  if (!inputSchema) return { type: 'object', properties: {} };
  try {
    if (typeof z.toJSONSchema === 'function') {
      const json = z.toJSONSchema(inputSchema);
      if (json && typeof json === 'object') {
        const { $schema, ...rest } = json;
        return rest;
      }
    }
  } catch {
    // not a Zod schema the runtime can serialize
  }
  return { type: 'object', properties: {} };
}

function liveToolPayload(map, name) {
  const tool = map[name];
  return {
    name,
    description: tool?.description || '',
    enabled: Boolean(tool?.enabled),
    inputSchema: inputSchemaJson(tool?.inputSchema),
    registered: Boolean(tool),
  };
}

export function listToolsetCatalog(server) {
  const state = server ? getState(server) : { mode: 'filter', enabledIds: new Set(['core']) };
  const allOn = state.mode === 'all';
  return {
    ok: true,
    visibility: allOn ? TOOLSET_VISIBILITY.all : TOOLSET_VISIBILITY.sdkEnable,
    visibility_note:
      allOn
        ? 'UEFN_MCP_TOOLSETS=all (or createUeFnMcpServer({ toolsets: "all" })): every tool is listed. enable_toolset is a no-op besides returning schemas.'
        : 'MCP SDK RegisteredTool.enable() — list_tools hides disabled groups. enable_toolset(id) + tools/list_changed. Not Epic empty-until-get_tools; core stays visible. Hosted worker toolsets out of scope.',
    toolsets: TOOLSETS.map((ts) => ({
      id: ts.id,
      title: ts.title,
      when_to_use: ts.when_to_use,
      tool_count: ts.tools.length,
      enabled: ts.always_on || allOn || state.enabledIds.has(ts.id) || state.enabledIds.has('all'),
      always_on: Boolean(ts.always_on),
    })),
  };
}

export function describeToolset(id, server) {
  const key = String(id || '').trim();
  if (key === 'all') {
    return {
      ok: true,
      id: 'all',
      title: 'Every registered tool',
      when_to_use: 'Power-user dump. Prefer named groups. Set UEFN_MCP_TOOLSETS=all at boot to start this way.',
      tools: server
        ? Object.keys(registeredToolMap(server)).sort().map((name) => liveToolPayload(registeredToolMap(server), name))
        : [],
      hosted_skills: [],
      hosted_tools: [],
      notes: 'enable_toolset("all") enables every registered tool.',
    };
  }
  const ts = getToolsetDef(key);
  if (!ts) {
    return {
      ok: false,
      error: `unknown toolset: ${key || '(empty)'}. Call list_toolsets.`,
      known: [...TOOLSET_IDS, 'all'],
    };
  }
  const map = server ? registeredToolMap(server) : {};
  return {
    ok: true,
    id: ts.id,
    title: ts.title,
    when_to_use: ts.when_to_use,
    notes: ts.notes,
    always_on: Boolean(ts.always_on),
    tools: ts.tools.map((name) => liveToolPayload(map, name)),
    already_in_core: ts.already_in_core.map((name) => liveToolPayload(map, name)),
    hosted_skills: ts.hosted_skills,
    hosted_tools: ts.hosted_tools,
    tool_count: ts.tools.length,
    ...(routesForToolset(ts.id).length ? { check_routes: routesForToolset(ts.id) } : {}),
  };
}

function namesToKeep(enabledIds) {
  const keep = new Set(CORE_TOOLS);
  for (const id of enabledIds) {
    if (id === 'all') return null;
    const ts = getToolsetDef(id);
    if (!ts) continue;
    for (const name of ts.tools) keep.add(name);
  }
  return keep;
}

function setToolEnabled(tool, enabled) {
  if (!tool || tool.enabled === enabled) return false;
  tool.enabled = enabled;
  return true;
}

export function applyToolsetVisibility(server, options = {}, env = process.env) {
  const boot = parseToolsetBoot(options, env);
  const map = registeredToolMap(server);
  const enabledIds = new Set(boot.enabledIds);
  const mode = boot.mode;
  stateByServer.set(server, { mode, enabledIds });

  if (mode === 'all') {
    let changed = false;
    for (const tool of Object.values(map)) {
      if (setToolEnabled(tool, true)) changed = true;
    }
    if (changed) server.sendToolListChanged();
    return { ...boot, visibility: TOOLSET_VISIBILITY.all };
  }

  const keep = namesToKeep(enabledIds);
  let changed = false;
  for (const [name, tool] of Object.entries(map)) {
    if (setToolEnabled(tool, keep.has(name) || tool._meta?.['uefn.native.generated'] === true)) changed = true;
  }
  if (changed) server.sendToolListChanged();
  return { ...boot, visibility: TOOLSET_VISIBILITY.sdkEnable };
}

export function enableToolsetOnServer(server, id) {
  const key = String(id || '').trim();
  const map = registeredToolMap(server);
  const state = getState(server);

  if (key === 'all') {
    const newly = [];
    const already = [];
    for (const [name, tool] of Object.entries(map)) {
      if (tool.enabled) already.push(name);
      else {
        tool.enabled = true;
        newly.push(name);
      }
    }
    state.mode = 'all';
    state.enabledIds = new Set(['all']);
    server.sendToolListChanged();
    return {
      ok: true,
      id: 'all',
      title: 'Every registered tool',
      visibility: TOOLSET_VISIBILITY.all,
      newly_enabled: newly.sort(),
      already_enabled: already.sort(),
      tools: Object.keys(map).sort().map((name) => liveToolPayload(map, name)),
      notes: 'Flat dump restored. Prefer named groups for new sessions.',
    };
  }

  const ts = getToolsetDef(key);
  if (!ts) {
    return {
      ok: false,
      error: `unknown toolset: ${key || '(empty)'}. Call list_toolsets.`,
      known: [...TOOLSET_IDS, 'all'],
    };
  }

  const newly = [];
  const already = [];
  const missing = [];
  for (const name of ts.tools) {
    const tool = map[name];
    if (!tool) {
      missing.push(name);
      continue;
    }
    if (tool.enabled) already.push(name);
    else {
      tool.enabled = true;
      newly.push(name);
    }
  }
  state.enabledIds.add(ts.id);
  server.sendToolListChanged();
  return {
    ok: true,
    id: ts.id,
    title: ts.title,
    when_to_use: ts.when_to_use,
    visibility: state.mode === 'all' ? TOOLSET_VISIBILITY.all : TOOLSET_VISIBILITY.sdkEnable,
    newly_enabled: newly,
    already_enabled: already,
    missing,
    tools: ts.tools.map((name) => liveToolPayload(map, name)),
    already_in_core: ts.already_in_core.map((name) => liveToolPayload(map, name)),
    hosted_skills: ts.hosted_skills,
    hosted_tools: ts.hosted_tools,
    notes: ts.notes,
    ...(routesForToolset(ts.id).length ? { check_routes: routesForToolset(ts.id) } : {}),
    list_changed: true,
    hint:
      ts.tools.length === 0
        ? 'No extra local tools in this group. Use already_in_core / hosted_skills. Hosts that ignore tools/list_changed should call list_tools anyway.'
        : 'Hosts that ignore tools/list_changed should call list_tools to refresh schemas.',
  };
}

export function unclassifiedRegisteredTools(server) {
  const map = registeredToolMap(server);
  const classified = classifiedToolNames();
  return Object.keys(map).filter((name) => !classified.has(name)).sort();
}
