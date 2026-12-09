import { startEditorRelay, stopEditorRelay, editorRelayStatus } from './editor-hosted-relay.js';
import { startBlenderRelay, stopBlenderRelay, blenderRelayStatus } from './blender-hosted-relay.js';
import { startUnrealHeadlessRelay, stopUnrealHeadlessRelay, unrealHeadlessRelayStatus, checkPackageHeaders } from './unreal-headless-relay.js';
import { authorVerse, buildSceneGraph } from './grounded-authoring.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { discoverEditorCapabilities } from './editor-capabilities.js';
import { projectPreflight } from './project-preflight.js';
import { PlaytestHostedClient, redactEvidence, uploadPlaytestEvidence } from './playtest-hosted.js';
import { capturePlaytestFrame, listPlaytestSources } from './playtest-capture.js';
import { registerPlaytestRecord } from './playtest-record.js';
import { sharePlaytestClip } from './share-screenshot.js';
import { runPlaytest, playtestStatus, stopPlaytest, reviewScene } from './playtest-runner.js';
import { MAX_REFERENCE_PATH_LENGTH, REVIEW_KINDS } from './playtest-reference.js';
import { placementProbe, reviewPlacement } from './placement-review.js';
import { SCENARIO_NAMES, builtInScenario } from './playtest-scenarios.js';
import { boundPreflightPath } from './editor-instance-binding.js';

const object = z.record(z.string(), z.unknown());
const scope = { project_id: z.string().min(1), org_id: z.string().optional() };
const sha256 = z.string().regex(/^[a-f0-9]{64}$/).describe('Exact SHA-256 from record_playtest_clip');
const evidenceKinds = ['screenshot','editor_log','client_log','server_log','performance','memory','code','lore','deterministic','other'];
const result = value => ({ isError: value?.ok === false, content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
const guarded = fn => async args => { try { return result(await fn(args)); } catch (error) { return { isError: true, content: [{ type: 'text', text: `Error: ${redactEvidence(error.message)}` }] }; } };
const guardedWithSignal = fn => (args, extra) => guarded(input => fn(input, { signal: extra?.signal }))(args);

export async function triageProject(args, deps = {}) {
  const scoped = deps.editorBinding ? { ...args, projectPath: boundPreflightPath(args.projectPath, deps.editorBinding) } : args;
  const preflight = await (deps.preflight || projectPreflight)(scoped, deps.editorBinding ? { editorBinding: deps.editorBinding } : {});
  const context = redactEvidence({ failure_description: args.failure_description, preflight });
  const questions = {
    revision_mismatch: { type: 'noul', instructions: 'Does context.preflight contain a measured source revision or file hash mismatch relevant to context.failure_description?' },
    missing_reference: { type: 'noul', instructions: 'Does context.preflight identify a missing or deleted asset reference relevant to context.failure_description?' },
    build_failed: { type: 'noul', instructions: 'Does context.preflight contain a failed build or validation receipt relevant to context.failure_description?' },
    evidence_stale: { type: 'noul', instructions: 'Does context.preflight contain stale or unavailable evidence that prevents checking context.failure_description?' },
  };
  const judgment = await (deps.hosted || new PlaytestHostedClient()).call('judge_state', { project_id: args.project_id, org_id: args.org_id, request_id: args.request_id || randomUUID(), context, questions });
  const checks = { revision_mismatch: 'Compare the exact mismatched revisions before syncing owned files.', missing_reference: 'Read the named depot reference and its head action before placement.', build_failed: 'Inspect the recorded compiler/validator error and its source revision.', evidence_stale: 'Refresh only the missing or stale probe on the current project.' };
  const ranked = Object.entries(judgment.answers || {}).filter(([, a]) => a.type === 'noul' && Number.isFinite(a.noul)).map(([id, a]) => ({ id, relevance: a.noul, next_check: checks[id] })).sort((a, b) => b.relevance - a.relevance);
  return { preflight, judgment, ranked, proof: 'Relevance ranking only; measurements and receipts remain authoritative.' };
}

export function registerPlaytestClientTools(server, { localClipInspection = false } = {}) {
  const authorSchema = { ...scope, intent: z.string().min(1).max(6000), uefn_version: z.string().max(80), request_id: z.string().optional(), files: z.array(z.object({ path: z.string(), source: z.string().max(65536) })).max(8).optional() };
  server.tool('author_verse', 'CLIENT + HOSTED: automatically gather vector knowledge and project/core skills/rules, generate Scene Graph-first Verse, verify APIs, and run cloud compilation with at most two compiler-guided repairs. Returns source and the exact front-end verdict. No local files or editor changes; no model retry on uncertain transport.', { ...authorSchema, architecture: z.enum(['scene_graph','device']).optional(), max_repairs: z.number().int().min(0).max(2).optional() }, guarded(authorVerse));
  server.tool('build_scene_graph', 'CLIENT MUTATING: automatically ground an explicit bounded Scene Graph spec, discover installed Entity tools, check supplied Verse in the cloud, then create entities/components with duplicate checks and readbacks. dry_run only plans. Does not install returned source or replace native BuildAll/validator.', { ...authorSchema, spec: object, dry_run: z.boolean().optional(), epic_url: z.string().optional() }, guarded(buildSceneGraph));
  server.tool('start_editor_relay', 'CLIENT: connect this editor to its authenticated hosted project using an outbound command poll. Publishes live schemas; authorized studio writers can call native epic_* tools from hosted MCP. No new inbound port. One connector per process.', { ...scope, machine_id: z.string().optional(), engine: z.enum(['uefn','unreal']).optional(), url: z.string().optional() }, guarded(startEditorRelay));
  server.tool('editor_relay_status', 'CLIENT read-only: current outbound editor connector and active native call. This is local connector state, not native operation acceptance.', {}, guarded(editorRelayStatus));
  server.tool('stop_editor_relay', 'CLIENT: stop claiming hosted editor commands after the current bounded operation. In-flight native work is retained, never replayed or forcibly killed.', {}, guarded(stopEditorRelay));
  server.tool('start_blender_relay', 'CLIENT: connect headless Blender on this machine to its authenticated hosted project using an outbound command poll, beside any editor connector. Publishes a fixed UEFNMCP.Blender catalog (export_static_fbx, export_parts, verify_exports, audit_fbx_names, export_character, inspect_fbx, inspect_character, check_logo_uv, render_preview, blender_info); authorized studio writers call them with hosted editor_relay_call. No arbitrary Python: only bundled blender-to-uefn scripts plus scripts the owner placed in UEFN_BLENDER_SCRIPT_DIR. Inputs must be inside the work folder or UEFN_BLENDER_ROOTS; outputs stay in a per-call job folder. No new inbound port.', { ...scope, machine_id: z.string().optional(), blender_path: z.string().optional(), work_dir: z.string().optional() }, guarded(startBlenderRelay));
  server.tool('blender_relay_status', 'CLIENT read-only: current outbound Blender connector and active job. Local connector state, not proof a job succeeded.', {}, guarded(blenderRelayStatus));
  server.tool('stop_blender_relay', 'CLIENT: stop claiming hosted Blender jobs after the current one. A running Blender process is left to finish, never replayed.', {}, guarded(stopBlenderRelay));
  server.tool('start_unreal_headless_relay', 'CLIENT: connect headless stock Unreal on this machine (UnrealEditor-Cmd pythonscript commandlet, no editor window) to its authenticated hosted project using an outbound command poll. Not the editor MCP relay: start_editor_relay engine unreal forwards to a running editor. Publishes a fixed UEFNMCP.UnrealHeadless catalog (unreal_info, check_package_headers, migrate_to_staging) plus run_owner_script for scripts the owner placed in UEFN_UNREAL_SCRIPT_DIR. No arbitrary Python. The owner pins the project with UEFN_UNREAL_UPROJECT and the engine with UEFN_UNREAL_CMD; on Windows a launcher install is found without it, and unreal_version (for example 5.8) picks one when several are installed. The work folder may not contain spaces. A job succeeds only when its marker line is in that run\'s log. No new inbound port.', { ...scope, machine_id: z.string().optional(), unreal_cmd: z.string().optional(), unreal_version: z.string().regex(/^\d+\.\d+$/).optional(), uproject: z.string().optional(), work_dir: z.string().optional() }, guarded(startUnrealHeadlessRelay));
  server.tool('unreal_headless_relay_status', 'CLIENT read-only: current outbound headless Unreal connector and active job. Local connector state, not proof a job succeeded.', {}, guarded(unrealHeadlessRelayStatus));
  server.tool('stop_unreal_headless_relay', 'CLIENT: stop claiming hosted headless Unreal jobs after the current one. A running process is left to finish, never replayed.', {}, guarded(stopUnrealHeadlessRelay));
  server.tool('check_package_headers', 'CLIENT read-only, no editor: read .uasset/.umap summaries on this machine and report object versions, named custom versions, package name and whether each is saved Private. With reference (a package the destination project already loads) or max_versions it fails packages saved by a newer engine than the destination can load; require_private fails public ones. Summary bytes only: not a load, cook or validation result.', { files: z.array(z.string().min(1).max(1024)).min(1).max(256), reference: z.string().max(1024).optional(), max_versions: z.record(z.string(), z.number().int().min(0)).optional(), require_private: z.boolean().optional(), expect_root: z.string().regex(/^\/[A-Za-z0-9_]+\/?$/).optional() }, guarded(checkPackageHeaders));
  server.tool('discover_editor_capabilities', 'CLIENT read-only: discover installed Epic UEFN/Unreal tools and schemas for PCG, animation/IK, Sequencer, profiling and scene work. Reuses descriptions only for the same live editor identity. Catalog presence is not runtime proof.', {
    engine: z.enum(['uefn', 'unreal']).optional(), query: z.string().max(256).optional(), refresh: z.boolean().optional(), url: z.string().optional(), maxToolsets: z.number().int().min(1).max(64).optional(),
  }, guarded(discoverEditorCapabilities));
  const preflightSchema = { projectPath: z.string(), files: z.array(z.string()).max(128).optional(), expectedRevisions: object.optional(), references: z.array(z.object({ from: z.string(), to: z.string() })).max(200).optional(), buildEvidence: z.array(object).max(32).optional() };
  server.tool('project_preflight', "CLIENT read-only: consolidate Git state, P4 revisions/deleted references, local hashes and supplied build/validation receipts. Does not build, sync, submit or claim a new runtime witness. 43.10 warnings for experimental Enable Control Rigs in Verse (may fail to launch), Perception, and Loot Pool (cannot publish yet) are attached and do not change ok. Free physical RAM under 8 GB adds a warning that Private Version creation may hang at 0%; that warning never blocks. Each .uefnproject also gets a warning-only UEFN 43.11 note that Creator Portal can block publish with \"Experimental editor setting(s)\" even when every Experimental Access option is off. Leave those options unchanged. Details: get_skill('uefn-creator-publishing').", preflightSchema, guarded(projectPreflight));
  const placementSchema = { actors: z.array(z.string()).max(20).optional(), probes: z.array(object).max(20).optional() };
  server.tool('placement_probe', 'CLIENT read-only native editor evidence: actor transforms/bounds/components/assets and explicit line/capsule/support collision-profile traces. Unsupported APIs remain unavailable; bounds are not collision or route proof.', placementSchema, guarded(placementProbe));
  server.tool('review_placement', 'CLIENT + HOSTED: review placement using native probes and screenshot observations. Keeps editor trace evidence separate from visual suspicion and runtime acceptance.', { ...scope, ...placementSchema, source: z.string().optional(), reference_source: z.string().optional(), checks: z.array(z.string()).optional(), target: z.string().optional(), context: object.optional(), request_id: z.string().optional() }, guarded(reviewPlacement));
  server.tool('triage_project', 'CLIENT + HOSTED: collect a compact preflight and rank evidence-supported causes. Code chooses the next check; no automatic repair or source mutation.', { ...scope, ...preflightSchema, failure_description: z.string().min(1).max(4000), request_id: z.string().optional() }, guarded(triageProject));
  server.tool('list_playtest_sources', 'CLIENT: list scoped Fortnite/UEFN windows and locally configured USB, NDI, stream or fresh frame-file capture sources. Does not expose stream credentials.', {}, guarded(() => listPlaytestSources()));
  server.tool('capture_playtest_frame', 'CLIENT read-only: capture one scoped window or configured stream without focusing or closing anything. External streams have no input mapping.', { source: z.string().optional(), window: object.optional() }, async args => {
    try { const frame = await capturePlaytestFrame(args); return { content: [{ type: 'text', text: JSON.stringify(frame.out) }, { type: 'image', data: frame.image.toString('base64'), mimeType: frame.mimeType }] }; }
    catch (error) { return { isError: true, content: [{ type: 'text', text: `Error: ${redactEvidence(error.message)}` }] }; }
  });
  if (localClipInspection) {
    registerPlaytestRecord(server);
    server.tool('share_playtest_clip', 'Explicitly publish a checked MP4 as a public share and optionally file it into a named Studio gallery. Returns a share ID even when gallery filing fails. For private run evidence, use upload_playtest_evidence with kind=video.', {
      ...scope, path: z.string().min(1).max(4096), sha256, title: z.string().max(200).optional(),
      studio_gallery: z.string().min(1).max(200).optional(), pin: z.boolean().optional(),
      poster_path: z.string().min(1).max(4096).optional().describe('Local PNG, JPEG or WebP to attach to the created share'),
      poster_sha256: sha256.optional().describe('Exact poster SHA-256 when poster_path is given'),
      poster_id: z.string().min(1).max(128).optional().describe('Existing image share ID for the poster'),
    }, guardedWithSignal(sharePlaytestClip));
  }
  server.tool('list_playtest_scenarios', 'CLIENT: list executable built-in bounded scenario recipes, or inspect one with its typed questions and code rules. Custom scenarios use the same finite contract.', { name: z.enum(SCENARIO_NAMES).optional(), target: z.string().optional(), code: z.string().optional() }, guarded(args => ({ scenarios: SCENARIO_NAMES, ...(args.name ? { definition: builtInScenario(args.name, args) } : {}) })));
  server.tool('review_scene', 'CLIENT + HOSTED: capture and review a scene for visual layout, reference match, UI readability, contact/obstruction suspicion and custom checks. A reference_path supplied via local stdio reads a local PNG/JPEG and defaults to concept_match. Use reference_path or reference_source, and set kind=hud to also compare HUD placement. Returns raw probabilities and native-proof requirements; does not infer collision/Nav validity from pixels.', { ...scope, source: z.string().optional(), window: object.optional(), reference_source: z.string().optional(), reference_path: z.string().min(1).max(MAX_REFERENCE_PATH_LENGTH).optional().describe('Local stdio only. Path to a still PNG or JPEG between 280 and 1568 pixels per side.'), kind: z.enum(REVIEW_KINDS).optional(), checks: z.array(z.string()).max(12).optional(), questions: object.optional(), box_gates: object.optional(), thresholds: object.optional(), metrics: z.array(object).optional(), target: z.string().optional(), context: object.optional(), request_id: z.string().optional() }, guarded(reviewScene));
  const playtestSchema = {
    ...scope, scenario: z.union([z.enum(SCENARIO_NAMES), object]).optional(), mode: z.enum(['observe', 'control']).optional(), source: z.string().optional(), target: z.string().optional(), code: z.string().regex(/^\d{4}-\d{4}-\d{4}$/).optional(), witness: object.optional(), limits: object.optional(), metadata: object.optional(), agent: z.string().optional(), client_id: z.string().optional(), request_id: z.string().optional(), checks: z.array(z.string()).optional(), report: z.boolean().optional(), collect_logs: z.boolean().optional(), preflight: z.object(preflightSchema).optional(), attachments: z.array(z.object({ path: z.string(), kind: z.enum(evidenceKinds) })).max(16).optional(),
  };
  const playtestHandler = guarded(runPlaytest);
  server.tool('playtest', 'CLIENT MUTATING in control mode: start a short asynchronous playtest and immediately return run_id. Publishes private evidence and queues a report. Observe mode captures and checks; control mode also allows bounded input. Editor API work continues; no editor-wide play lock. Each input requires a fresh exact-window capture, foreground identity and bounded action. Call playtest_status/stop_playtest. Existing owner permission covers declared party/session recovery; sign-in remains owner-only.', playtestSchema, playtestHandler);
  server.tool('run_playtest', 'DEPRECATED compatibility alias for playtest. Uses the same runner, inputs and behavior. Use playtest for new calls; observe/control select whether bounded input is allowed.', playtestSchema, playtestHandler);
  server.tool('playtest_status', 'CLIENT read-only: current bounded run progress, exact outcome, evidence and report status. A restarted runner is interrupted, never silently resumed.', { run_id: z.string() }, guarded(playtestStatus));
  server.tool('stop_playtest', 'CLIENT: request stop of your local runner and record it hosted. Stops between bounded operations; request acknowledgement is not final stopped proof.', { run_id: z.string(), reason: z.string().optional() }, guarded(stopPlaytest));
  server.tool('upload_playtest_evidence', 'CLIENT + HOSTED: upload a selected screenshot, log, trace or JSON receipt into a private project run. The local stdio client also accepts kind=video for a checked MP4 and its exact sha256. Text is redacted and bounded.', {
    ...scope, run_id: z.string(), client_id: z.string(), path: z.string(),
    kind: z.enum(localClipInspection ? [...evidenceKinds, 'video'] : evidenceKinds).optional(),
    ...(localClipInspection ? { sha256: sha256.optional() } : {}),
  }, guardedWithSignal(uploadPlaytestEvidence));
}
