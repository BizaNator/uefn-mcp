#!/usr/bin/env node
// scripts/smoke.js — uefn-mcp offline smoke test
//
// Verifies:
//  1. Syntax of all JS source files (node --check).
//  2. All expected tools are registered (in-process via InMemoryTransport).
//  3. Optionally pings the relay (:8765), CU bridge (:8766), and Verse Workflow
//     Server (:1962) — skipped gracefully when the editor is offline.
//
// Usage:
//   node scripts/smoke.js           # full check (pings skip if the editor is offline)
//   node scripts/smoke.js --no-ping # syntax + tool registration only
//   npm test                        # same as `node scripts/smoke.js`
//
// Exit code 0 = all mandatory checks passed (offline pings count as skip, not fail).
// Exit code 1 = a mandatory check failed.

import { spawnSync } from 'child_process';
import { createConnection } from 'net';
import { readFileSync, readdirSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join } from 'path';

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dir, '..');

const noPing = process.argv.includes('--no-ping');
let passed = 0;
let failed = 0;
let skipped = 0;

function ok(label) {
  console.log(`  [PASS] ${label}`);
  passed++;
}
function fail(label, detail = '') {
  console.error(`  [FAIL] ${label}${detail ? ': ' + detail : ''}`);
  failed++;
}
function skip(label, reason) {
  console.log(`  [SKIP] ${label} — ${reason}`);
  skipped++;
}

// ── 1. Syntax check ──────────────────────────────────────────────────────────
console.log('\n[1/3] Syntax check (node --check)');
const srcFiles = readdirSync(join(ROOT, 'src'))
  .filter((f) => f.endsWith('.js'))
  .sort()
  .map((f) => `src/${f}`);
const filesToCheck = [
  'index.js',
  ...srcFiles,
  'scripts/smoke.js',
  'scripts/compile-once.mjs',
  'scripts/update-client.mjs',
  'client/extract_assets.mjs',
];
for (const rel of filesToCheck) {
  const abs = join(ROOT, rel);
  const r = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' });
  if (r.status === 0) {
    ok(rel);
  } else {
    fail(rel, r.stderr.trim());
  }
}

// ── 2. Tool registration (in-process via InMemoryTransport) ─────────────────
console.log('\n[2/3] Tool registration (InMemoryTransport)');

const EXPECTED_TOOLS = [
  'get_verse_errors',
  'get_build_status',
  'parse_editor_crash',
  'watch_build',
  'get_runtime_errors',
  'get_session_diagnostics',
  'check_verse_file_budget',
  'moderation_gate',
  'get_log_tail',
  'compile_project',
  'compile_check',
  'push_verse_changes',
  'run_editor_python',
  'route_python_script',
  'read_epic_skill',
  'call_epic_mcp',
  'get_epic_tool_catalog',
  'get_pending_retries',
  'list_level_actors',
  'get_actor_details',
  'list_device_classes',
  'place_device',
  'list_verse_devices',
  'place_verse_device',
  'set_actor_transform',
  'get_scene_graph',
  'author_scene_graph_entities',
  'delete_actor',
  'delete_actors',
  'get_selected_actors',
  'select_actors',
  'focus_selected',
  'look_at',
  'spawn_actor_class',
  'get_viewport_camera',
  'set_viewport_camera',
  'get_project_info',
  'get_level_info',
  'ping_editor',
  'check_validation',
  'audit_textures',
  'list_assets',
  'search_assets',
  'scan_duplicate_folder_names',
  'scan_material_function_instances',
  'place_prop',
  'get_actor_properties',
  'set_actor_property',
  'set_actor_properties',
  'duplicate_actor',
  'set_actor_folder',
  'snapshot_outliner_folders',
  'restore_outliner_folders',
  'inspect_verse_editable_reference',
  'bind_verse_editable_reference',
  'bind_verse_editable_reference_array',
  'save_editor',
  'get_asset_info',
  'get_selected_assets',
  'does_asset_exist',
  'rename_asset',
  'duplicate_asset',
  'delete_asset',
  'save_asset',
  'take_screenshot',
  'share_screenshot',
  'delete_shared_screenshot',
  'extract_pak_icons',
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
  'session_control',
  'teleport_player_to_viewport',
  'ensure_editor_keybinds',
  'render_device_thumbnail',
  'capture_device_details_panel',
  'reindex_digests',
  'search_digest',
  'get_symbol',
  'list_members',
  'list_modules',
  'validate_symbol',
  'list_devices',
  'query_digest_sql',
  'search_hosted_kb',
  'call_hosted_mcp',
  'launch_editor',
  'epic_update_state',
  'recover_epic_update',
  'editor_settings_list',
  'editor_settings_get',
  'editor_settings_preview',
  'editor_settings_apply',
  'editor_settings_restore',
  'write_project_doc',
  'prepare_fab_source',
  'build_performance_audit',
  'convert_mesh_to_vcol',
  'optimize_audio',
  'analyze_audio',
  'measure_audio_loudness',
  'audio_to_midi',
  'p4',
  'client_status',
  'discover_editor_capabilities', 'refresh_editor_tools', 'project_preflight', 'triage_project',
  'author_verse', 'build_scene_graph', 'start_editor_relay', 'editor_relay_status', 'stop_editor_relay',
  'start_blender_relay', 'blender_relay_status', 'stop_blender_relay',
  'start_unreal_headless_relay', 'unreal_headless_relay_status', 'stop_unreal_headless_relay', 'check_package_headers',
  'placement_probe', 'review_placement',
  'playtest', 'review_scene', 'run_playtest', 'playtest_status', 'stop_playtest',
  'list_playtest_sources', 'capture_playtest_frame', 'list_playtest_scenarios', 'upload_playtest_evidence',
  'check_clip',
  'list_audio_devices',
  'play_clip_to_virtual_mic',
  'check_virtual_mic_loopback',
  'complete_onboarding',
  'list_toolsets',
  'get_toolset',
  'enable_toolset',
];

try {
  const { createUeFnMcpServer } = await import(pathToFileURL(join(ROOT, 'src/server.js')).href);
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  // Full stdio surface: VISL-450 default is a small core + named toolsets.
  // Smoke still proves every tool registers when the dump is restored.
  // localClipInspection matches index.js so the stdio-only check_clip registers.
  const server = createUeFnMcpServer({ toolsets: 'all', localClipInspection: true });

  // Connect via InMemoryTransport and list tools
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'smoke', version: '0' }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  if (client.getServerVersion()?.version === version) ok('installed MCP version matches package.json');
  else fail('installed MCP version', 'reported version does not match package.json');
  const { tools } = await client.listTools();
  const registered = new Set(tools.map((t) => t.name));

  for (const name of EXPECTED_TOOLS) {
    if (registered.has(name)) ok(name);
    else fail(name, 'not in tools list');
  }
  for (const name of registered) {
    if (!EXPECTED_TOOLS.includes(name)) {
      console.log(`  [INFO] extra tool: ${name}`);
    }
  }
  await client.close();
} catch (err) {
  fail('tool registration setup', err.message);
}

// ── 3. Connectivity pings (non-fatal when the editor is offline) ──────────────────
console.log('\n[3/3] Connectivity pings');

if (noPing) {
  skip('relay      (UEFN_RELAY_HOST:UEFN_RELAY_PORT)', '--no-ping');
  skip('cu-bridge  (CU_BRIDGE_HOST:CU_BRIDGE_PORT)', '--no-ping');
  skip('verse-wf   (VERSE_WORKFLOW_HOST:VERSE_WORKFLOW_PORT)', '--no-ping');
} else {
  const ping = (host, port) => new Promise((res) => {
    const sock = createConnection(port, host);
    const timer = setTimeout(() => { sock.destroy(); res('timeout'); }, 2000);
    sock.on('connect', () => { clearTimeout(timer); sock.destroy(); res('open'); });
    sock.on('error', (e) => { clearTimeout(timer); res(e.code || 'error'); });
  });

  const relayHost = process.env.UEFN_RELAY_HOST || '127.0.0.1';
  const relayPort = Number(process.env.UEFN_RELAY_PORT) || 8765;
  const cuHost = process.env.CU_BRIDGE_HOST || '127.0.0.1';
  const cuPort = Number(process.env.CU_BRIDGE_PORT) || 8766;
  const vwHost = process.env.VERSE_WORKFLOW_HOST || '127.0.0.1';
  const vwPort = Number(process.env.VERSE_WORKFLOW_PORT) || 1962;

  for (const [label, host, port] of [
    [`relay     ${relayHost}:${relayPort}`, relayHost, relayPort],
    [`cu-bridge ${cuHost}:${cuPort}`, cuHost, cuPort],
    [`verse-wf  ${vwHost}:${vwPort}`, vwHost, vwPort],
  ]) {
    const result = await ping(host, port);
    if (result === 'open') {
      ok(`${label} — reachable`);
    } else {
      skip(label, `${result} (editor offline — expected in CI/dev)`);
    }
  }
}

// ── Summary ──────────────────────────────────────────────────────────────────
console.log(`\n──────────────────────────────────────`);
console.log(`  Passed:  ${passed}`);
console.log(`  Skipped: ${skipped}`);
console.log(`  Failed:  ${failed}`);
console.log(`──────────────────────────────────────`);
process.exit(failed > 0 ? 1 : 0);
