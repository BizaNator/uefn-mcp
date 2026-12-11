# uefn-mcp

**Client-side** [Model Context Protocol](https://modelcontextprotocol.io/) package for Unreal Editor for Fortnite. It runs **on the user's machine** (stdio MCP): Verse compile, editor inject, log triage, local digest SQLite verify, and a local compile worker that polls a broker **outbound**.

Agent onboard: **[AGENTS.md](AGENTS.md)** (Claude: [CLAUDE.md](CLAUDE.md)). Hosted split: BiloxiStudios/VerseIsland `docs/UEFNMCP-SPLIT.md`.

[Install the hosted plugin](#install-the-hosted-plugin) · [Install the Windows editor client](#installation)

This repo is **not** a Cloudflare Worker and does **not** host Vectorize, metering, or the Verse Island corpus. Those live in **BiloxiStudios/VerseIsland** (`mcp-server`, `uefnmcp-connector`, `vi-site-worker`).

| This repo (UEFN MCP) | Verse Island (hosted) |
|---|---|
| On-machine **build / compile / editor** tool | **Knowledge / corpus** product |
| stdio MCP next to UEFN | Hosted `/mcp` (HTTP) |
| Local `*.digest.verse` → SQLite (exact existence) | Vectorize + workflows (semantic “how do I”) |
| `client/` = **local compile farm** (Windows worker) | Broker + site + connector |
| Outbound only (worker polls, digest upload POSTs) | Accepts jobs / digests / KB queries |

Works with any MCP-compatible client: Claude Code, Claude Desktop, Cursor, etc.

Direct hosted MCP lists the captured **826 Epic native tools** with project-scoped
relay execution; the local client refreshes its installed `epic_` / `unreal_`
catalog asynchronously. `author_verse` automatically gathers current KB/project
skills and cloud-compiles generated source. `build_scene_graph` is the explicit
bounded native authoring path; checked source is not automatically installed.

The [playtest and visual review suite](docs/PLAYTESTING-SUITE.md) adds scoped
scene/reference review, bounded asynchronous playtests, source preflight and
native placement probes. Use `playtest`, `review_scene` / `review_placement`, or
`project_preflight` / `triage_project` for the task. Choose the observable check;
the backend manages providers. Enable the `playtest` toolset. Captures and bounded
inputs stay local; visual judgments, private evidence and generated reports use the
caller's existing hosted login. Provider keys stay hosted. Native execution and
deployment require their own receipts; source tests do not establish either.

---

## Client vs server map

Every MCP tool, skill, and `client/` script is classified here. **CLIENT** stays in this package. **SERVER** must not be implemented here — this repo ships a thin stub or HTTP client that calls the hosted `/mcp`.

### MCP tools

| Tool | Side | Notes |
|------|------|--------|
| `get_verse_errors` | CLIENT | Newest editor-log Verse compile errors |
| `get_build_status` | CLIENT | Pass/fail + counts |
| `parse_editor_crash` | CLIENT | Newest UEFN crash folder or editor log under the island `Saved` directory and the editor `Saved` directory. Reports `EXCEPTION_ACCESS_VIOLATION`, the callstack, and whether it was around `VerseToolset.BuildAll` (FORT-1205554, Unconfirmed). A match includes an autonomous recovery: `save_editor` if the editor is still up, `dev_app` stop Fortnite, `launch_editor` relaunch, then `compile_project`. The agent performs it and never asks or tells the user. Details: `get_skill('epic-valkyrie-mcp')`. |
| `watch_build` | CLIENT | Tail until next compile finishes |
| `get_runtime_errors` | CLIENT | LogVerse from editor + Fortnite client |
| `get_session_diagnostics` | CLIENT | Multi-source playtest triage (Verse, UEFNValidation, session tracker, crashes, disconnects, hitches + stale/age per source; Launch Session `candidate_handler_too_many_staged_files` reported with its cause and the current .verse count). Lore team-project Launch Session ("Failed to stage project for upload", "Could not authenticate with Lore servers", "Not authorized to access repository") classifies as `lore_team_project_launch` (read the member's Creator Portal role; Owner or Administrator is the role to report as needed; Collaborator or Publisher-only can fail Launch Session or push; changing the role is a policy gate) and does not change other results |
| `check_verse_file_budget` | CLIENT | Count staged `.verse` files (project Content + ValkyrieUploadTemp copy) against the Launch Session cap (default budget 950; measured cap between 969 and 987 (community-measured; no Epic ticket or doc)): status ok/warn/over and the 10 largest folders |
| `moderation_gate` | CLIENT | Per-project ledger of Epic moderation rejections; PASS/BLOCK before uploads. The editor log is the gate: a LogVKEditorModeration result naming an asset blocks uploads from that machine until the asset's bytes change and `resolve` records it (no sanctions-page access needed; only the island owner can read that page). Other moderation lines block until ack_log. Owner page `sync` is optional; page freshness and one-sync-per-upload block only when the ledger opts in (`require_page_sync`, `require_sync_after_upload`) or UEFN_MODERATION_GATE=strict. `session_control` launch/push/refresh, `push_verse_changes` `verseOnly=false`, and Python / Epic calls that start a session, push changes, or upload refuse on BLOCK; while blocked, `cu_*` input into an open Upload to Private Version / Launch Memory Calculation dialog is refused (Esc passes). Claude hook `scripts/upload-gate-hook.mjs` (local plugin) covers Epic's MCP and other computer-use servers. `UEFN_MODERATION_GATE=0` disables. Actions check / sync / resolve / status / scan_logs / ack_log. Ledger: UEFN_MODERATION_LEDGER or the `.uefn-mcp/moderation-ledger-path.txt` pointer (team ledger), else the island ledger. Playbook: `get_skill('uefn-upload-moderation-gate')` |
| `get_log_tail` | CLIENT | Raw tail of editor + Fortnite client + local dedicated-server logs. Flags stale files. Cloud DS logs do not land locally. |
| `compile_project` | CLIENT | Native Verse Workflow Server `:1962` |
| `compile_check` | CLIENT -> HOSTED | **VISL-484** real compiler verdict with no editor: hosted uefnmcp.com runs Epic verse-lsp in the cloud. `source` (optionally with `name`, or its aliases `filename` / `file`, so errors name that file instead of `snippet.verse`), `files[]`, or local `.verse` via `paths[]`. Front end only (no island build). Metered on the uefnmcp account. |
| `push_verse_changes` | CLIENT | Hot-reload via `:1962`. Stays successful. `leaked_objects` (FORT-1196365) and `stale_components_possible` (FORT-1198903, Unconfirmed, Scene Graph component class) are advisories. When the changed files are not visible, the component note is on `guidance`. |
| `run_editor_python` | CLIENT | In-editor `unreal` API via relay. Not Epic `execute_python`. Rejects programmatic `def run()` / `async def run()` scripts and `time.sleep`. A mutating snippet is one `ScopedEditorTransaction`. A Python trust dialog is returned as a user prompt. |
| `route_python_script` | CLIENT | Read-only router: one tool, programmatic scripting (10 second `await sleep`), or Execute Python after `read_me`. Does not execute. Playbook: `get_skill('uefn-python-scripting')`. Epic announced Unreal Assistant and expanded Python APIs for UEFN (aliases unreal-assistant, v44-unreal-assistant). Verify available providers and APIs in the installed editor. Do not compare them to editor tools. No client tool change. Details: get_skill('uefn-python-scripting'). |
| `read_epic_skill` | CLIENT | Read-only ListSkills / GetSkills for Epic bundled AgentSkill assets (for example `Skill_PCGGraphGeneration`). Does not create or update skills. |
| `list_level_actors` `get_actor_details` `get_scene_graph` | CLIENT | Scene inspect |
| `inspect_verse_editable_reference` | CLIENT | Read-only native `savedActor` binding readback, null-reference diagnostics, or custom Verse instance/class/outer-actor evidence. Null/custom observations do not claim verified binding or runtime behavior. |
| `bind_verse_editable_reference` | CLIENT | Bind one native device reference, initializing a null wrapper from its schema and the placed device's script when needed. Validates the target and independently reads back both the field attachment and `savedActor` before saving. Supply `targetLabel` or `targetPath`; optional `expectedTargetClass` is a native UClass path, not a Verse module path. `dryRun` writes nothing. |
| `author_scene_graph_entities` | CLIENT | **scene** toolset. Scene Graph entities (+ optional prefab) from a JSON spec in the live editor: FindEntities duplicate guard, CreateEntity, AddComponent, SetComponentProperty with GetComponentProperty readback (Epic in-editor MCP `uefn-epic`, `ValkyrieToolset.EntityToolset` — Valkyrie is the internal name for Epic's UEFN MCP toolsets, the Toolset Registry). `{"$texture": path}` builds an `Assets_texture` wrapper via the relay; `{"$message": text}` is not settable and lands in `manual_messages`. A material asset is not a value kind (plain `{refPath}` is forwarded as JSON and is untested in a live editor; no `$material` wrapper — Details panel on the instance mesh component, or runtime Verse). Prefab via `SceneGraphScriptSubsystem` (never overwrites; saves only the prefab). `dry_run` touches nothing. Skill: `skills/scene-graph-author`. |
| `get_selected_actors` `select_actors` `focus_selected` `look_at` | CLIENT | What's picked / frame the shot |
| `list_device_classes` `place_device` `list_verse_devices` `place_verse_device` `spawn_actor_class` `delete_actor` `delete_actors` | CLIENT | Place Fortnite devices, Verse creative_device (VerseDevice_C via spawn_actor_from_object), lights, cameras; remove |
| `set_actor_transform` `get_actor_properties` `set_actor_property` `set_actor_properties` | CLIENT | Move and tweak placed actors. `set_actor_transform` is Unreal XYZ centimeters (X forward, Y right, Z up), not Verse LUF; pitch/yaw/roll are degrees around Y/Z/X. The edit is one undo step. |
| `get_viewport_camera` `set_viewport_camera` | CLIENT | Park the editor camera |
| `get_project_info` `get_level_info` `ping_editor` | CLIENT | Is the editor listening / which island |
| `check_validation` `save_editor` | CLIENT | Level-actor validation / save. Textures are `audit_textures` |
| `audit_textures` | CLIENT | **scene** toolset. Read-only texture audit (dimensions, power-of-two, compression, sRGB, mips, LOD group, never-stream, virtual texture, approximate resident memory). Flags non-power-of-two, cooked size over `maxSize` (default 2048; cubemaps 1024; source over 4096), Never Stream, NoMipmaps, uncompressed or wrong compression on normal maps and masks, sRGB on data textures, and same-name same-size duplicates. Each finding has `fix_skill`. `fix=true` applies settings only and is off unless set. Playbooks: `get_skill('uefn-asset-validation')` (aliases `audit_textures`, `audit-textures`), `get_skill('uefn-texture-compression')` (BC7, BC4, BC5), `get_skill('uefn-texture-channel-packing')` (channel packing, alpha, single channel, atlas builders, image edits). `check_validation` stays level actors. |
| `list_assets` `search_assets` `place_prop` `duplicate_actor` `set_actor_folder` | CLIENT | Browse and place Fortnite props |
| `snapshot_outliner_folders` `restore_outliner_folders` | CLIENT | **scene** toolset. Guard against World Outliner folder loss (FORT-1190867, Unconfirmed: in 43.00 the Outliner can drop actors to the root folder with no error). `snapshot_outliner_folders` reads every current-level actor (`EditorActorSubsystem.get_all_level_actors` before UEFN 44.00, per-class queries on 44.x because whole-level enumeration crashes the editor, FORT-1209377; `get_folder_path`, path name as `id`, plus label) and writes `{level, takenAt, actors:[{id,label,folderPath}]}` under the project `Saved/OutlinerFolders` directory (`outDir`, `outPath`, or `UEFN_OUTLINER_SNAPSHOT_DIR` overrides). Returns the path and counts. `restore_outliner_folders` diffs that file. `dryRun` defaults true and only reports moves. `dryRun` false re-applies `set_folder_path` inside one `ScopedEditorTransaction`, re-reads, and reports moved, already-correct, missing actors, and failures. It does not create, delete, or save actors. The edit is one undo, so it does not ask for confirmation. Full guidance is the hosted outliner folder-loss guidance via `get_skill('uefn-level-scripting')` and `get_skill('uefn-editor-production-pitfalls')` (alias `outliner-folders`). |
| `scan_duplicate_folder_names` | CLIENT | **scene** toolset. Read-only pre-publish check: folder names used in more than one place under the project root. Since 43.00 these can fail Creator Portal validation with "Ambiguous identifier" (`verse_validate_publish_error`). Does not read Verse or walk asset references (no pre-publish asset reference scan exists yet). Triage: `get_skill('uefn-epic-update-troubleshooting')`. |
| `scan_material_function_instances` | CLIENT | **scene** toolset. Read-only pre-publish check: exact `MaterialFunctionInstance` assets under the project root. They fail UEFN validation because `/Script/Engine.MaterialFunctionInterfaceEditorOnlyData` is not on the class allow-list (FORT-954202). Does not load, save, rename, delete, or replace them, and does not walk references or scan logs. A missing editor relay returns `ok:false`. Not `MaterialFunction`, `MaterialInstanceConstant`, or `MaterialFunctionMaterialLayerInstance`. Triage: `get_skill('uefn-epic-update-troubleshooting')`. |
| `get_asset_info` `get_selected_assets` `does_asset_exist` `rename_asset` `duplicate_asset` `delete_asset` `save_asset` | CLIENT | Content Browser library ops |

Create/spawn gap (forum [2743365](https://forums.unrealengine.com/t/unreal-mcp-feedback-thread/2743365), 2026-10-25): this client places existing devices (`place_device`), compiled Verse devices (`place_verse_device`), engine actors (`spawn_actor_class`), and creative props (`place_prop`, `CP_*_C` only — a raw StaticMesh is refused). It can duplicate a placed actor or an authored asset, and author Scene Graph entities when Epic's MCP is up (`author_scene_graph_entities`). It does not create materials, UMG, meshes, textures, Niagara, or imported files. When an object cannot be created through MCP, record the blocker and continue other work. No new create tool. Cheat sheet: `get_skill('uefn-tool-contracts')`.
| `take_screenshot` | CLIENT | Snap a viewport shot |
| `share_screenshot` `list_shared_screenshots` `update_shared_screenshot` `manage_screenshot_galleries` `delete_shared_screenshot` | CLIENT | **scene** toolset. Publish a viewport shot or a local `.png` / `.jpg` / `.jpeg` / `.webp` (at most 10 MB) as a public link (`POST /mcp-api/shares` on the hosted origin). The link is public to anyone who has it and expires. Same OAuth / `uefn_sk_*` `HOSTED_MCP_KEY` as `search_hosted_kb`. No R2 or Cloudflare credentials on the client. `delete_shared_screenshot` removes one share (`DELETE /mcp-api/shares/:id`). Uploads carry `title`, `description`, `tags`, `gallery`, `project_id`, and optional `studio_gallery`; `take_screenshot share=true` does the same. `list_shared_screenshots` (`GET /mcp-api/shares/mine`), `update_shared_screenshot` (`PATCH /mcp-api/shares/:id`), and `manage_screenshot_galleries` (`POST /mcp-api/shares/galleries`, personal or `scope=studio` by role) let agents organize shares. Does not return image bytes. |
| `extract_pak_icons` | CLIENT | **scene** toolset. Read Fortnite pak icons on this machine (`device`, `character`, `item`, or `prop`) and write PNGs locally. Output directory: `out`, else `UEFNMCP_PAK_OUT`, else `<island>/.uefn-mcp/pak-extract/<class>` when `UEFN_PROJECT_PATH` is set, else a kept temp directory. Returns `{ extracted, paths, uploaded, skipped, errors }` (`uploaded` stays empty unless `upload` is true). Optional `limit` 1–500 and `prefix` (≤180 chars, no `..`). `dry_run` lists planned paths and `pak-extract/<class>/<slug>.png` keys and writes nothing. `upload=true` also POSTs each PNG of at most 4 MB to hosted `/mcp-api/pak-extract/<class>/<slug>` (same OAuth / `uefn_sk_*` key as `share_screenshot`; object keys `pak-extract/<class>/<slug>.png` in bucket `verseisland-media`, slug `^[a-z0-9][a-z0-9-]{0,80}$`) only when sign-in already exists. That receive route is staff/pipeline-scoped on VerseIsland and is not required for local use. Missing sign-in or a missing route skips upload and does not fail the local extract. `dry_run` and a local extract both need a local CUE4Parse AssetExtractor. Set `UEFNMCP_PAK_EXTRACTOR` to that executable, a script, or a directory with `extract_assets.cmd` / `extract_assets.sh` / `AssetExtractor`. This client does not ship the binary: build it from the AssetExtractor project ([docs/PAK-EXTRACTOR.md](docs/PAK-EXTRACTOR.md)). `client/extract_assets.sh` (`client/extract_assets.cmd` on Windows) exits with those obtain steps when the binary is missing. The build needs a user-supplied AES key and a `.usmap` that matches the installed Fortnite version; this client does not pass or store the key. Paks: `UEFNMCP_FORTNITE_PAKS`, or `FortniteGame/Content/Paks` under `UEFNMCP_FORTNITE_DIR` / the `UEFN_EDITOR_EXE` install. Icons only; skeletons, character meshes, and materials are future scope. No inbound port and no R2 credentials on the client. The hosted worker does not register this tool. |
| `cu_screenshot` `cu_click` `cu_move` `cu_type` `cu_key` `cu_hotkey` `cu_scroll` `cu_drag` | CLIENT | Desktop CU bridge `:8766` (`uefn_cu_bridge.py`). Stdlib-only (ctypes); no pyautogui. Port listening ≠ usable — check `client_status.cuBridge.usable` / `version` / `stale`. `cu_screenshot` returns a **shot** id and scales to `max_edge` (default 1280, clamped so both sides stay within 280–1568), PNG or `format="jpeg"`; pass `shot` with click/move/scroll/drag coords read from that image. After UpdateOnly, re-run `setup.ps1` and relaunch UEFN so `init_unreal` replaces a stale v1/v2 bridge. Never a hosted skill. |
| `get_editor_dialogs` `dismiss_editor_dialog` | CLIENT | **ui** toolset. List the UEFN editor process's open dialog windows (EnumWindows by PID; works while the game thread is blocked) with catalogue id, severity, action and rect. Small untitled toasts are ignored; an untitled ~654x141 progress bar (Saving packages..., Make Assets Private) is reported as `busy`, not a dialog; any other untitled window is a dialog. `raise=true` brings them to the front for `cu_screenshot`. `dismiss_editor_dialog` closes only known single-button notices (Custom Material Detected) and refuses Verse Build / Validation Errors, Save Content, Make Assets Private, and unknown dialogs. It cannot tick "Don't show this again" (`cu_click`). `run_editor_python` and `compile_project` / `push_verse_changes` attach the same check to a timeout or failure (`dialogs`, `hint`; off with `UEFN_TIMEOUT_DIALOG_CHECK=0`). Script: `skills/uefn-editor-dialogs/scripts/editor_dialogs.ps1`. Skill: `skills/uefn-editor-dialogs`. |
| `session_control` | CLIENT | Start / stop / refresh a playtest; includes `teleport_player_to_viewport` |
| `teleport_player_to_viewport` | CLIENT | Playtest pawn → editor camera (`ValkyrieTeleportPlayerViewport`, Ctrl+Alt+F8) |
| `ensure_editor_keybinds` | CLIENT | Idempotent write of default session + teleport chords into `EditorKeyBindings.ini` |
| `launch_editor` | CLIENT | Open the island if UEFN is closed. Wraps `client/relaunch_editor.ps1`. Skips if this project is already armed. A PID is not success — waits for `:1962` / `:8765`. Session 0 uses a one-shot interactive scheduled task. |
| `epic_update_state` | CLIENT | **epic-update** toolset. Read-only snapshot of why a Fortnite/UEFN update is not installing: processes by executable path, launcher self-update, install records, recent alerts, newest install-helper verification, free disk. Runs `skills/uefn-epic-update-troubleshooting/scripts/Get-EpicUpdateState.ps1`. Stops no process and writes no file. This is the Epic product install, separate from `client_status.update` (this repo's git checkout). Playbook: `get_skill('uefn-epic-update-troubleshooting')`. |
| `render_device_thumbnail` | CLIENT | Capture locally; NAS copy is optional outbound, not required |
| `capture_device_details_panel` | CLIENT | Refuses before mutation: `scoped_panel_capture_required`; its legacy absolute-desktop region workflow awaits a window-local migration |
| `search_digest` `get_symbol` `list_members` `list_modules` `validate_symbol` `list_devices` `query_digest_sql` `reindex_digests` | CLIENT | **VISL-277 / VISL-443** local SQLite from this install’s digests. SQL exact / read-only SELECT. `reindex_digests` rebuilds the DB (hash no-op when unchanged). No local embeddings. |
| `p4` | CLIENT | **VISL-454** read-only Helix `p4` (`info`, `opened`, `where`, `sync-preview` = `p4 sync -n`, `status`). Never submit. Playbook: `get_skill('uefn-p4')`. |
| `write_project_doc` | CLIENT | **VISL-453** persist a hosted `write_design_doc` markdown pack under `UEFN_CONTENT_ROOT/Docs/<slug>/`. Creates dirs, writes only `.md`, no path escape. Prefer `dryRun`. |
| `prepare_fab_source` | CLIENT | Fab UEFN Source package path (Epic has no in-editor export). `mode=scan` (default) / `scrub` / `zip`: report `.py`, `Saved/`, `Intermediate/`, non-alphanumeric-underscore segments, paths over 140 chars (including the top-level folder), vague names (`Assets`, `NewFolder`). Zip is one unprotected archive of one complete island (project + plugin + Content); `.py` / `Saved` / `Intermediate` are excluded. Path issues fail-closed (no silent rename). Hosted `verify_verse_calls` hard-gate is **ON by default** (`FAB_ZIP_HARD_GATE.wired`): Verse sources + required `uefn_version`, returns `digest_version`, fail-closes the zip on reject / unknown version / hosted error. Opt out: `UEFN_FAB_ZIP_HARD_GATE=0` / `false` / `off` / `no`. [Epic Fab Source requirements](https://dev.epicgames.com/documentation/fab/en-us/upload-unreal-editor-for-fortnite-source-to-fab). Toolset: `fab`. |
| `build_performance_audit` | CLIENT | **performance** toolset. Hash and normalize an existing UEFN evidence bundle into `uefn.performance-audit.run.v1`, compare prior normalized runs, render one self-contained interactive HTML report, and emit a deterministic no-network upload plan. Handles publish MemoryTestResults, Project Size, Timing Insights, Spatial Profiler, Memory Snapshot, Primitive Stats, and logs. `dryRun` defaults true. Never captures, uploads, controls UEFN, or changes island content. Playbook: `get_skill('uefn-performance-audit')`. |
| `client_status` | CLIENT | Setup-skill verification packed as a tool. Includes `update` (behind `origin/main`, VISL-444), `onboarding` (first-run welcome flag under the user profile), `hosted` (in-process call counts + hint — not Cloudflare analytics), and `cuBridge.usable` / `version` / `stale` (a listening `:8766` is not enough). |
| `complete_onboarding` | CLIENT | Mark first-run welcome done (profile file, not git). Env `UEFN_MCP_ONBOARDING_COMPLETE=1` also skips. Playbook: `get_skill('uefn-welcome')`. |
| `search_hosted_kb` `call_hosted_mcp` | SERVER client | **VISL-128 / VISL-432** HTTP client. `HOSTED_MCP_URL` defaults to `https://uefnmcp.com/mcp`. Sign in once via the system browser; `HOSTED_MCP_KEY` is a CI/override. |
| `convert_mesh_to_vcol` | CLIENT | **materials** toolset. MASK/BAKE vcol convert in the live editor (UV+normal split, bake, split-by-color, family MI). Optional CreativeProp wrap: duplicate a BuildingProp, assign vcol mesh + family MI, stamp original atlas colors onto Details pickers AND CP_* A=1. Optional `windOnLeaves` (vertex A wind weight). Playbook: `get_skill('uefn-vcol-items')`. No hosted converter. |
| `optimize_audio` | CLIENT | **audio** toolset. Shrink a file before import: stereo to mono, lower sample rate, lower bit depth when the file gets smaller; `trimSilence` cuts edge silence and `loopSeconds` keeps one loop with a crossfaded seam. 16-bit WAV out. `client/audio_convert.py` (soundfile + soxr). `pip install -r client/requirements-audio.txt`. Machine Python, not `run_editor_python`. Playbook: `get_skill('uefn-audio-optimize')`. |
| `analyze_audio` | CLIENT | **audio** toolset. Read only: edge silence, silent gaps, stereo that is really mono, a repeat period that can be a loop, content bandwidth, bit depth; recommendations with estimated cooked bytes saved and `apply` (the `optimize_audio` arguments for all of them). Studio `auto_optimize` decides whether an agent applies them or waits. `client/audio_convert.py` (numpy + soundfile). Playbook: `get_skill('uefn-audio-optimize')`. |
| `measure_audio_loudness` | CLIENT | **audio** toolset. Integrated LUFS (`input_i`) and true peak (`input_tp`) via ffmpeg `loudnorm` (same measurement family as [ebu-scan](https://github.com/chmaha/ebu-norm-tools)). Reports whether `input_i` sits within 1 LU of the EBU R128 broadcast anchor of -23 LUFS. Does not rewrite the file. Requires ffmpeg (`UEFN_FFMPEG`). Playbook: `get_skill('uefn-audio-optimize')`. |
| `audio_to_midi` | CLIENT | **audio** toolset. Dominant-pitch transcription to a Type 0 MIDI file on channel 1 for Song Sync, a Patchwork player, or a drum device. `client/audio_convert.py` (soundfile + numpy + mido). Playbook: `get_skill('uefn-audio-midi')`. |
| `verse_graph_index` `verse_graph_search` `verse_graph_symbol` `verse_graph_traverse` `verse_graph_explain` `verse_graph_impact` `verse_graph_audit` | CLIENT | **graph** toolset (off by default). Heuristic, lexical Verse parser that builds a local SQLite symbol graph of this project's `.verse` files under `%LOCALAPPDATA%/uefn-mcp/verse-graph/` (next to the digest DB; `UEFN_VERSE_GRAPH_DIR` overrides). Content-hash incremental. Every edge is labelled `resolved`, `guessed`, `ambiguous` or `unknown`; none is compiler-verified, and editor bindings, device wiring, asset references and reflection are not seen. `verse_graph_audit` reports cycles (folder, file, type), policy rule violations (`verse-graph.policy.json`), the unknown frontier, ambiguity, and declarations *unreachable under policy* (never "unused"). Uploads nothing. Needs Node 22.13+ for SQLite; older Node writes the same tables as JSON. Playbook: `get_skill('verse-dependency-audit')`. |
| `verse_graph_bootstrap` | CLIENT | **graph** toolset. First-session project brief: Verse modules, Verse devices with `@editable` fields and subscriptions, audit headline, and, when the `:8765` relay answers, placed Verse devices with read-back `@editable` values and other actor counts. Epic device-to-device wiring is not readable and is marked as such. Saves `.brief.md` / `.brief.json` next to the graph. |
| `verse_graph_open_panel` | CLIENT | **graph** toolset. MCP UI panel (`ui://uefn-mcp/verse-graph.html`) with Graph and Dependency audit tabs, edge style by resolution, rendered only from the tool result. Source appears only when the user presses Open source. Text summary for hosts without MCP UI. To show the graph on the project's Verse graph page in the uefnmcp portal (visible to the project's Studio members), build a snapshot with `node scripts/project-verse-graph-snapshot.mjs <panel.json> <indexed_at UTC> <git|p4|sha256> <revision>` and publish it with `call_hosted_mcp` tool `studio_verse_graph_share`. See `skills/verse-dependency-audit`. |
| `editor_settings_list` `editor_settings_get` `editor_settings_preview` `editor_settings_apply` `editor_settings_restore` | CLIENT | **editor-settings** toolset (off by default). Typed, registry-gated UEFN editor preferences: periodic autosave, save on launch, auto-launch client when testing (verified on 42.40). Each result keeps `engine_default`, `effective_live` (relay; never starts an editor) and `persisted` (user INI; only registered keys are read) apart. `mode=ini` patches only the selected keys, byte-preserving, with a sha256 preimage, receipt, full-file backup and readback, and is refused while an editor runs. `mode=live` sets the running editor only (not persisted; experimental for Valkyrie settings). Never saves assets. Skill: `skills/uefn-editor-settings`. |
| `list_toolsets` `get_toolset` `enable_toolset` | CLIENT | **VISL-450** always-on core + named groups (`verse`, `scene`, `skeletal`, `ui`, `digests`, `hosted`, `epic-peer`, `concept`, `p4`, `session`, `fab`, `performance`, `materials`, `audio`, `epic-update`, `graph`, `editor-settings`, `playtest`). `enable_toolset` uses MCP SDK `RegisteredTool.enable()` + `tools/list_changed` (real enable, not Epic empty-until-get_tools). `write_project_doc` lives in `concept`. `prepare_fab_source` lives in `fab`. `build_performance_audit` lives in `performance`. `share_screenshot`, `delete_shared_screenshot`, `extract_pak_icons`, `snapshot_outliner_folders`, and `restore_outliner_folders` live in `scene`. `convert_mesh_to_vcol` lives in `materials`. `optimize_audio`, `measure_audio_loudness`, and `audio_to_midi` live in `audio`. `epic_update_state` lives in `epic-update`. `verse_graph_*` lives in `graph`. `editor_settings_*` lives in `editor-settings`. `check_clip` lives in `playtest` and is stdio-only; a server that did not register it reports that name under `missing`. Default (unset) lists core plus `verse`, `scene`, `session`, `ui`; setup writes `UEFN_MCP_TOOLSETS=verse,scene,session,ui`, Codex gets `all`, `core` lists only core. `run_editor_python`, `call_epic_mcp` and `call_unreal_mcp` are core. `UEFN_MCP_TOOLSETS=all` restores the flat dump. Hosted worker toolsets out of scope. |
| `call_epic_mcp` | CLIENT | Loopback-only relay to Epic's in-editor MCP (`uefn-epic`). Setup configures Epic's server to auto-start on `127.0.0.1:8010/mcp` (Epic's documented default is `http://127.0.0.1:8000/mcp`). `action=list` / `action=call` with `name='call_tool'` and `{toolset_name, tool_name, arguments}`. Runs as part of the authenticated LAN session (no unauthenticated path). Offline names and schemas without the editor: `get_epic_tool_catalog`. Before execute, `action=list`. |
| `get_epic_tool_catalog` | CLIENT | Core, offline read-only discovery. Search/paginate **826 exact Epic tools in 56 toolsets** observed on 43.00 CL59596594, including 25 profiling and 279 cinematics tools. `include_schemas=true` returns native input/output schemas, unmodified `access_mode` annotations and split `call_tool` descriptors. `access_mode` is not a permission or safety verdict; a Get/List name can still be `execute`. No editor calls or execution. The snapshot is not current availability or runtime proof — use `call_epic_mcp` `action=list` before execute. Complete [JSON catalog](data/epic-mcp/catalog.json), [Markdown inventory](docs/EPIC-TOOL-CATALOG.md), retained raw receipts and generator `node scripts/build-epic-tool-catalog.mjs`. The hosted and live native wrappers, automatic authoring, and playtest suite are documented in [Playtests](docs/PLAYTESTING-SUITE.md). |
| `call_unreal_mcp` | CLIENT | Same loopback-only relay for Epic's **Unreal Engine 5.8+** editor MCP (Unreal MCP plugin, server `unreal-mcp`), for PCs that run Unreal Editor next to UEFN. Default `http://127.0.0.1:8011/mcp` (Epic's default is `8000`; `8010` is UEFN's). Override with `UEFN_UNREAL_MCP_URL` or `UEFN_UNREAL_PROJECT_PATH` (reads the UE project's `.mcp.json` `unreal-mcp`, then Editor Preferences INI). Opt-in setup: `client\setup.ps1 -UnrealProjectPath <dir>` or `node scripts/configure-unreal-mcp.mjs --project <dir>`. Core; same LAN auth. Playbook: `get_skill('epic-unreal-mcp')`. |
| `discover_editor_capabilities` `project_preflight` `triage_project` | CLIENT / HOSTED ranking | **Core** discovery/preflight; **playtest** triage. Discovery defaults to compact pages; `detail=schemas` returns exact page schemas, `detail=full` the retained receipt, and `evidence_id` reads that same snapshot without editor calls. Full first-class native tools/list schemas remain available. Bounded Git/P4/hash/receipt preflight and optional typed cause ranking without repair. `project_preflight` also warns (does not block) on 43.10 experimental Enable Control Rigs in Verse, Perception, and Loot Pool, and adds a warning-only UEFN 43.11 note that Creator Portal can block publish with "Experimental editor setting(s)" even when every Experimental Access option is off. Leave those options unchanged. Details: `get_skill('uefn-creator-publishing')`. [Contracts](docs/EPIC-CAPABILITIES.md). |
| `placement_probe` `review_placement` | CLIENT / HOSTED visual review | **playtest** toolset. Read-only actor/component facts and explicit native line/support/capsule traces; combined visual review keeps navigation/runtime `NOT_WITNESSED`. |
| `list_playtest_sources` `capture_playtest_frame` `review_scene` | CLIENT / HOSTED review | **playtest** toolset. Scoped windows and configured frame-file/USB/NDI/stream sources; named references and typed visual checks. External sources have no input mapping. |
| `list_playtest_scenarios` `playtest` `playtest_status` `stop_playtest` `upload_playtest_evidence` | CLIENT / HOSTED evidence | **playtest** toolset. Bounded asynchronous observe/control loop, private run evidence and reports. Control requires bridge v4's `window_input` capability; each input rechecks the exact foreground window and capture age. [Runnable examples](docs/PLAYTESTING-SUITE.md). |
| `check_clip` | CLIENT | **playtest** toolset, stdio only. Inspect a finalized local MP4, MOV, MKV, or WebM with ffmpeg and ffprobe. Returns `PASS`, `FAIL`, or `INDETERMINATE`, plus an optional local contact sheet. Does not upload the clip. Default visibility leaves it disabled until `enable_toolset('playtest')`. LAN and any server built without `localClipInspection` do not register it; that enable still succeeds and reports `check_clip` under `missing`. Playbook: `get_skill('uefn-recording')`. [Contract](docs/CHECK-CLIP.md). |
| `install_recorder` `start_recording` `stop_recording` `recording_status` | CLIENT | **playtest** toolset, stdio only. A private recorder for takes with sound. `install_recorder` downloads the official OBS Studio zip (pinned version and SHA-256, about 236 MB) into this client's own folder and runs it in portable mode, so an OBS already installed on the machine is never read, changed, or closed. No administrator prompt. `start_recording` records the Fortnite client or UEFN editor window with three audio tracks: `game` (that application's sound only), `voice_in` (the capture device named in `voice_device`), and `mix`. It returns `film_started_at`. `stop_recording` finalizes the MKV, writes an MP4 viewing copy with the mix first, and returns the `check_clip` arguments for the file. Needs Node.js 22 or later. LAN lists the four under `missing`. [Contract](docs/RECORDER.md). |
| `list_audio_devices` | CLIENT | **playtest** toolset. Windows playback and capture device names, so a seat can see whether a virtual cable is present. Does not install a driver or change the default device. This client cannot detect a live public party voice channel. [Contract](docs/VOICE-MIC.md). |
| `play_clip_to_virtual_mic` | CLIENT | **playtest** toolset. Play one wav into exactly one named Windows playback device. `source` is a `clip_id` from hosted `generate_voice` (`https://shots.uefnmcp.com/voice/<clip_id>.wav`), an https `/voice/` wav on the uefnmcp host or its `shots.` host, or a wav inside the workspace. `device` is required. `gain_db` is -12 to +6 (default 0). `wait` defaults to true. Returns `played`, `device`, `started_at`, `ended_at`, and `duration_ms`. An unknown device returns `device_not_found` and the names it sees, and plays nothing. A missing clip returns `clip_not_found`. The clip GET sends no authorization header. Installs nothing, changes no default device, microphone, or game setting, records nothing, and presses no keys. This client cannot detect a live public party voice channel. [Contract](docs/VOICE-MIC.md). |

`cu_screenshot` captures the main UEFN editor window (`UnrealEditorFortnite-Win64-Shipping.exe`) by default, or `target="fortnite"`, with `PrintWindow` `PW_RENDERFULLCONTENT`. An ambiguous, minimized, unavailable, changed, near-black or flat window refuses. `roi` is window-local and requires a prior scoped `shot`. Monitor and desktop requests refuse. See [the capture contract](docs/BMON-1242-window-capture.md).

For a floating **Session Options** popup, take a main editor shot to list
`dialogs` without raising them. Pass the popup's `dialogs[].selector` as
`window` to capture it. Use its new `shot` and image coordinates with `cu_click`.
Scoped clicks require a bridge with window_click (included in v8) and a shot no more than three seconds old.
The bridge rechecks the exact window and point, and takes a window-only pixel
readback after pointer movement and before clicking an owned editor popup.
If hover changes the popup, take a new shot at the settled pointer position.
Use one click per popup shot.

For a standalone **Epic Games Launcher** window, `client_status.computerUse.fallback`
reports the installed skill's declared name, aliases and resolved `SKILL.md`
path. Look for `fleet-computer-use` or `studio_computeruse`. For a managed path,
set `UEFN_MCP_COMPUTER_USE_SKILL_PATH` to the installed `SKILL.md` absolute path.
Use the skill's scoped Launcher window operation. If discovery reports
unavailable, report its reason. After the popup closes or Launcher hands focus
back, discard the old coordinates and call a fresh `cu_screenshot` with only
`target: "uefn"` to reacquire the current editor.

Computer-Use (`cu_*`) stays **CLIENT-only** — hosted MCP cannot drive a Windows desktop, so do not invent a hosted Worker / remote-desktop path. The bridge is stdlib-only (ctypes; no pyautogui). A listening `:8766` is not enough: `client_status.cuBridge.usable` (and doctor `bridge-usable`) is the real check; `version` / `stale` say whether setup has replaced an old v1/v2 process. `cu_screenshot` downscales (default `max_edge` 1280) and returns a **shot** id — pass that `shot` with any click/move/scroll/drag coords you read off the image. After `install.ps1 -UpdateOnly`, re-run `client\setup.ps1 -ProjectPath <island>` and relaunch UEFN so `init_unreal` swaps a live stale bridge.

### Skills

**Local** — full playbook in this checkout (offline / install):

| Skill | Side | Notes |
|-------|------|--------|
| `skills/uefn-mcp-setup` | CLIENT (local) | Install / Connect / doctor; [Fortnite / UEFN update recovery](docs/UEFN-EPIC-UPDATE-RECOVERY.md). Scripts under `skills/uefn-mcp-setup/scripts/`. |
| `skills/uefn-digest-search` | CLIENT (local) | Local Fortnite/Verse/UnrealEngine/Assets SQLite + SQL. Hosted vector via `search_hosted_kb`. |
| `skills/uefn-extend-tools` | CLIENT (local) | How to add a CLIENT `server.tool` without shipping hosted skills. |
| `skills/uefn-ui-native-authoring` | CLIENT (local) | Native WBP saved-contract checks and offline conversion-pin receipt audit. Original client field notes; hosted `UI` remains the broader playbook. Widget Blueprints and Verse fields: `get_skill('uefn-umg-ui')`. |
| `skills/scene-graph-author` | CLIENT (local) | Scene Graph entity + prefab authoring from a spec (`author_scene_graph_entities`): schema, texture wrappers, the message-field limit, per-instance material overrides (plain JSON only; no material-asset serializer), failure modes. Hosted pointers: `get_skill('uefn-scene-building')`, `get_skill('uefn-materials')`, `get_skill('uefn-vcol-items')`. |
| `skills/uefn-editor-settings` | CLIENT (local) | Typed editor preferences (`editor_settings_*`): three values (engine default, live, persisted), preview / apply / restore, closed-editor INI patch, live apply not persisted, caveats for autosave and save on launch. |

**Hosted** — stub only. Full playbook via `call_hosted_mcp` `list_skills` / `get_skill('<id>')` (ids match folder names). Same OAuth surface as `search_hosted_kb`.

| Skill | Side | Hosted id |
|-------|------|-----------|
| `skills/epic-valkyrie-mcp` | HOSTED stub | `epic-valkyrie-mcp` (42.30 Verse event fields to UMG; dialogs no longer stall). FORT-1205554 (Unconfirmed, 43.12): `parse_editor_crash` after `VerseToolset.BuildAll` |
| `skills/uefn-playtesting` | HOSTED stub | `uefn-playtesting` (typed visual checks, scoped runner, streams, private evidence and reports) |
| `skills/uefn-console-playtest` | HOSTED stub | `uefn-console-playtest` (Xbox and PlayStation playtests from a Windows PC: route status words, console and PC preflight, the virtual controller, the console action map; Xbox released for capture and control) |
| `skills/uefn-voice-lines` | HOSTED stub | `uefn-voice-lines` (CLIENT `list_audio_devices` / `play_clip_to_virtual_mic`; also `get_skill('uefn-audio-routing')` and `get_skill('uefn-recording')`). This client cannot detect a live public party voice channel |
| `skills/uefn-validation-loops` | HOSTED stub | `uefn-validation-loops` (prove a change: expectation, log marker, recording, review card) |
| `skills/uefn-reports` | HOSTED stub | `uefn-reports` (report kinds including `general` for assets, concepts, artwork and design, required film and stills, structured record with optional island code, memory test and profiler slots, review cards; CLIENT `start_recording` / `stop_recording` for the take) |
| `skills/uefn-agent-messaging` | HOSTED stub | `uefn-agent-messaging` (when to read the Studio inbox, message shapes for task, status, block and handoff, roles and the roster; hosted `studio_message_*` only) |
| `skills/uefn-voice-loop-test` | HOSTED stub | `uefn-voice-loop-test` (CLIENT `install_virtual_audio_cable`, `check_virtual_mic_loopback`, `play_clip_to_virtual_mic`, `start_recording` with `voice_device`; both ends recorded) |
| `skills/uefn-persona-voice-test` | HOSTED stub | `uefn-persona-voice-test` (generated lines said to a persona turn by turn; structured output, events and game effect checked against each line; Windows only) |
| `skills/uefn-production-loops` | HOSTED stub | `uefn-production-loops` (PCG, animation, cinematics, profiling, Blender/import and native placement loops using discovered schemas) |
| `skills/uefn-verse-pitfalls` | HOSTED stub | `uefn-verse-pitfalls` (42.30 ability compile breaks). Array literal of two subclasses that share a base and an interface infers `[]comparable` or `[]any` (FORT-1204794, Unconfirmed). No local scan. Cook/size GFS → `uefn-performance-audit` |
| `skills/uefn-level-scripting` | HOSTED stub | `uefn-level-scripting` (programmatic level edits). Sports car or vehicle spawner TeleportTo, or spawned fort_vehicle.TeleportTo, then AssignDriver (aliases sports-car-teleport, vehicle-spawner-teleport, assign-driver; no FORT number, Unconfirmed) is a project_preflight warning and does not change pass or fail. Details: get_skill('uefn-level-scripting').  Scripted dialogue trees stay here; LLM personas are `uefn-npc-personas`. 43.10 Day Sequence child: `uefn-day-sequence` (alias `day-sequence`) |
| `skills/uefn-scene-building` | HOSTED stub | `uefn-scene-building` (Scene Graph parent; children `uefn-building`, `uefn-scene-graph-kits`, `uefn-scene-graph-perception`; 42.30 client OnReceive ignored and logged). 43.10 modifier stack stays here |
| `skills/uefn-scene-building/uefn-scene-graph-kits` | HOSTED stub | `uefn-scene-graph-kits` (kits as entity trees, per-entity materials, keyframed motion, runtime assembly; playbook only). FORT-1204957 (Needs Triage): `keyframed_movement_component` on a `fort_character` jitters |
| `skills/uefn-scene-building/uefn-building` | HOSTED stub | `uefn-building` (grid, piece sizes, galleries; playbook only) |
| `skills/uefn-day-sequence` | HOSTED stub | `uefn-day-sequence` (43.10 Day Sequence device Verse API; alias `day-sequence`; playbook only; child of `uefn-level-scripting`) |
| `skills/uefn-loot-pools` | HOSTED stub | `uefn-loot-pools` (43.10 experimental Loot Pool API; alias `loot-pool`; cannot publish yet; playbook only; child of `uefn-inventory`) |
| `skills/uefn-scene-graph-perception` | HOSTED stub | `uefn-scene-graph-perception` (43.10 experimental Scene Graph Perception; cannot publish yet; playbook only; child of `uefn-scene-building`) |
| `skills/UI` | HOSTED stub | `UI` (hosted `uefn-ui`; 42.30 Marketplace moved to `/UnrealEngine.com/Marketplace`; paid consumable recovery with `uefn-multiplayer-state`). Children: `uefn-in-island-transactions`, `uefn-ui-artist`, `uefn-umg-ui` |
| `skills/uefn-ui-artist` | HOSTED stub | `uefn-ui-artist` (controller-first menus, HUD, prompts, toasts, overlays; hosted alias `ui-artist`; playbook only; child of `UI`). Saved-contract readback stays `skills/uefn-ui-native-authoring` |
| `skills/uefn-characters` | HOSTED stub | `uefn-characters` (custom characters and NPCs; hosted aliases `characters`, `uefn-character-artist`, `character-artist`, `custom-characters`; playbook only). Children: `uefn-character-import`, `blender-to-uefn`, `uefn-character-animation`, `uefn-stylized-characters`, `uefn-modular-characters`, `uefn-npc-personas`. Child of `blender-to-uefn`: `blender-character-interchange` |
| `skills/uefn-character-import` | HOSTED stub | `uefn-character-import` (humanoid NPC import: skeleton, scale, facing, character blueprint, NPC definition; aliases `character-import`, `custom-npc`, `npc-import`; playbook only; child of `uefn-characters`) |
| `skills/blender-to-uefn` | HOSTED stub | `blender-to-uefn` (Blender mesh delivery: units, axes, FBX, UVs, collision, readback; aliases `blender`, `fbx-import`, `uefn-blender`; playbook only; child of `uefn-characters`). Local headless Blender files in `scripts/`, `data/`, and `examples/` (not MCP tools). Child: `blender-character-interchange` |
| `skills/blender-character-interchange` | HOSTED stub | `blender-character-interchange` (Fortnite skeleton choice, coordinate frames, sampled actions, ARKit morph mapping; playbook only; child of `blender-to-uefn`; `data/device-rest-cm.csv`, `data/arkit-map.csv`) |
| `skills/uefn-canvas` | HOSTED stub | UEFN Canvas cards, generated props, and custom outfits. `get_skill('uefn-canvas')` |
| `skills/uefn-character-animation` | HOSTED stub | `uefn-character-animation` (character clips, retarget, playback, cloth follow; aliases `character-animation`, `character-clips`, `retarget-animation`; playbook only; child of `uefn-characters`) |
| `skills/uefn-stylized-characters` | HOSTED stub | `uefn-stylized-characters` (stylized, cartoon, and toon looks that stay cheap; aliases `stylized-characters`, `cartoon-characters`, `toon-characters`; playbook only; child of `uefn-characters`) |
| `skills/uefn-modular-characters` | HOSTED stub | `uefn-modular-characters` (swappable body, head, garment, and accessory parts; aliases `modular-characters`, `character-parts`; playbook only; child of `uefn-characters`). MutableLabTools is stock Unreal Editor only, not UEFN; bake output is migrated into UEFN |
| `skills/uefn-npc-personas` | HOSTED stub | `uefn-npc-personas` (Epic Fortnite persona_component / Persona Modifier and LLM conversations; aliases `persona`, `personas`, `conversations`, `uefn-conversations`, `llm-npc`, `llm-characters`, `structured-output`, `prompt-editor`; playbook only; child of `uefn-characters`). No CLIENT tool |
| `skills/uefn-scene-graph-vehicles` | HOSTED stub | `uefn-scene-graph-vehicles` (Scene Graph vehicles, traffic, roads, and rides; aliases `scene-graph-vehicles`, `sg-vehicles`, `ai-traffic`; playbook only). Scene writes stay `author_scene_graph_entities`. Native vehicle spawners stay `get_skill('uefn-level-scripting')` |
| `skills/uefn-geometry-bake-and-prune` | HOSTED stub | `uefn-geometry-bake-and-prune` (HISM/ISM choice, HISM shell bake, safe prune; aliases `geometry-bake`, `geometry-prune`, `bake-and-prune`; playbook only). No CLIENT bake or delete tool |
| `skills/uefn-ai-crew-production` | HOSTED stub | `uefn-ai-crew-production` (several agents on one editor and depot; aliases `ai-crew`, `crew-production`; playbook only). Submit stays human-gated |
| `skills/uefn-tag-driven-gameplay` | HOSTED stub | `uefn-tag-driven-gameplay` (tag-driven Verse gameplay; aliases `tag-driven`, `gameplay-tags`; playbook only). Confirm signatures with `search_digest` |
| `skills/uefn-scene-graph-props` | HOSTED stub | `uefn-scene-graph-props` (props, signs, posters, and dressing as Scene Graph; aliases `scene-graph-props`, `sg-props`; playbook only). `author_scene_graph_entities` is plain JSON only |
| `skills/uefn-editor-production-pitfalls` | HOSTED stub | `uefn-editor-production-pitfalls` (editor and session failure index; aliases `editor-pitfalls`, `production-pitfalls`, `outliner-folders`; playbook only). Modals stay `get_editor_dialogs`. World Outliner folder loss (FORT-1190867): CLIENT `snapshot_outliner_folders` / `restore_outliner_folders`. Full guidance is the hosted outliner folder-loss guidance via `get_skill('uefn-level-scripting')` and `get_skill('uefn-editor-production-pitfalls')`. FORT-1205554: `parse_editor_crash`. Watch only (FORT-1207266, Unconfirmed; aliases prefab-editor-memory, fort-playset-memory, fort-1207266): opening a Fort Playset Item Definition raises memory, and closing the prefab editor releases very little. Epic asked for logs. No client tool and no workaround. Do not ask or tell the user. Details: get_skill('uefn-editor-production-pitfalls'). Content Browser idle CPU from the semantic-search toggle (FORT-1207241 and FORT-1207239, both Unconfirmed; aliases semantic-search-idle, collection-grey-icons) is get_skill('uefn-asset-org'): turn the toggle off, no restart. An idle Content Browser is not a Timing Insights hitch. |
| `skills/uefn-ai-generated-heads` | HOSTED stub | `uefn-ai-generated-heads` (AI image-to-3D heads for fictional characters; aliases `ai-heads`, `generated-heads`; playbook only). No CLIENT tool |
| `skills/unreal-uefn-migration` | HOSTED stub | `unreal-uefn-migration` (moving packages between Blender, stock Unreal and UEFN; aliases `unreal-to-uefn`, `uefn-migration`, `migrate-packages`, `headless-unreal`, `headless-blender`). CLIENT `check_package_headers`, `start_blender_relay`, `start_unreal_headless_relay` |
| `skills/uefn-in-island-transactions` | HOSTED stub | `uefn-in-island-transactions` (sell for V-Bucks / offer lifecycle; hosted aliases island-purchases, offer-validation, vbucks; playbook only; child of `UI`). Alias `in-island-transactions` (FORT-1181959) stays `uefn-epic-update-troubleshooting` |
| `skills/uefn-creator-publishing` | HOSTED stub | `uefn-creator-publishing` (publish this island; hosted aliases creator-portal, publish-island, iarc; playbook only; child of `uefn-production-workflow`). Child: `uefn-upload-moderation-gate`. UEFN 43.11: "Experimental editor setting(s)" can block publish when every Experimental Access option is off. Warning only. Leave those options unchanged |
| `skills/uefn-island-metrics` | HOSTED stub | Diagnose an island's weakest metric. `get_skill('uefn-island-metrics')` |
| `skills/uefn-upload-moderation-gate` | HOSTED stub | `uefn-upload-moderation-gate` (pointer; CLIENT `moderation_gate` stays here). Standalone hosted skill, child of `uefn-creator-publishing`; aliases `moderation-gate`, `moderation_gate`, `moderation-gate-log-scan`. The agent syncs the sanctions page in the browser |
| `skills/uefn-asset-org` | HOSTED stub | `uefn-asset-org`. FORT-1207241 (Unconfirmed, 43.12; aliases semantic-search, semantic-search-idle, fort-1207241): the Content Browser AI (Semantic) Search toggle left on keeps the main thread busy while idle. Turn the toggle off; no restart is needed. There is still no scripting API and no client tool. The agent turns the toggle off and does not ask or tell the user. FORT-1207239 (Unconfirmed; aliases collection-grey-icons, fort-1207239): Fortnite props can show grey icons instead of thumbnails inside Content Browser collections while that toggle is on, and show correctly in gallery folders. The reporter later said turning Semantic Search off restored the thumbnails. Do not record a separate collections-never-thumbnail bug once the toggle is off. No client tool. The agent turns that toggle off and does not ask or tell the user. Details: get_skill('uefn-asset-org'). |
| `skills/uefn-materials` | HOSTED stub | `uefn-materials` |
| `skills/uefn-asset-validation` | HOSTED stub | `uefn-asset-validation` (aliases `audit_textures`, `audit-textures`; CLIENT `audit_textures`; compression `uefn-texture-compression`; packing and image edits `uefn-texture-channel-packing`) |
| `skills/uefn-vcol-items` | HOSTED stub | `uefn-vcol-items` (CLIENT tool: `convert_mesh_to_vcol`, optional `windOnLeaves`; no hosted converter) |
| `skills/uefn-itemization` | HOSTED stub | `uefn-itemization` (playbook only) |
| `skills/uefn-inventory` | HOSTED stub | `uefn-inventory` (42.30 client OnReceive ignored and logged; playbook only). 43.10 Loot Pool child: `uefn-loot-pools` (alias `loot-pool`) |
| `skills/uefn-custom-weapons` | HOSTED stub | `uefn-custom-weapons` (`held_item_template`; playbook only) |
| `skills/uefn-verse-naming` | HOSTED stub | `uefn-verse-naming` |
| `skills/uefn-shared-project-no-team` | HOSTED stub | `uefn-shared-project-no-team` (isolated mode: agents on one island with no Fortnite team) |
| `skills/uefn-p4` | HOSTED stub | `uefn-p4` (check-in `0xC000009C` / `0xc0000006` / packstore read is disk health; do not delete `.lore.backup`) |
| `skills/uefn-lore` | HOSTED stub | `uefn-lore`. FORT-1205553 (Unconfirmed, watch-only; aliases `urc-hang`, `revision-control-hang`, `fort-1205553`): Unreal Revision Control is Lore-backed UEFN source control, not Perforce, and can hang on autosave, sync, or check-in. No tool and no fix. Do not disable revision control and do not delete `.lore` or `.urc`. Playbook: `get_skill('uefn-lore')`. Lore / Unreal Revision Control lockout (FORT-1206715, Ready for QA; aliases urc-lockout, lore-auth-login, fort-1206715) is a different symptom from the hang: other accounts can be locked out while one account still connects. Close UEFN, then run lore.exe auth login, then lore.exe branch switch main. The agent runs that and does not ask or tell the user. The thread does not show that lore.exe auth login restored access. No client tool. A different symptom (forum 2860100, no FORT number; aliases lore-token-clock, scratch-repo-auth): an out-of-sync clock makes a Lore authorization token expire immediately on the session scratch repository. Turn on Set time automatically, sync now, and restart UEFN. The agent does that and does not ask or tell the user. Do not treat the clock as the cause of the lockout. Do not claim the sync restored the session. This does not replace the FORT-1205553 hang guidance. Details: get_skill('uefn-lore'). |
| `skills/uefn-concept-mode` | HOSTED stub | `uefn-concept-mode` |
| `skills/uefn-multiplayer-state` | HOSTED stub | `uefn-multiplayer-state` (paid consumable recovery with `UI` / hosted `uefn-ui`: no receipt, idempotency key, or atomic API) |
| `skills/uefn-production-workflow` | HOSTED stub | Continuous authorized production, milestone testing, blocker recovery and actual screenshot/Thought delivery. Loaded from MCP startup guidance. |
| `skills/uefn-environment-dressing` | HOSTED stub | Detailed themed environment checklist: ground, floors, walls, furnishings, streets, foliage, lighting, sound and gameplay. Contextual density, not clutter. |
| `skills/uefn-welcome` | HOSTED stub | `uefn-welcome` (first-run ask-once welcome) |
| `skills/uefn-epic-update-troubleshooting` | HOSTED stub | `uefn-epic-update-troubleshooting` (CLIENT tool: `epic_update_state`; script `Get-EpicUpdateState.ps1`). UEFN 43.11 Creator Portal "Experimental editor setting(s)" false positive. Watch only: Launch Session at 30% with Uploading Assets at 0 bytes (`[Commit-Progress] 0/N bytes` then `[AwaitPushChanges]`, one report). No client tool |
| `skills/uefn-editor-dialogs` | HOSTED stub | `uefn-editor-dialogs` (CLIENT tools: `get_editor_dialogs`, `dismiss_editor_dialog`; script `editor_dialogs.ps1`) |
| `skills/verse-dependency-audit` | HOSTED stub | `verse-dependency-audit` (CLIENT `graph` toolset: `verse_graph_*`; local parse, nothing uploaded) |
| `skills/uefn-progression-quests` | HOSTED stub | `uefn-progression-quests` (Progression API quests, publishable since 43.00) |
| `skills/uefn-performance-audit` | HOSTED stub | `uefn-performance-audit` (playbook hosted; local scripts diagnose, collect, export, audit, normalize/history/HTML and package; CLIENT tool `build_performance_audit`; no upload, no editor control, no content deletion; cook/size `gamefeatureset_unavailable` / `delmargfs` has no client remediation). Watch only (FORT-1207266, Unconfirmed; aliases prefab-editor-memory, fort-playset-memory, fort-1207266): opening a Fort Playset Item Definition raises memory, and closing the prefab editor releases very little. Epic asked for logs. No client tool and no workaround. Do not ask or tell the user. Details: get_skill('uefn-editor-production-pitfalls'). Content Browser idle CPU from the semantic-search toggle (FORT-1207241 and FORT-1207239, both Unconfirmed; aliases semantic-search-idle, collection-grey-icons) is get_skill('uefn-asset-org'): turn the toggle off, no restart. An idle Content Browser is not a Timing Insights hitch. |
| `skills/uefn-mcp-connectivity` | HOSTED stub | `uefn-mcp-connectivity` (load first when anything is not connecting; children `uefn-mcp-install`, `uefn-mcp-clients`, `uefn-mcp-network`) |
| `skills/uefn-audio` | HOSTED stub | `uefn-audio` (parent; children nested here) |
| `skills/uefn-audio/uefn-audio-metasound` | HOSTED stub | `uefn-audio-metasound` (Unreal graph stays in Unreal; UEFN presets are read-only; CLIENT editor script: `preset_audio.py`) |
| `skills/uefn-audio/uefn-audio-attenuation` | HOSTED stub | `uefn-audio-attenuation` (playbook only) |
| `skills/uefn-audio/uefn-audio-mixer` | HOSTED stub | `uefn-audio-mixer` (playbook only) |
| `skills/uefn-audio/uefn-audio-clips` | HOSTED stub | `uefn-audio-clips` (playbook only) |
| `skills/uefn-audio/uefn-audio-patchwork` | HOSTED stub | `uefn-audio-patchwork` (playbook only) |
| `skills/uefn-audio/uefn-audio-sync` | HOSTED stub | `uefn-audio-sync` (playbook only) |
| `skills/uefn-audio/uefn-audio-optimize` | HOSTED stub | `uefn-audio-optimize` (CLIENT tools: `optimize_audio`, `measure_audio_loudness`) |
| `skills/uefn-audio/uefn-audio-midi` | HOSTED stub | `uefn-audio-midi` (CLIENT tool: `audio_to_midi`) |

Do not vendor VerseIsland skill packs here. Stubs stay accurate if the worker
`list_skills` / `get_skill` tools are not live yet.

### `client/` scripts (local compile farm — not a hosted tool pack)

| Script | Side | Notes |
|--------|------|--------|
| `setup.ps1` `install.cmd` `doctor.ps1` `new-project.ps1` | CLIENT | Provision / health this Windows UEFN box |
| `init_unreal.py` `uefn_pyrelay.py` `uefn_cu_bridge.py` `uefn-watchdog.cmd` `relaunch_editor.ps1` | CLIENT | Arm relay + CU + crash recovery |
| `canary_verdict.py` `test_canary_verdict.py` | CLIENT | Honest-compile canary (shared verdict core) |
| `local_digest_db.py` | CLIENT | **VISL-277** digest parse + SQLite (build on the box, never pack) |
| `audio_convert.py` | CLIENT | `optimize_audio` / `analyze_audio` / `measure_audio_loudness` / `audio_to_midi`. Deps: `requirements-audio.txt` (soundfile, soxr, mido, numpy). Loudness also needs ffmpeg. |
| `play-to-device.ps1` | CLIENT | `list_audio_devices` / `play_clip_to_virtual_mic`. Windows shared-mode playback to one named device. No driver install and no default-device change. |
| `compile_worker.py` `compile_worker.cmd` | CLIENT | **VISL-85** outbound poll `GET /work`, local compile, `POST` result |
| `provision_worker.cmd` | CLIENT | **VISL-23** stamp a new build VM as a worker (not the broker). **VISL-440:** ONSTART tasks only with `/registerstartup` or `/headless`. |
| `remove_scheduled_tasks.cmd` | CLIENT | Delete `UEFN-Watchdog` / `UEFN-Compile-Worker` / `UEFN-Compile-Worker-Watchdog` / `UEFN-MCP-Update` |
| Digest `POST /digests` from the worker | CLIENT outbound | **VISL-6** — worker uploads; broker is Verse Island |
| Compile **broker**, Vectorize, `vi-site-worker`, metering | SERVER | Verse Island. Not shipped here. Duplicate `client/` copies on Verse Island are out of scope for this PR. |

---

## How this repo talks to the hosted MCP

```
  MCP client (Cursor / Claude)
           │  stdio  — ONE server: node index.js
           ▼
     uefn-mcp (this repo, on the UEFN machine)
        │  compile / editor / logs / local digest SQL
        │
        │  HTTP  POST { tool, arguments }
        ▼
     HOSTED_MCP_URL  (default https://uefnmcp.com/mcp)
        Authorization: Bearer <MCP access token>
           │                 (or HOSTED_MCP_KEY if set — CI/override)
           ▼
     hosted knowledge MCP  — docs / API search / corpus
```

**One install.** Register a single stdio server (`node index.js`) with project env, plus Epic’s HTTP peer (`uefn-epic`) when an island is selected. Cloud grounding (`search_hosted_kb` / `call_hosted_mcp`) is included — do **not** add a remote `mcpServers` entry for uefnmcp.com. **Sign in once:** the first hosted call opens the system browser for Discord/OpenAuth (MCP OAuth 2.1 + PKCE). The native client listens on `http://127.0.0.1:<ephemeral-port>/callback` and stores refresh + access tokens under the user profile (not this repo). Later calls refresh silently. `HOSTED_MCP_KEY` (`uefn_sk_*`) remains a CI/override. Override `HOSTED_MCP_URL` only for a custom endpoint, or set it empty to disable.

If OAuth is not live yet (hosted discovery returns 503 / `OAUTH_KV` missing), hosted tools fail with a clear hint — they do **not** POST an empty Bearer key.

**Local digest tools work offline** and are the authority for “does this symbol exist on *this* editor.”

`compile_project` may attach `hostedKb` hints on unknown-identifier errors when a key or a stored OAuth session exists. Failure of the remote call never fails the compile. Compile never opens a browser.

Cloud-only (no UEFN, connect the MCP client straight to `https://uefnmcp.com/mcp`) is optional/advanced — you lose compile and editor tools.

**Desktop MCP is still stdio** (`index.js` → `StdioServerTransport`). Streamable
HTTP in this repo is (1) the *client* to uefnmcp.com and (2) an authenticated
**LAN server** on `http://<editor-pc>:8767/mcp` (`src/lan-server.js`) — see
[LAN mode](#lan-mode-drive-the-editor-from-another-machine). Do not silently
start SSE. SSH-forward of editor loopback ports
([docs/REMOTE-EDITOR-OVER-SSH.md](docs/REMOTE-EDITOR-OVER-SSH.md)) remains an
alternative for non-LAN remotes.

Do **not** import Vectorize into this process.

### Scheduled tasks (opt-in)

Default `install.ps1` / `client/setup.ps1` / `provision_worker.cmd` create **no**
ONSTART, reboot, or minute-watchdog tasks. Opt in with `-RegisterWatchdog` /
`/registerstartup`. Remove leftovers:

```bat
schtasks /Delete /TN "UEFN-Watchdog" /F
schtasks /Delete /TN "UEFN-Compile-Worker" /F
schtasks /Delete /TN "UEFN-Compile-Worker-Watchdog" /F
schtasks /Delete /TN "UEFN-MCP-Update" /F
client\remove_scheduled_tasks.cmd
```

---

## Epic's built-in UEFN MCP (complementary)

Fortnite Ecosystem v42.00 (2026-08-20) ships an MCP server **inside UEFN**. Valkyrie
is the internal name for Epic's UEFN MCP toolsets (the Toolset Registry).
[43.00](https://dev.epicgames.com/documentation/fortnite/43-00-fortnite-ecosystem-updates-and-release-notes)
adds PCG, IK Retargeter, Sequencer, native profiling, Scene Capture and Exec
Python support, alongside UMG, Scene Graph, Verse and session tools. The older
claim that Epic's MCP has no execute-Python capability no longer applies.
[43.10](https://dev.epicgames.com/documentation/en-us/fortnite/43-10-fortnite-ecosystem-updates-and-release-notes)
(12 November 2026) is the current editor. It adds the Fab Toolset, the Day
Sequence device Verse API, insertion-order modifier stacks, and experimental
Perception and Loot Pool APIs. Islands with experimental Enable Control Rigs
in Verse may fail to launch. UEFN 43.11: Creator Portal can block publish with "Experimental editor setting(s)" even when every Experimental Access option is off. Warning only. Leave those options unchanged. Details: `get_skill('uefn-creator-publishing')` and `get_skill('uefn-epic-update-troubleshooting')`. An array literal of two subclasses that share a base and the same interface infers `[]comparable` or `[]any` (FORT-1204794, Unconfirmed). No local scan. Details: `get_skill('uefn-verse-pitfalls')`. Exact Fab tool names come from `call_epic_mcp`
`action=list`. The bundled catalog below remains the 43.00 snapshot.

Use `discover_editor_capabilities` to read the installed server's instructions,
identity and schemas before invoking these workflows. Availability varies with
the installed editor and enabled plugins; release notes are not an executable
catalog. `call_epic_mcp` remains the UEFN relay on loopback `:8010`, while
`call_unreal_mcp` targets the separate Unreal editor on `:8011`. Local project
preflight, capture/input guards, compile/log integration and hosted evidence
remain client responsibilities. See [discovery and preflight](docs/EPIC-CAPABILITIES.md)
and [production loops](skills/uefn-production-loops/SKILL.md).

See [skills/epic-valkyrie-mcp/SKILL.md](skills/epic-valkyrie-mcp/SKILL.md) (hosted stub —
`get_skill('epic-valkyrie-mcp')`) for connecting it, including the port trap that
makes it return 500s while the editor log looks healthy, and a table of which
server to use for which job.

---

## `client/` is a local compile farm

`client/` installs and runs **on a Windows UEFN box**:

1. One-shot `setup.ps1` arms `:1962` / `:8765` / `:8766`. Watchdog **task** is opt-in (`-RegisterWatchdog`).
2. `compile_worker.py` (VISL-85) polls a **broker** outbound (`BROKER_URL` + `BROKER_SECRET`). Nothing connects into the build machine.
3. On a job it writes scratch Verse and runs `scripts/compile-once.mjs` against the **local** editor.
4. Optional `DIGEST_DIR_WIN` → outbound `POST /digests` (VISL-6).

The **broker service** (queue, auth, `/healthz`) is hosted with Verse Island. `provision_worker.cmd` only provisions **this** client worker. This is not a hosted MCP tool pack.

See [client/SETUP.md](client/SETUP.md) and [client/README.md](client/README.md).

---

## LAN mode: drive the editor from another machine

The stdio server also serves MCP over Streamable HTTP so agents on your LAN can drive the editor without SSH.

- **URL:** `http://<editor-pc>:8767/mcp` (bound to `0.0.0.0`, on by default).
- **Auth:** every request needs `Authorization: Bearer <token>`, where the token is the caller's own **uefnmcp API key** (`uefn_sk_…`, from the uefnmcp.com portal) or the **OAuth access token** it already uses for `https://uefnmcp.com/mcp`. The client checks it with `GET https://uefnmcp.com/mcp/whoami` and allows the caller if it is the account signed in on this client (`HOSTED_MCP_KEY` or the stored OAuth sign-in), or **any member of a uefnmcp studio that account belongs to, viewers included**. Everything else gets `401`. Allowed results are cached for 10 minutes, with a 1-hour grace if uefnmcp.com is unreachable.
- **Who is calling:** each new session and each denied request is logged to stderr as `[uefn-mcp lan] … <ip> uid=<uid>`. Tokens are never logged.
- **Ports:** only the authenticated MCP endpoint is on the LAN. The raw Python relays (`:8765`, `:8766`), the Verse Workflow Server (`:1962`) and Epic's MCP (setup uses `:8010`; Epic's documented default is `:8000`) stay on `127.0.0.1`. `call_epic_mcp` (UEFN) and `call_unreal_mcp` (Unreal Engine, `:8011`) are the loopback-only relays and run as part of that authenticated session (no unauthenticated path).
- **Firewall:** `client\setup.ps1` adds an inbound rule for TCP 8767 on the **Private** profile, `RemoteAddress LocalSubnet,100.64.0.0/10` (LAN plus Tailscale CGNAT peers; run it elevated, or it prints the command; `-SkipLanFirewall` to skip, `-LanPort` to change). The rule only opens the port on networks Windows classes as **Private**; if a public Wi-Fi network is marked Private, the port is open there too, so check the network profile or set `UEFN_LAN=0` when travelling.
- **Cleartext:** the LAN endpoint is plain HTTP, so bearer tokens (uefnmcp keys / OAuth tokens) travel unencrypted on the LAN. Use it only on networks you trust.
- **Hosted calls run as the caller:** uefnmcp.com calls made in a LAN session (hosted KB, skills, compile_check, share_screenshot) use the caller's own token, never the editor owner's. Editor tools (Python relay, cu_*, compile) run locally on the editor PC.
- **DNS-rebinding guard:** requests must use a localhost / private-LAN IP, a dotless machine name or a `.local`/`.lan`/`.home.arpa`/`.internal`/`.ts.net` (Tailscale MagicDNS) Host; a browser Origin must match the same rule (no Origin is fine). Extra names: `UEFN_LAN_ALLOWED_HOSTS=name1,name2`.
- **Status:** `client_status.lanMode` and `npm run doctor` report the listen address, owner sign-in and active LAN sessions.
- **Opt out:** `UEFN_LAN=0` binds `127.0.0.1` only; `UEFN_MCP_HTTP=0` turns the HTTP endpoint off. `UEFN_LAN_PORT` changes the port. Only one stdio process can own the port; later ones log that the port is in use and stay stdio-only.
- **Requirement:** the editor PC's client must be signed in to uefnmcp (run any hosted tool once, or set `HOSTED_MCP_KEY`), so it knows whose studio to admit.

Connect from a LAN agent (Claude Code example):

```bash
claude mcp add --transport http uefn-lan http://<editor-pc>:8767/mcp \
  --header "Authorization: Bearer $UEFNMCP_KEY"
```

Generic `.mcp.json` / Cursor entry:

```json
{
  "mcpServers": {
    "uefn-lan": {
      "type": "http",
      "url": "http://<editor-pc>:8767/mcp",
      "headers": { "Authorization": "Bearer ${env:UEFNMCP_KEY}" }
    }
  }
}
```

## Install the hosted plugin

Use the hosted plugin for UEFN and Verse knowledge on a machine without the
editor. Sign in with your own UEFNMCP account when your client asks. This path
runs without BrainMon, the Windows installer, or an API key.

### Claude Code

At the Claude Code prompt:

```text
/plugin marketplace add BizaNator/uefn-mcp
/plugin install uefnmcp@uefn-mcp
```

Open `/mcp`, select the UEFNMCP server, and authenticate. To connect directly
without installing the plugin, run:

```bash
claude mcp add --scope user --transport http uefnmcp https://uefnmcp.com/mcp
```

### Codex

```bash
codex plugin marketplace add BizaNator/uefn-mcp
codex plugin add uefnmcp@uefn-mcp
```

Start a new Codex session and follow the authentication prompt for UEFNMCP.
In the ChatGPT desktop app, open the Plugins Directory after adding the
marketplace and install **UEFN MCP Hosted** from the UEFN MCP source.
If your Codex version lacks the plugin commands, use the direct connection:

```bash
codex mcp add uefnmcp --url https://uefnmcp.com/mcp
codex mcp login uefnmcp
```

### Google Antigravity and Gemini CLI

Google moved consumer Gemini CLI users to Antigravity. With the
[Antigravity CLI](https://antigravity.google/docs/cli/gcli-migration/) installed,
clone the public repo and run this from your shell:

```bash
git clone https://github.com/BizaNator/uefn-mcp.git
cd uefn-mcp
agy plugin install ./plugins/uefnmcp-google
```

In Antigravity, run `/mcp`, select `uefnmcp_hosted`, and choose **Authenticate**.
As a direct connection, run `agy mcp add --type http uefnmcp https://uefnmcp.com/mcp`
and authenticate `uefnmcp`.

If your studio still uses [Gemini CLI](https://geminicli.com/docs/extensions/reference/),
run `gemini extensions install ./plugins/uefnmcp-google` from the same checkout.
Start Gemini CLI and run `/mcp auth uefnmcp`. The direct connection is
`gemini mcp add --scope user --transport http uefnmcp https://uefnmcp.com/mcp`.

After signing in, ask your assistant to call `list_skills` on UEFNMCP. Use one
hosted connection per client.

### Opt into a Studio unread hint from the installed client

Pass one explicit Studio `org_id` as `studio_unread_org_id` on
`call_hosted_mcp` for that call. For example:

```json
{"tool":"health_check","studio_unread_org_id":"org_aaaaaaaaaaaaaaaa"}
```

Use the ID of a Studio you already selected. If the hosted tool also accepts
`org_id` or `into_org_id`, those arguments must agree with the selection for
the hint to apply. A positive account unread hint appears in the MCP
response's `_meta["com.uefnmcp/studio-unread"]`. Use
`studio_message_inbox` with the same Studio ID to read the messages.

## Windows workstation requirements

- **Node.js** v18 or later (ES modules + top-level `await`)
- **Git for Windows** with access to GitHub. The client source is public.
- **Python 3** (local digest SQLite + compile worker / canary)
- **UEFN** installed and run at least once (log file + digest files)
- For editor automation: the `client/` relay stack — [client/SETUP.md](client/SETUP.md)

---

## Installation

On a **Windows** box with **Node 18+** and UEFN, run:

```powershell
irm https://uefnmcp.com/install.ps1 | iex
```

The installer downloads the latest release from the [public repository](https://github.com/BizaNator/uefn-mcp/releases)
and verifies its ZIP against the release's `SHA256SUMS` before installing.
Use `-UseGit` to clone instead. Git is also the fallback when GitHub reports
that no public release exists. Existing Git checkouts still update with
`git fetch` and a fast-forward-only merge, refusing divergent or dirty
checkouts. `-SkipFetch` uses the files already in the install directory.

That script (this repo's [`install.ps1`](install.ps1), mirrored on the site) will:

1. Fetch or update the checkout at **`%LOCALAPPDATA%\uefn-mcp`**
2. Install Node dependencies with `npm install --no-save --package-lock=true`
3. Write the full paste-to-agent brief to `%LOCALAPPDATA%\uefn-mcp\CONNECT.md` and print **one line** to paste: `Read …\CONNECT.md and configure UEFN-MCP according to those instructions.` (`-VerbosePaste` / `npm run print-mcp-config -- --verbose` dumps the old full brief)
4. With `-ProjectPath`: merge-write `<island>/.mcp.json` and `<island>/.cursor/mcp.json` (`uefn-mcp` stdio + `uefn-epic` HTTP), enable Epic toolsets in the `.uefnproject`, merge-write `EditorPerProjectUserSettings.ini` (`ServerPortNumber` / `ServerUrlPath`) so Editor Preferences MCP matches `uefn-epic`, copy the brief to `<island>\UEFN-MCP-CONNECT.md`, and tell the agent to **verify** those files (do not hand-author JSON from scratch)

To also arm the in-editor relay for a project:

```powershell
iex "& { $(irm https://uefnmcp.com/install.ps1) } -ProjectPath C:\GameDev\UEFN\MyIsland"
```

From an existing checkout: `.\install.ps1` or `install.cmd` (same printer). Project-only arming is still `client\setup.ps1` / `client\install.cmd` — see [client/SETUP.md](client/SETUP.md).

`-Agents` chooses which desktop clients get a config write. The default is `claude` and `cursor`, plus `codex` when `codex` is on PATH. Example: `-Agents claude,cursor,codex`.

### Claude Code on an editor workstation

Open Claude Code in the configured island and approve the project MCP entries
created by `install.ps1 -ProjectPath`. Disable the hosted plugin or direct
hosted entry for that workspace. The local `uefn-mcp` server already
forwards hosted tools.

The [Claude Code local plugin](plugins/uefn-mcp/README.md) can also register the
installed driver. Use a single local registration in the island.

### Codex on an editor workstation

Select `codex` in `install.ps1 -Agents` to register `uefn-mcp`. If
`codex mcp add` is unavailable, the installer merges the server and its
environment into `~/.codex/config.toml`. Use the local `uefn-mcp` entry for
both editor tools and hosted knowledge in that workspace.

### Antigravity or Gemini CLI on an editor workstation

Run the Windows installer with `-ProjectPath` first. From PowerShell, register
the installed entry point with your assistant. Replace the island path with your
project folder. If you used a custom `-InstallDir`, adjust the script path.

```powershell
agy mcp add -e "UEFN_PROJECT_PATH=C:\GameDev\UEFN\MyIsland" uefn-mcp -- node "$env:LOCALAPPDATA\uefn-mcp\index.js"
```

For Gemini CLI, run this from the island:

```powershell
gemini mcp add --scope project -e "UEFN_PROJECT_PATH=C:\GameDev\UEFN\MyIsland" uefn-mcp node "$env:LOCALAPPDATA\uefn-mcp\index.js"
```

Use `client_status` to confirm the local server resolves the intended project.
Disable any hosted plugin or direct hosted entry when using the local server.

### Cursor

With `-ProjectPath`, the installer merge-writes `<island>/.cursor/mcp.json` (same JSON as the project `.mcp.json` Claude Code reads). User-level `~/.cursor/mcp.json` is left untouched. The block below is that stdio server plus Epic's HTTP peer.

### Client updates (VISL-444) — hosted vs client planes

Hosted `uefnmcp.com` workers auto-deploy from VerseIsland `main` (Workers Builds).
The Windows client at `%LOCALAPPDATA%\uefn-mcp` does **not** — it stays on the
release last installed or Git revision last pulled. To update, then reconnect/reload MCP:

```powershell
iex "& { $(irm https://uefnmcp.com/install.ps1) } -UpdateOnly"
```

From the installed directory, you can also run
`powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -UpdateOnly`.
For Git checkouts only, `npm run update` is another option.

Release updates verify the new ZIP before applying it and preserve local
settings, OAuth files, and installed dependencies. The installer runs npm if
the dependency lockfile changes or dependencies are absent. It arms a project
during an update only when you also pass `-ProjectPath`.

If a Git installation created by v1.0.9 refuses to update because npm reordered
`package-lock.json`, the checkout owner can recover it from the installed directory.
First record the revision and hash and save a copy of the edited lockfile outside
the checkout. Use a filename that does not already exist.

```powershell
git rev-parse HEAD
Get-FileHash -LiteralPath .\package-lock.json
Copy-Item -LiteralPath .\package-lock.json -Destination (Join-Path $env:TEMP "uefn-mcp-lock-$([guid]::NewGuid()).json")
git status --porcelain=v1 --untracked-files=no
git --no-pager diff --no-ext-diff -- package-lock.json
```

Proceed only if Git lists exactly one unstaged modification (` M package-lock.json`)
and the diff shows only object key reordering or whitespace. Check the values
under each key, including dependency versions, source URLs, integrity hashes, and
array order. Keep the backup and any genuine edits if the diff is unclear. Once
you have verified the reorder, restore only the working copy of the lockfile,
confirm the tracked status is clear, and use the fresh site installer above.

```powershell
git restore --worktree -- package-lock.json
git status --porcelain=v1 --untracked-files=no
Get-FileHash -LiteralPath .\package-lock.json
```

Do **not** run `gh repo sync .` (invalid destination; needs `owner/repo`) and
do not pass a filesystem path to `gh repo sync`. Prefer the site one-liner.
`client_status` includes an `update` field (`behind` / `stale` /
`howToUpdate.preferred` / `agentAction`). Auto-update is default: stdio boot
ff-pulls when safe (clean `main`, behind, not ahead). After a pull, reconnect
the MCP client so the new code loads. If still stale or the pull was refused,
tell the agent the preferred irm line. Opt out with `UEFN_MCP_AUTO_UPDATE=0`
/ `false` / `off` / `no`.

If local `install.ps1` is corrupt or hard-wrapped (PowerShell 5.1 parse
cascade), do not run that file — the preferred site one-liner is a fresh
download.

Optional daily task (never ONSTART, never default):
`install.ps1 -RegisterDailyUpdate` → `UEFN-MCP-Update`.

Register as **one stdio** server (`uefn-mcp`) plus Epic’s HTTP peer (`uefn-epic`) on the **same machine as UEFN**. Cloud grounding rides on the stdio process — do not add a remote `mcpServers` entry for uefnmcp.com.

**Island convention:** `<island>/.mcp.json` is the Claude Code / shared file. Cursor project MCP is the same JSON at `<island>/.cursor/mcp.json`. `-ProjectPath` writes both (merge, do not wipe unrelated servers). User-level `~/.cursor/mcp.json` is not touched.

**`Content` is the Epic-enforced authored / import root.** `UEFN_PROJECT_PATH` is the folder that contains the `.uefnproject`. Imports belong under `<island>\Content` (`UEFN_CONTENT_ROOT`). Never drop imported assets at the island root — files outside Content can show in the editor but fail validation.

**`Content\Verse` is this product’s Verse-source convention, not an Epic requirement.** `UEFN_PROJECT_ROOT` defaults there because it is safe (under Content). Do not treat Verse as the project root. Do not import assets into `Content\Verse` (props, UMG, uassets belong elsewhere under `Content`). The Python relay already deploys to `Content\Python`.

The installer prints the block with your real path; it looks like this (paths filled in on the box):

```json
{
  "mcpServers": {
    "uefn-mcp": {
      "command": "node",
      "args": ["%LOCALAPPDATA%/uefn-mcp/index.js"],
      "env": {
        "HOSTED_MCP_URL": "https://uefnmcp.com/mcp",
        "UEFN_PROJECT_PATH": "C:/GameDev/UEFN/MyIsland",
        "UEFN_CONTENT_ROOT": "C:/GameDev/UEFN/MyIsland/Content",
        "UEFN_PROJECT_ROOT": "C:/GameDev/UEFN/MyIsland/Content/Verse",
        "UEFN_PROJECT_NAME": "MyIsland",
        "UEFN_DIGEST_DIR": "%LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/MyIsland"
      }
    },
    "uefn-epic": {
      "type": "http",
      "url": "http://127.0.0.1:8010/mcp"
    }
  }
}
```

Setup configures Epic's server to auto-start on `http://127.0.0.1:8010/mcp` (Epic's documented default is `http://127.0.0.1:8000/mcp` — that port is a common squat; the editor log can look healthy while every request 500s). Override with `-EpicMcpUrl` (loopback only). Setup writes `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Config\WindowsEditor\EditorPerProjectUserSettings.ini` (`bAutoStartServer=True`, `ServerPortNumber`, `ServerUrlPath=/mcp`) so **Editor Preferences → Plugins → Model Context Protocol** matches, including Auto Start Server. The guarded `launch_editor` / `relaunch_editor.ps1` path requires these settings to be configured already and does not rewrite them. `-ModelContextProtocolPort` does not override that INI. `call_epic_mcp` reaches that loopback server as part of the authenticated LAN session (no unauthenticated path). Full playbook: `get_skill('epic-valkyrie-mcp')` via `call_hosted_mcp`.

`HOSTED_MCP_URL` defaults to `https://uefnmcp.com/mcp`. **Sign in once** on the first `search_hosted_kb` / `call_hosted_mcp` — the system browser opens for Discord/OpenAuth. Loopback redirect is `http://127.0.0.1:<ephemeral-port>/callback`. Optional: set `HOSTED_MCP_KEY` (`uefn_sk_*`) as a CI/override instead of OAuth. Do not paste a key for normal setup.

```bash
claude mcp add uefn-mcp -- node "%LOCALAPPDATA%/uefn-mcp/index.js"
```

---

## Local digest search (VISL-277)

Built on first use from the live install — **never packed** (a packed DB reintroduces 41.20-vs-41.30 staleness).

| Digest | Clock | Path |
|--------|--------|------|
| `Fortnite.digest.verse` `Verse.digest.verse` `UnrealEngine.digest.verse` | UEFN update (cold) | Prefer `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\VerseProject\<P>\Digests\BuiltIn\<Name>\<Name>.digest.verse`. Legacy `<P>\<Name>\<Name>.digest.verse` is a fallback (can lag a release). |
| `Assets.digest.verse` | asset import / Scene Graph (hot, **per project**) | `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\VerseProject\<P>\<P>-Assets\Assets.digest.verse` |

`reindex_digests` (and a successful `compile_project` / `watch_build`) rebuild SQLite via content_hash — no-op when the live files did not change. Read tools also lazy-index on hash drift. A Verse-only compile does **not** rewrite `Assets.digest.verse`; `assets.unchanged` after compile is expected.

**Never** read `<P>-Published-Assets` (permanent 316-byte blank). Hash-settle (blake2b, two samples) before parsing — Assets is written in-place.

Read-only SQL against the same DB: MCP `query_digest_sql`, or
`python client/local_digest_db.py sql "SELECT …"`. There is **no** local
embedding / vector index on this SQLite — semantic search is hosted
(`search_hosted_kb`). See [skills/uefn-digest-search](skills/uefn-digest-search/SKILL.md).

Canon in every response: *the digest says what EXISTS; the compiler says how to SPELL it.* A miss is not proof of absence.

Env: `UEFN_DIGEST_DIR`, `UEFN_VERSE_PROJECT_DIR`, `UEFN_PROJECT_NAME`, `UEFN_DIGEST_DB`, `UEFN_DIGEST_PYTHON`.

---

## Smoke Test

```bash
npm test                    # syntax + real tool registration + optional pings
npm run test:unit           # digest / hosted-client / worker / screenshot tests
npm run smoke:offline       # syntax + tool registration only
```

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `UEFN_LOG_DIR` | `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\Logs` | UEFN editor log directory |
| `FORTNITE_LOG_DIR` | `%LOCALAPPDATA%\FortniteGame\Saved\Logs` | Fortnite client log directory |
| `UEFN_PROJECT_ROOT` | `<island>/Content/Verse` | This product’s Verse-source convention (not an Epic-required layout). Do not treat as the island or dump assets here. |
| `UEFN_PROJECT_PATH` | | Island folder that contains the `.uefnproject` |
| `UEFN_CONTENT_ROOT` | `<island>/Content` | Epic-enforced authored / import root — never the island root |
| `UEFN_PROJECT_NAME` | | Assets digest project key (island folder basename) |
| `UEFN_EPIC_TEAM` / `UEFN_EPIC_TEAM_NAME` | read from the editor log (`in team [...]`) | UEFN team sent with the project identity, for example for a Perforce crew whose seats each own a copy. The team is a group inside your own Studio: new projects of the team file into the Studio you own or edit that groups it, else the team is added to your default (or only) Studio, else a Studio is made for you. Agents in isolated mode (each its own Epic user with no Fortnite team) set one shared name on every seat so their projects land together. Playbook: `get_skill('uefn-shared-project-no-team')`. A team name never adds you to anyone's Studio. Agents authenticate with the account's OAuth or API key; Studio invites are for people. |
| `VERSE_WORKFLOW_HOST` / `PORT` | `127.0.0.1` / `1962` | Verse Workflow Server |
| `UEFN_RELAY_HOST` / `PORT` | `127.0.0.1` / `8765` | In-editor Python relay |
| `CU_BRIDGE_HOST` / `PORT` | `127.0.0.1` / `8766` | Computer-Use bridge |
| `UEFN_LAN` | `1` | LAN mode. `0` binds the HTTP MCP endpoint to `127.0.0.1` only. |
| `UEFN_LAN_PORT` | `8767` | HTTP MCP endpoint port (`/mcp`, bearer = uefnmcp key/token). |
| `UEFN_MCP_HTTP` | `1` | `0` disables the HTTP MCP endpoint entirely (stdio only). |
| `UEFN_SHOTS_DIR` | `%LOCALAPPDATA%/uefn-mcp` related | Screenshot output |
| `HOSTED_MCP_URL` | `https://uefnmcp.com/mcp` | Hosted knowledge `/mcp`. Empty disables. Override only for a custom endpoint. |
| `HOSTED_MCP_KEY` | | Optional CI/override Bearer (`uefn_sk_*`). Default is first-run OAuth sign-in. |
| `HOSTED_MCP_OAUTH_STORE` | user profile (`%LOCALAPPDATA%/uefn-mcp/hosted-mcp-oauth.json` on Windows) | Where refresh + access tokens are stored. Not the git repo. |
| `BROKER_URL` / `BROKER_SECRET` | | Client compile worker outbound poll |
| `DIGEST_DIR_WIN` | | Worker digest upload root |
| `UEFN_DIGEST_DIR` | | Local digest discovery root (`%LOCALAPPDATA%\\UnrealEditorFortnite\\Saved\\VerseProject\\<name>` when the island is known). Override if the editor uses a custom LocalAppData. |
| `UEFN_MCP_AUTO_UPDATE` | unset (default ON) | Stdio boot ff-pulls a clean `main` checkout when behind `origin/main`. Opt out: `0` / `false` / `off` / `no`. Restart the MCP client after a pull. |
| `UEFN_FAB_ZIP_HARD_GATE` | unset (default ON) | Hosted `verify_verse_calls` zip hard-gate. Opt out: `0` / `false` / `off` / `no`. When on (default), `UEFN_VERSION` (or `uefnVersion`) is required. |
| `UEFN_VERSION` | | Digest snapshot stamp for `verify_verse_calls` when the Fab zip hard-gate is enabled. Unknown versions fail-close the zip. |
| `UEFN_MCP_UPDATE_CHECK_MS` | `21600000` (6h) | Debounce for the boot behind-check / fetch. |
| `UEFN_MCP_UPDATE_STATE` | `%LOCALAPPDATA%/uefn-mcp-state/update-check.json` | Debounce cache. Must stay **outside** the git work tree. |

Remote agents on the LAN: see **LAN mode** above. Over the internet or without LAN mode: **`docs/REMOTE-EDITOR-OVER-SSH.md`**.

---

## Build-Fix-Rebuild Workflow

1. **Exact API check (offline)** — `get_symbol` / `search_digest` against this install.
2. **Semantic help** — `search_hosted_kb` (included; sign in once, or set `HOSTED_MCP_KEY` for CI).
3. **Write** Verse.
4. **`compile_project`** (or `Ctrl+Shift+B`).
5. **`watch_build` / `get_verse_errors` / `get_build_status`**.
6. Repeat until `"status": "success"`. Playtest: `get_log_tail` (raw editor/client/server) then `get_runtime_errors` / `get_session_diagnostics`.

---

## Troubleshooting

**If `compile_project` works but `run_editor_python` gives ECONNREFUSED**, the editor is
alive and the relay simply never armed — those are two different channels (Verse Workflow
Server `:1962` vs relay `:8765`). That split is the fastest triage signal there is.

Python can be disabled initially and enabled later in the same editor session. The log
can show this sequence without a second launch:

```
LogPython: Python disabled via CVar 'Engine.Python.IsEnabledByDefault'
LogPython: Warning: Python enabled via IPythonScriptPlugin::ForceEnablePythonAtRuntime
```

This sequence does not establish a missing launch argument or identify the activation
caller. Where Epic exposes `ValkyrieToolset.ValkyriePythonToolset.EnablePythonInUEFN`,
the [guarded lifecycle](docs/EDITOR-LIFECYCLE-SAFETY.md) discovers its actual schema and
makes at most one approved in-session enable call. Project `Content/Python/init_unreal.py`
may then run; verify it rather than assuming it ran or was skipped. The relay's `ARMED`
line is emitted after starting its server thread, before socket binding is confirmed.
Readiness requires the exact editor's listening `:8765` and a functional nonce/PID/project
relay response; the log line or enable response alone is insufficient. Unknown outcomes
retain the editor and intent, with no automatic retry or second relaunch.

If project initialization is confirmed missing after Python is enabled, the existing
manual recovery remains a separate owner-approved action, once in the editor's Output Log
with the `Cmd:` dropdown switched to **Python** (arms relay `:8765` and CU bridge `:8766`):

```python
import runpy; runpy.run_path(r'<Project>\Content\Python\init_unreal.py')
```

Relay only: `runpy.run_path(r'<Project>\Content\Python\uefn_pyrelay.py')`. If you do not
need Epic's MCP, turning **UEFN MCP Toolsets** off restores the normal start-up order.

### A push "succeeded" but nothing changed in game
Two causes, both silent:

1. **Unsaved packages.** A shallow save can miss dirty packages, and Push Changes then cooks
   and reports success while uploading nothing new. `compile_project` / `push_verse_changes`
   force-save via `save_packages(..., only_dirty=False)` and abort if
   `get_dirty_content_packages()` / `get_dirty_map_packages()` are still non-empty. Do not
   compile past a failed `preSave`.
2. **A server-side COOK FAILURE.** A green Verse compile and green actor validation do NOT
   mean pushable — Epic cooks the module afterwards, and a failure there blocks EVERY
   subsequent push until the offending asset or code is removed. Check the editor log:

```
grep -a -E "cook_failure|PlatformCook: Error|Uninitialized property" <editor log>
```

### Bulk mesh/asset operations look unsaved afterwards
Operations like `set_lods` start an **async build**. Saving inside the loop is not enough:
the builds finish AFTER those saves and re-dirty the packages, so an immediate dirty check is
a false all-clear and the editor prompts to save everything on exit. Verify by `.uasset`
mtimes on disk rather than by the dirty flag.

---

## Project Structure

```
uefn-mcp/
  AGENTS.md / CLAUDE.md       # Agent onboard (client vs VerseIsland)
  install.ps1                 # Workstation bootstrap (site one-liner: irm …/install.ps1 | iex)
  install.cmd                 # Thin wrapper for install.ps1
  index.js                    # stdio entry — createUeFnMcpServer()
  src/server.js               # All MCP tool registration
  src/toolsets.js             # VISL-450 named groups + always-on core
  src/digest-db.js            # Node wrapper → client/local_digest_db.py
  src/audio-convert.js        # Node wrapper → client/audio_convert.py
  src/epic-update-state.js    # epic_update_state → Get-EpicUpdateState.ps1 (read-only)
  src/editor-settings/        # editor_settings_* registry, byte-preserving INI patcher, live relay snippets
  src/hosted-mcp-client.js    # Thin Streamable HTTP *client* to hosted /mcp
  src/hosted-mcp-oauth.js     # VISL-432 first-run OAuth 2.1 + PKCE + token store
  src/client-status.js         # Setup verification tool (includes update/stale)
  src/client-update.js         # VISL-444 behind-detect + ff-only update
  src/get-selected-actors.js   # One file per editor/library tool (plus siblings)
  client/
    local_digest_db.py        # VISL-277 SQLite index (client canonical)
    audio_convert.py          # stereo/rate/bit-depth + audio to MIDI
    requirements-audio.txt    # soundfile, soxr, mido, numpy
    compile_worker.py         # VISL-85 outbound compile farm
    provision_worker.cmd      # VISL-23 worker-only provision (ONSTART opt-in)
    remove_scheduled_tasks.cmd
    SETUP.md
  scripts/
    print-mcp-config.mjs      # write CONNECT.md + merge-write island .mcp.json + one-line paste-to-agent
    update-client.mjs         # npm run update (git fetch + ff-only)
  skills/
    uefn-mcp-setup/           # local — install / Connect / doctor
    uefn-digest-search/       # local — SQL; hosted vector
    uefn-extend-tools/        # local — add a CLIENT tool
    scene-graph-author/       # local — author_scene_graph_entities spec / message limit / material override gap
    uefn-editor-settings/     # local — editor_settings_* (registry, preview/apply/restore, INI patch rules)
    epic-valkyrie-mcp/        # hosted stub — get_skill('epic-valkyrie-mcp'); 42.30 Verse event fields to UMG
    uefn-verse-pitfalls/      # hosted stub — 42.30 ability compile breaks; FORT-1204794 array literal inference (no local scan)
    uefn-level-scripting/     # hosted stub — 43.10 Day Sequence child uefn-day-sequence (alias day-sequence)
    uefn-day-sequence/        # hosted stub — get_skill('uefn-day-sequence'); alias day-sequence; child of uefn-level-scripting
    uefn-scene-building/      # hosted stub — get_skill('uefn-scene-building'); children uefn-building, uefn-scene-graph-kits, uefn-scene-graph-perception; 42.30 client OnReceive ignored and logged
    uefn-scene-graph-perception/ # hosted stub — get_skill('uefn-scene-graph-perception'); child of uefn-scene-building
    UI/                       # hosted stub — get_skill('UI'); 42.30 Marketplace path move; children uefn-in-island-transactions, uefn-ui-artist
    uefn-ui-artist/           # hosted stub — get_skill('uefn-ui-artist'); alias ui-artist; child of UI
    uefn-characters/          # hosted stub — get_skill('uefn-characters'); aliases characters, uefn-character-artist, character-artist, custom-characters
    uefn-character-import/    # hosted stub — get_skill('uefn-character-import'); child of uefn-characters
    blender-to-uefn/          # hosted stub — get_skill('blender-to-uefn'); child of uefn-characters; local scripts/, data/, examples/
    blender-character-interchange/ # hosted stub — get_skill('blender-character-interchange'); child of blender-to-uefn
    uefn-canvas/             # hosted stub — get_skill('uefn-canvas')
    uefn-character-animation/ # hosted stub — get_skill('uefn-character-animation'); child of uefn-characters
    uefn-stylized-characters/ # hosted stub — get_skill('uefn-stylized-characters'); child of uefn-characters
    uefn-modular-characters/  # hosted stub — get_skill('uefn-modular-characters'); child of uefn-characters; MutableLabTools is stock Unreal Editor only
    uefn-npc-personas/        # hosted stub — get_skill('uefn-npc-personas'); child of uefn-characters
    uefn-scene-graph-vehicles/ # hosted stub — get_skill('uefn-scene-graph-vehicles'); aliases scene-graph-vehicles, sg-vehicles, ai-traffic
    uefn-geometry-bake-and-prune/ # hosted stub — get_skill('uefn-geometry-bake-and-prune'); no CLIENT bake or delete tool
    uefn-ai-crew-production/  # hosted stub — get_skill('uefn-ai-crew-production'); submit stays human-gated
    uefn-tag-driven-gameplay/ # hosted stub — get_skill('uefn-tag-driven-gameplay'); aliases tag-driven, gameplay-tags
    uefn-scene-graph-props/   # hosted stub — get_skill('uefn-scene-graph-props'); aliases scene-graph-props, sg-props
    uefn-editor-production-pitfalls/ # hosted stub — get_skill('uefn-editor-production-pitfalls'); modals stay get_editor_dialogs
    uefn-ai-generated-heads/  # hosted stub — get_skill('uefn-ai-generated-heads'); aliases ai-heads, generated-heads
    unreal-uefn-migration/  # hosted stub — get_skill('unreal-uefn-migration'); aliases unreal-to-uefn, uefn-migration
    uefn-in-island-transactions/  # hosted stub — get_skill('uefn-in-island-transactions'); child of UI
    uefn-creator-publishing/  # hosted stub — get_skill('uefn-creator-publishing'); child of uefn-production-workflow; child skill uefn-upload-moderation-gate; 43.11 Experimental editor setting(s) false positive
    uefn-island-metrics/     # hosted stub — get_skill('uefn-island-metrics')
    uefn-upload-moderation-gate/ # hosted stub — get_skill('uefn-upload-moderation-gate'); standalone; child of uefn-creator-publishing; aliases moderation-gate, moderation_gate, moderation-gate-log-scan
    uefn-asset-org/           # hosted stub — get_skill('uefn-asset-org')
    uefn-materials/           # hosted stub — get_skill('uefn-materials')
    uefn-vcol-items/          # hosted stub — get_skill('uefn-vcol-items'); CLIENT convert_mesh_to_vcol (optional windOnLeaves)
    uefn-itemization/         # hosted stub — get_skill('uefn-itemization'); playbook only
    uefn-inventory/           # hosted stub — get_skill('uefn-inventory'); 42.30 client OnReceive; playbook only
    uefn-loot-pools/          # hosted stub — get_skill('uefn-loot-pools'); alias loot-pool; child of uefn-inventory
    uefn-custom-weapons/      # hosted stub — get_skill('uefn-custom-weapons'); held_item_template; playbook only
    uefn-verse-naming/        # hosted stub — get_skill('uefn-verse-naming')
    uefn-p4/                  # hosted stub — get_skill('uefn-p4')
    uefn-shared-project-no-team/ # hosted stub — get_skill('uefn-shared-project-no-team')
    uefn-lore/                # hosted stub — get_skill('uefn-lore')
    uefn-concept-mode/        # hosted stub — get_skill('uefn-concept-mode')
    uefn-multiplayer-state/   # hosted stub — get_skill('uefn-multiplayer-state')
    uefn-welcome/             # hosted stub — get_skill('uefn-welcome')
    uefn-epic-update-troubleshooting/  # hosted stub — get_skill('uefn-epic-update-troubleshooting'); CLIENT epic_update_state
    uefn-editor-dialogs/      # hosted stub — get_skill('uefn-editor-dialogs'); CLIENT get_editor_dialogs / dismiss_editor_dialog
    uefn-performance-audit/   # hosted stub — get_skill('uefn-performance-audit'); local evidence scripts + build_performance_history.py; CLIENT build_performance_audit
    uefn-mcp-connectivity/    # hosted stub — get_skill('uefn-mcp-connectivity'); connectivity + troubleshooting tree
```

---

## License

Internal tool — not published.

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 Biloxi Studios Inc. The license covers this client code only. The hosted service at uefnmcp.com is covered by its own [terms](https://uefnmcp.com/terms).

## Releases

Pushing a `v*` tag runs `.github/workflows/release.yml`, which attaches `uefn-mcp-client-<tag>.zip` and `SHA256SUMS` to a GitHub Release. The uefnmcp.com installer downloads the latest release and checks its SHA256.

On startup a signed-in client with a configured project checks its pinned
Studio brief in the background. Set `UEFN_HOSTED_ORG_ID` when the project
belongs to a shared Studio. The latest digest is cached privately at
`<island>/.uefn-mcp/brief.json`. Keep this file out of source control if the
brief contains internal project details.

For StudioBrain Markdown exchange, use
`node scripts/studiobrain-brief.mjs export <studio> <project> <content-dir>`
or `node scripts/studiobrain-brief.mjs import <studio> <project> <file.md> [...]`.
Use `-` for the Studio house brief. The export keeps the StudioBrain folder
and file names and reports conflicts with locally edited files. Include WebP
files to import pictures into slots named after their filenames.

### Private search for project Verse

When the machine presence runner is signed in and connected to a verified UEFN
project, a compatible hosted service can index authored Verse from the island's
Content and plugin Content folders. The runner sends changed source and
digest-matched removals to that Studio project. It sends no absolute file
paths, follows no symlinks, and skips generated digests and unsupported files.
On hosts that advertise the current limit, files up to 64 KiB are eligible.
The editor relay status reports eligible and oversized file counts. A scan
with an oversized file defers removals and preserves previously synced versions.
The Studio accepts up to 8 MiB of authored Verse per project. A project over
that limit keeps its previously synced state and reports the quota block in
editor relay status. The local sync cache
keeps relative paths and hashes for retry and deletion tracking.

Once the local sources match the hosted project manifest, the runner also
publishes the redacted dependency graph for that source revision. The graph
is built from the same file bytes and shares symbols and edges without source
snippets or local paths. Incomplete scans leave the last published graph in
place.

Machine presence and the editor relay control this background sync. Setting
`UEFN_MACHINE_PRESENCE=0` or `UEFN_HOSTED_EDITOR_RELAY=0` stops it.

### Reported apps on Machines

Signed Windows presence can report a short list of detected apps and tools on
the Machines page. Other Studio members see that report only while the PC is
shared. The PC owner can choose **Keep to my account** under the PC’s settings.
The inventory is based on local file evidence. It carries no paths, app versions,
usernames, sign-in state, or proof that an app is ready to use. The detector
runs at most once an hour and never starts an app. To stop reporting and clear
the previous list, set `UEFN_MACHINE_CAPABILITIES=0` in the environment of the
presence runner and restart that runner when it is idle.
