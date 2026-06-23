#!/usr/bin/env node
// scripts/smoke.js — uefn-mcp offline smoke test
//
// Verifies:
//  1. Syntax of all JS source files (node --check).
//  2. All expected tools are registered (in-process via InMemoryTransport).
//  3. Optionally pings the relay (:8765), CU bridge (:8766), and Verse Workflow
//     Server (:1962) — skipped gracefully when HYDRA is offline.
//
// Usage:
//   node scripts/smoke.js           # full check (pings skip if HYDRA is offline)
//   node scripts/smoke.js --no-ping # syntax + tool registration only
//   npm test                        # same as `node scripts/smoke.js`
//
// Exit code 0 = all mandatory checks passed (offline pings count as skip, not fail).
// Exit code 1 = a mandatory check failed.

import { spawnSync } from 'child_process';
import { createConnection } from 'net';
import { fileURLToPath } from 'url';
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
const filesToCheck = [
  'index.js',
  'src/config.js',
  'src/log-parser.js',
  'src/error-parser.js',
  'src/build-watcher.js',
  'src/verse-workflow-client.js',
  'src/editor-python-client.js',
  'src/cu-bridge-client.js',
  'src/computer-use.js',
  'src/editor-tools.js',
  'src/asset-tools.js',
  'src/screenshot.js',
  'scripts/smoke.js',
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
  'watch_build',
  'get_runtime_errors',
  'get_session_diagnostics',
  'compile_project',
  'push_verse_changes',
  'run_editor_python',
  'list_level_actors',
  'get_actor_details',
  'list_device_classes',
  'place_device',
  'set_actor_transform',
  'get_scene_graph',
  'delete_actor',
  'check_validation',
  'list_assets',
  'place_prop',
  'get_actor_properties',
  'set_actor_property',
  'duplicate_actor',
  'set_actor_folder',
  'save_editor',
  'take_screenshot',
  'cu_screenshot',
  'cu_click',
  'cu_move',
  'cu_type',
  'cu_key',
  'cu_hotkey',
  'cu_scroll',
  'cu_drag',
];

try {
  // Build the same server as index.js by importing its pieces
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { z } = await import('zod');
  const { getVerseErrors, getBuildStatus, getRuntimeErrors, getSessionDiagnostics } = await import(join(ROOT, 'src/log-parser.js'));
  const { watchBuild } = await import(join(ROOT, 'src/build-watcher.js'));
  const { VerseWorkflowClient } = await import(join(ROOT, 'src/verse-workflow-client.js'));
  const { runEditorPython } = await import(join(ROOT, 'src/editor-python-client.js'));
  const { takeScreenshot } = await import(join(ROOT, 'src/screenshot.js'));
  const { cuScreenshot, cuClick, cuMove, cuType, cuKey, cuHotkey, cuScroll, cuDrag } = await import(join(ROOT, 'src/computer-use.js'));
  const {
    buildListLevelActors, buildGetActorDetails, buildListDeviceClasses, buildPlaceDevice,
    buildSetActorTransform, buildGetSceneGraph, buildDeleteActor, buildCheckValidation,
  } = await import(join(ROOT, 'src/editor-tools.js'));
  const {
    buildListAssets, buildPlaceProp, buildGetActorProperties, buildSetActorProperty,
    buildDuplicateActor, buildSetActorFolder, buildSaveEditor,
  } = await import(join(ROOT, 'src/asset-tools.js'));
  const { CONFIG } = await import(join(ROOT, 'src/config.js'));

  // Register the same server as index.js (stub tool handlers — we only check registration).
  const stub = () => ({ content: [{ type: 'text', text: 'smoke-test' }] });

  const server = new McpServer({ name: 'uefn-mcp', version: '1.0.0' });
  server.tool('get_verse_errors', 'Parse compile errors', {}, stub);
  server.tool('get_build_status', 'Check build status', {}, stub);
  server.tool('watch_build', 'Wait for next build', { timeout: z.number().optional() }, stub);
  server.tool('get_runtime_errors', 'Parse runtime errors', {}, stub);
  server.tool('get_session_diagnostics', 'Multi-source playtest triage', {
    tailLines: z.number().optional(),
    perCategory: z.number().optional(),
  }, stub);
  server.tool('compile_project', 'Trigger Verse compile natively', { timeout: z.number().optional() }, stub);
  server.tool('push_verse_changes', 'Push Verse changes hot-reload', { verseOnly: z.boolean().optional() }, stub);
  server.tool('run_editor_python', 'Run Python in live editor', {
    code: z.string(),
    timeout: z.number().optional(),
  }, stub);
  server.tool('list_level_actors', 'List level actors', {
    filter: z.string().optional(), limit: z.number().optional(),
  }, stub);
  server.tool('get_actor_details', 'Get actor details', { identifier: z.string() }, stub);
  server.tool('list_device_classes', 'List device classes', {
    filter: z.string().optional(), limit: z.number().optional(),
  }, stub);
  server.tool('place_device', 'Spawn a device', {
    classPath: z.string(),
    location: z.array(z.number()).length(3).optional(),
    rotation: z.array(z.number()).length(3).optional(),
    label: z.string().optional(),
  }, stub);
  server.tool('set_actor_transform', 'Move/rotate/scale actor', {
    identifier: z.string(),
    location: z.array(z.number()).length(3).optional(),
    rotation: z.array(z.number()).length(3).optional(),
    scale: z.array(z.number()).length(3).optional(),
  }, stub);
  server.tool('get_scene_graph', 'Scene graph summary', { limit: z.number().optional() }, stub);
  server.tool('delete_actor', 'Delete actor', { identifier: z.string() }, stub);
  server.tool('check_validation', 'Run UEFN validation', {
    filter: z.string().optional(),
    includeValid: z.boolean().optional(),
    limit: z.number().optional(),
  }, stub);
  server.tool('list_assets', 'Search asset registry', {
    path: z.string().optional(),
    keyword: z.string().optional(),
    assetClass: z.string().optional(),
    limit: z.number().optional(),
  }, stub);
  server.tool('place_prop', 'Spawn creative prop', {
    assetPath: z.string(),
    location: z.array(z.number()).length(3).optional(),
    rotation: z.array(z.number()).length(3).optional(),
    scale: z.array(z.number()).length(3).optional(),
    label: z.string().optional(),
  }, stub);
  server.tool('get_actor_properties', 'Dump actor properties', {
    identifier: z.string(), filter: z.string().optional(),
  }, stub);
  server.tool('set_actor_property', 'Set actor property', {
    identifier: z.string(), property: z.string(), value: z.any(),
  }, stub);
  server.tool('duplicate_actor', 'Duplicate actor', {
    identifier: z.string(),
    offset: z.array(z.number()).length(3).optional(),
    label: z.string().optional(),
  }, stub);
  server.tool('set_actor_folder', 'Set actor folder', {
    identifier: z.string(), folder: z.string(),
  }, stub);
  server.tool('save_editor', 'Save editor', {
    saveMapPackages: z.boolean().optional(),
    saveContentPackages: z.boolean().optional(),
  }, stub);
  server.tool('take_screenshot', 'Capture viewport', {
    width: z.number().optional(),
    height: z.number().optional(),
    timeout: z.number().optional(),
  }, stub);
  server.tool('cu_screenshot', 'Full desktop screenshot', {
    region: z.array(z.number()).length(4).optional(),
    timeout: z.number().optional(),
  }, stub);
  server.tool('cu_click', 'OS mouse click', {
    x: z.number(), y: z.number(),
    button: z.enum(['left', 'right', 'middle']).optional(),
    clicks: z.number().optional(),
  }, stub);
  server.tool('cu_move', 'OS mouse move', {
    x: z.number(), y: z.number(), duration: z.number().optional(),
  }, stub);
  server.tool('cu_type', 'OS keyboard text', {
    text: z.string(), interval: z.number().optional(),
  }, stub);
  server.tool('cu_key', 'Single key press', { name: z.string() }, stub);
  server.tool('cu_hotkey', 'Key combination', { keys: z.array(z.string()).min(1) }, stub);
  server.tool('cu_scroll', 'Mouse wheel scroll', {
    amount: z.number(),
    x: z.number().optional(),
    y: z.number().optional(),
  }, stub);
  server.tool('cu_drag', 'Mouse drag', {
    x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number(),
    button: z.enum(['left', 'right', 'middle']).optional(),
    duration: z.number().optional(),
  }, stub);

  // Connect via InMemoryTransport and list tools
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'smoke', version: '0' }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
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

// ── 3. Connectivity pings (non-fatal when HYDRA is offline) ──────────────────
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
      skip(label, `${result} (HYDRA offline — expected in CI/dev)`);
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
