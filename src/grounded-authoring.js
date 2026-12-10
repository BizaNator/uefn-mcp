import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { PlaytestHostedClient } from './playtest-hosted.js';
import { EpicMcpClient } from './epic-mcp-client.js';
import { authorSceneGraphEntities } from './scene-graph-author.js';
import { discoverEditorCapabilities, withEditorCapabilityLock, editorDiscoveryPayload } from './editor-capabilities.js';
import { editorIdentity, assertFreshEditor, bindEditorProject, validateLiveNativeTool } from './editor-execution-guard.js';
import { schemaSha256 } from './epic-native-tools.js';
import { currentCaller } from './request-context.js';
const building = new Set();

export async function authorVerse(args, deps = {}) {
  // A complete source generation/repair can include multiple 120-second bounded
  // model/compiler operations. This is a single request, never an HTTP retry.
  const hosted = deps.hosted || new PlaytestHostedClient({ timeoutMs: 900000 });
  return hosted.call('author_verse', { ...args, request_id: args.request_id || randomUUID(), architecture: args.architecture || 'scene_graph' });
}

export async function buildSceneGraph(args, deps = {}) {
  if (!args.project_id || !args.intent || !args.uefn_version) throw new Error('project_id_intent_and_uefn_version_required');
  if (!args.spec || !Array.isArray(args.spec.entities) || !args.spec.entities.length || args.spec.entities.length > 32 || JSON.stringify(args.spec).length > 64000) throw new Error('bounded_scene_graph_spec_required');
  if (args.dry_run !== true && (args.spec.prefab || JSON.stringify(args.spec).includes('"$texture"'))) return { ok: false, state: 'unsupported_cross_transport_operation', editor_mutated: false, error: 'Prefab and $texture steps require a separately identity-bound native operation. This wrapper does not route them through the independent Python relay.' };
  const hosted = deps.hosted || new PlaytestHostedClient({ timeoutMs: 180000 });
  const request_id = args.request_id || randomUUID();
  const epic = deps.epic || new EpicMcpClient({ url: args.epic_url });
  const capabilities = await (deps.discover || discoverEditorCapabilities)({ query: 'EntityToolset', maxToolsets: 4, url: epic.url, refresh: true }, { clientFactory: () => epic });
  if (!capabilities.ok) return { ok: false, state: 'editor_unavailable', capabilities, editor_mutated: false };
  await epic.connect();
  const identity = editorIdentity(epic);
  if (editorIdentity(capabilities.identity) !== identity) throw new Error('editor_instance_changed_during_discovery');
  const scope = await bindEditorProject(epic, hosted, args);
  const context = await hosted.call('prepare_authoring_context', { ...scope, intent: args.intent, uefn_version: args.uefn_version, request_id, architecture: 'scene_graph' });
  if (context.status !== 'ready') return { ok: false, state: 'context_unavailable', context, editor_mutated: false };
  if (context.project_id !== scope.project_id || context.org_id !== scope.org_id) throw new Error('authoring_context_project_mismatch');
  if (building.has(epic.url)) throw new Error('scene_graph_authoring_already_running');
  building.add(epic.url);
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const owner = currentCaller()?.uid || 'local-stdio';
  const dir = join(process.env.UEFN_PLAYTEST_STATE_DIR || join(homedir(), '.uefn-mcp'), 'scene-graph-claims');
  const path = join(dir, `${digest({ owner, scope, request_id })}.json`);
  const fingerprint = digest({ scope, intent: args.intent, uefn_version: args.uefn_version, spec: args.spec, files: args.files, dry_run: args.dry_run === true });
  let claimed = false;
  try {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try { await writeFile(path, JSON.stringify({ fingerprint, status: 'running', request_id }), { flag: 'wx', mode: 0o600 }); claimed = true; }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const prior = JSON.parse(await readFile(path, 'utf8'));
    if (prior.fingerprint !== fingerprint) throw new Error('request_id_already_used_with_different_spec');
    return prior.result ? { ...prior.result, replayed: true } : { ok: false, state: 'uncertain', request_id, automatic_retry_allowed: false, error: 'A prior attempt has no confirmed receipt. Reconcile it before another operation.' };
  }
  const execute = async () => {
  let compile;
  if (args.files?.length) {
    const verified = await hosted.call('verify_verse_calls', { files: args.files, uefn_version: args.uefn_version, mode: 'verify' });
    if (verified.results?.some(r => ['unknown','misuse'].includes(r.status)) || verified.lint?.some(r => r.severity === 'error')) return { ok: false, state: 'source_verification_failed', context, verified, editor_mutated: false };
    compile = await hosted.call('compile_check', { files: args.files, kind: 'mcp-generation', timeout: 90 });
    if (compile.passed !== true || compile.frontEndOnly !== true) return { ok: false, state: 'compile_failed', context, compile, editor_mutated: false };
  }
  // Existing authoring implementation executes a bounded entity/component loop
  // with duplicate checks and property readbacks. No automatic mutation retries.
  let revoked = false;
  const guarded = { callToolset: (toolset, tool, arguments_) => withEditorCapabilityLock(epic.url, async () => {
    if (revoked) throw new Error('authoring_editor_connection_revoked');
    try {
    await assertFreshEditor(epic, identity);
    const set = capabilities.catalog?.toolsets.find(set => set.name === toolset);
    const registered = set?.tools.find(item => item.name === tool || item.name === `${toolset}.${tool}`);
    if (!registered) throw new Error('native_capability_not_discovered');
    await validateLiveNativeTool(epic, { toolset, tool, arguments: arguments_, schema_sha256: schemaSha256(registered.inputSchema) }, registered.inputSchema);
    return editorDiscoveryPayload(await epic.request('tools/call', { name: 'call_tool', arguments: { toolset_name: toolset, tool_name: tool, arguments: arguments_ } }));
    } catch (error) { revoked = true; throw error; }
  }) };
  const receipt = await (deps.author || authorSceneGraphEntities)(args.spec, { epic: guarded, relay: async () => { throw new Error('independent_python_relay_not_bound'); }, dryRun: args.dry_run === true });
  return { ok: receipt.ok, context, capabilities: capabilities.identity, compile: compile || { status: 'not_applicable', reason: 'No Verse source supplied.' }, receipt, native_build: 'NOT_WITNESSED', runtime: 'NOT_WITNESSED', note: 'Source is checked but not installed. Place only compiled component classes already available in this editor; BuildAll and validator remain native delivery gates.' };
  };
  const result = { ...await execute(), request_id, automatic_retry_allowed: false };
  await writeFile(path, JSON.stringify({ fingerprint, status: 'finished', result }), { mode: 0o600 });
  return result;
  } catch (error) {
    if (claimed) {
      const result = { ok: false, state: 'uncertain', request_id, automatic_retry_allowed: false, error: 'Authoring did not retain a complete receipt; do not replay native operations.', ...(error.receipt ? { receipt: error.receipt } : {}) };
      await writeFile(path, JSON.stringify({ fingerprint, status: 'uncertain', result }), { mode: 0o600 }).catch(() => {});
      return result;
    }
    throw error;
  } finally { building.delete(epic.url); }
}
