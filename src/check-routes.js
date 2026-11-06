// Provider-neutral routing for cinematic, level, and performance checks.
// Skill bodies stay hosted. Snapshot families are names observed in the offline
// catalog; they are not permission to call, and they are not live availability.

export const EVIDENCE_UPLOAD_KINDS = Object.freeze([
  'screenshot', 'editor_log', 'client_log', 'server_log', 'performance', 'memory', 'code', 'lore', 'deterministic', 'other',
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

export const STUDIO_CHECK_ROUTES = Object.freeze({
  level: Object.freeze({
    skills: Object.freeze(['uefn-playtesting', 'uefn-production-loops']),
    toolsets: Object.freeze(['playtest']),
    discovery: Object.freeze({ tool: 'discover_editor_capabilities', engine: 'uefn', query: 'actor' }),
    client_tools: Object.freeze(['project_preflight', 'placement_probe', 'review_placement', 'review_scene', 'upload_playtest_evidence']),
    hosted_tools: Object.freeze(['list_visual_checks', 'visual_review']),
    visual_checks: Object.freeze(['layout', 'contact', 'navigation']),
    evidence_upload: upload(['screenshot', 'deterministic']),
    offline_snapshot_families: Object.freeze([]),
    execution,
    note: 'Level checks use local placement probes and hosted visual packs. Native bounds are not navigation or gameplay proof. Upload selected private evidence after the run exists.',
  }),
  cinematic: Object.freeze({
    skills: Object.freeze(['uefn-production-loops', 'uefn-playtesting', 'epic-valkyrie-mcp']),
    toolsets: Object.freeze(['playtest']),
    discovery: Object.freeze({ tool: 'discover_editor_capabilities', engine: 'uefn', query: 'sequenc' }),
    client_tools: Object.freeze(['discover_editor_capabilities', 'refresh_editor_tools', 'review_scene', 'upload_playtest_evidence']),
    hosted_tools: Object.freeze(['list_visual_checks', 'visual_review']),
    visual_checks: Object.freeze(['cinematic']),
    evidence_upload: upload(['screenshot', 'deterministic']),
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
    toolsets: Object.freeze(['performance', 'playtest']),
    discovery: Object.freeze({ tool: 'discover_editor_capabilities', engine: 'uefn', query: 'profil' }),
    client_tools: Object.freeze(['build_performance_audit', 'discover_editor_capabilities', 'upload_playtest_evidence']),
    hosted_tools: Object.freeze(['get_skill']),
    visual_checks: Object.freeze([]),
    evidence_upload: upload(['performance', 'memory', 'deterministic']),
    local_tool_does_not_upload: 'build_performance_audit',
    dry_run_first: true,
    offline_snapshot_families: Object.freeze([
      family('InsightsToolset.InsightsTargetToolset', 'profiling'),
      family('InsightsToolset.MemorySnapshotToolset', 'profiling'),
      family('InsightsToolset.TimingProfilerToolset', 'profiling'),
      family('SpatialProfilerToolset.ProfilerToolset', 'profiling'),
    ]),
    execution,
    note: 'build_performance_audit normalizes local evidence and does not contact uefnmcp. Discover profiling schemas before capture. StartCapture, TakeSnapshot, and StartSampling require an explicit request. Upload a selected private receipt only after a project run exists.',
  }),
});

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

export function routeStudioCheck(intent) {
  const key = ALIASES[String(intent || '').trim().toLowerCase()];
  if (!key) return { ok: false, error: 'unknown_studio_check', known: Object.keys(STUDIO_CHECK_ROUTES) };
  return { ok: true, check: key, ...STUDIO_CHECK_ROUTES[key] };
}

export function routesForToolset(id) {
  return Object.entries(STUDIO_CHECK_ROUTES)
    .filter(([, route]) => route.toolsets.includes(id))
    .map(([check, route]) => ({ check, ...route }));
}
