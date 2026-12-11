// Provider-neutral routing for cinematic, level, and performance checks.
// Skill bodies stay hosted. Snapshot families are names observed in the offline
// catalog; they are not permission to call, and they are not live availability.

export const EVIDENCE_UPLOAD_KINDS = Object.freeze([
  'screenshot', 'editor_log', 'client_log', 'server_log', 'performance', 'memory', 'code', 'lore', 'deterministic', 'other',
]);

export const CHECK_ROUTE_SKILL_IDS = Object.freeze([
  'uefn-playtesting', 'uefn-production-loops', 'uefn-performance-audit', 'epic-valkyrie-mcp',
]);

const execution = Object.freeze({
  discover_before_call: 'discover_editor_capabilities',
  refresh_names: 'refresh_editor_tools',
  offline_index: 'get_epic_tool_catalog',
  offline_index_proves: 'snapshot_only_not_live_availability',
  destructive_native_tools: 'require_explicit_request',
  uncertainty: 'reconcile_same_request_do_not_retry',
  identity: Object.freeze(['project_id', 'editor_pid', 'window_pid']),
  privacy: 'private_playtest_evidence_not_public_share',
  native_name_prefixes_require_live_discovery_and_user_confirmation: Object.freeze(['StartCapture', 'TakeSnapshot', 'StartSampling', 'Capture']),
  out_of_scope: Object.freeze([
    'no new upload endpoint',
    'build_performance_audit does not upload or contact uefnmcp',
    'no automatic native capture, snapshot, or sampling',
    'no public screenshot or content publish',
    'no workstation update',
    'uncertainty is not retried',
  ]),
});

export const MEASURED_EVIDENCE = Object.freeze({
  upload_tool: 'upload_playtest_evidence',
  receipt_fields: Object.freeze(['evidence.id', 'evidence.sha256', 'revision']),
  evidence_kinds_include: 'screenshot',
  check_kind_not_evidence_kind: 'inference',
  run_fields: Object.freeze(['actor_uid', 'client_id']),
  relay_identity_not_run_ownership: 'machine_id',
  run_list: Object.freeze({ tool: 'playtest_run_list', args: Object.freeze(['project_id', 'org_id', 'limit']), client_id: 'read_from_returned_row', actor_uid: 'compare_to_whoami_uid' }),
  run_create: Object.freeze({ tool: 'playtest_run_create', scenario: 'string_max_200' }),
  run_reuse: Object.freeze({
    requires: Object.freeze(['row.actor_uid_equals_whoami.uid', 'row.client_id_equals_upload_client_id', 'lifecycle_queued_or_running', 'report_absent']),
    otherwise: 'playtest_run_create',
  }),
  after_upload: Object.freeze(['playtest_run_update', 'playtest_run_get']),
  link: Object.freeze(['checks[].evidence_ids', 'metrics']),
  not_a_pass: Object.freeze({
    profiler_png: 'not_fps_or_gameplay_pass',
    raw_utrace: 'not_parsed_metrics',
  }),
});

function upload(kinds) {
  return Object.freeze({
    tool: 'upload_playtest_evidence',
    kinds: Object.freeze(kinds),
    requires: Object.freeze(['project_id', 'run_id', 'client_id', 'path']),
    refuses: 'credential_paths_and_public_share',
  });
}

function family(name, category) {
  return Object.freeze({
    name,
    category,
    availability: 'observed_in_registry_snapshot',
    execution_verified: false,
  });
}

const ALIASES = Object.freeze({
  level: 'level',
  levels: 'level',
  layout: 'level',
  placement: 'level',
  cinematic: 'cinematic',
  cinematics: 'cinematic',
  sequencer: 'cinematic',
  sequence: 'cinematic',
  performance: 'performance',
  profiling: 'performance',
  profiler: 'performance',
  memory: 'performance',
});

function aliasesFor(check) {
  return Object.freeze(Object.keys(ALIASES).filter(alias => ALIASES[alias] === check && alias !== check));
}

export const STUDIO_CHECK_ROUTES = Object.freeze({
  level: Object.freeze({
    skills: Object.freeze(['uefn-playtesting', 'uefn-production-loops']),
    toolsets: Object.freeze(['playtest']),
    discovery: Object.freeze({ tool: 'discover_editor_capabilities', engine: 'uefn', query: 'actor' }),
    aliases: aliasesFor('level'),
    client_tools: Object.freeze(['discover_editor_capabilities', 'project_preflight', 'placement_probe', 'review_placement', 'review_scene', 'upload_playtest_evidence']),
    hosted_tools: Object.freeze(['list_visual_checks', 'visual_review']),
    visual_checks: Object.freeze(['layout', 'contact', 'navigation']),
    evidence_upload: upload(['screenshot', 'deterministic']),
    measured_evidence: MEASURED_EVIDENCE,
    offline_snapshot_families: Object.freeze([]),
    execution,
    note: 'Call discover_editor_capabilities before native tools. Level checks use local placement probes and hosted visual packs. Native bounds are not navigation or gameplay proof. Upload selected private evidence after the run exists.',
  }),
  cinematic: Object.freeze({
    skills: Object.freeze(['uefn-production-loops', 'uefn-playtesting', 'epic-valkyrie-mcp']),
    toolsets: Object.freeze(['playtest']),
    discovery: Object.freeze({ tool: 'discover_editor_capabilities', engine: 'uefn', query: 'sequenc' }),
    aliases: aliasesFor('cinematic'),
    client_tools: Object.freeze(['discover_editor_capabilities', 'refresh_editor_tools', 'review_scene', 'upload_playtest_evidence']),
    hosted_tools: Object.freeze(['list_visual_checks', 'visual_review']),
    visual_checks: Object.freeze(['cinematic']),
    evidence_upload: upload(['screenshot', 'deterministic']),
    measured_evidence: MEASURED_EVIDENCE,
    offline_snapshot_families: Object.freeze([
      family('animation_toolset.toolsets.sequencer.SequencerTools', 'cinematics'),
      family('animation_toolset.toolsets.keyframing.SequencerKeyframingTools', 'cinematics'),
      family('SceneCaptureToolset.SceneCaptureToolset', 'scene-capture'),
    ]),
    execution,
    note: 'Confirm the installed Sequencer or capture schema before any native call. Snapshot family names are not a call list. Do not auto-execute write or destructive native tools. Pair framing images with native timing evidence.',
  }),
  performance: Object.freeze({
    skills: Object.freeze(['uefn-performance-audit', 'uefn-production-loops']),
    toolsets: Object.freeze(['playtest', 'performance']),
    enable_before_build_performance_audit: Object.freeze(['playtest', 'performance']),
    discovery: Object.freeze({ tool: 'discover_editor_capabilities', engine: 'uefn', query: 'profil' }),
    aliases: aliasesFor('performance'),
    client_tools: Object.freeze(['discover_editor_capabilities', 'upload_playtest_evidence', 'build_performance_audit']),
    hosted_tools: Object.freeze(['get_skill']),
    visual_checks: Object.freeze([]),
    evidence_upload: upload(['performance', 'memory', 'deterministic']),
    measured_evidence: MEASURED_EVIDENCE,
    local_tool_does_not_upload: 'build_performance_audit',
    dry_run_first: true,
    offline_snapshot_families: Object.freeze([
      family('InsightsToolset.InsightsTargetToolset', 'profiling'),
      family('InsightsToolset.MemorySnapshotToolset', 'profiling'),
      family('InsightsToolset.TimingProfilerToolset', 'profiling'),
      family('SpatialProfilerToolset.ProfilerToolset', 'profiling'),
    ]),
    execution,
    note: 'Enable playtest and performance before build_performance_audit. That tool normalizes local evidence and does not contact uefnmcp. Discover profiling schemas before capture. StartCapture, TakeSnapshot, StartSampling, and Capture names require the live schema and an explicit user confirmation. A profiler PNG is not an FPS or gameplay PASS. A raw .utrace attachment is not parsed metrics. Reuse a private run only when row.actor_uid matches whoami.uid and row.client_id matches the upload client_id, lifecycle is queued or running, and report is absent; otherwise playtest_run_create with a scenario string of at most 200 characters. machine_id is relay identity, not run ownership. List runs with playtest_run_list project_id, optional org_id, and limit. Upload returns {evidence:{id,sha256},revision} with top-level revision. screenshot is an evidence kind. inference is a check kind only. Then link checks[].evidence_ids and metrics and read playtest_run_get. A catalog hash or tool count is not runtime acceptance.',
  }),
});

export function routeStudioCheck(intent) {
  const key = ALIASES[String(intent || '').trim().toLowerCase()];
  if (!key) return { ok: false, error: 'unknown_studio_check', known: Object.keys(STUDIO_CHECK_ROUTES) };
  return { ok: true, check: key, ...STUDIO_CHECK_ROUTES[key] };
}

export function reusePrivateRun(row, current = {}) {
  const lifecycle = row?.lifecycle;
  const lifecycleOk = lifecycle === 'queued' || lifecycle === 'running';
  const reportAbsent = !!row && (row.report === undefined || row.report === null);
  const actorOk = typeof current.uid === 'string' && current.uid.length > 0 && row?.actor_uid === current.uid;
  const clientOk = typeof current.client_id === 'string' && current.client_id.length > 0 && row?.client_id === current.client_id;
  const reuse = lifecycleOk && reportAbsent && actorOk && clientOk;
  return { reuse, otherwise: reuse ? null : 'playtest_run_create', lifecycle: lifecycle ?? null, report_absent: reportAbsent, actor_match: actorOk, client_match: clientOk };
}

export function routesForToolset(id) {
  return Object.entries(STUDIO_CHECK_ROUTES)
    .filter(([, route]) => route.toolsets.includes(id))
    .map(([check, route]) => ({ check, ...route }));
}
