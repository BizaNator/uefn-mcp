// Read-only placement evidence from the editor's native collision queries.
// API contracts checked against Epic's Python reference (2026-11-06):
// https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/SystemLibrary
// https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/Actor
// https://dev.epicgames.com/documentation/en-us/unreal-engine/python-api/class/UnrealEditorSubsystem
// UEFN may omit these APIs; each missing probe remains unavailable.
import { runEditorPython } from './editor-python-client.js';
import { reviewScene } from './playtest-runner.js';
import { redactEvidence } from './playtest-hosted.js';
import { normalizeProjectPath, registeredProjectRoot, refusal } from './editor-instance-binding.js';

const identifier = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 || /[\x00-\x1f]/.test(value)) throw new Error('actor identifier must be a bounded object path, selected label, or selected name');
  return value;
};
function finite(value, label, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) throw new Error(`${label} must be between ${minimum} and ${maximum}`);
  return value;
}
function vector(value, label) {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${label} must be a three-number vector in Unreal centimeters`);
  return value.map(v => finite(v, label, -10_000_000, 10_000_000));
}
function normalized(args) {
  const actors = args.actors || args.identifiers || [];
  const probes = args.probes || [];
  if (!Array.isArray(actors) || actors.length > 20 || !Array.isArray(probes) || probes.length > 20) throw new Error('placement probe supports at most 20 actors and 20 probes');
  if (!actors.length && !probes.length) throw new Error('supply at least one actor or probe');
  const ids = actors.map(identifier);
  const seen = new Set();
  return { actors: ids, probes: probes.map((p, i) => {
    if (!p || !['line','support','capsule'].includes(p.kind)) throw new Error('probe kind must be line, support, or capsule');
    const id = p.id || `probe-${i + 1}`;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || seen.has(id)) throw new Error('probe ids must be bounded and unique');
    seen.add(id);
    if (typeof p.profile !== 'string' || !/^[A-Za-z0-9_ -]{1,80}$/.test(p.profile)) throw new Error('each native trace requires an explicit collision profile');
    const row = { id, kind: p.kind, profile: p.profile, trace_complex: p.trace_complex === true };
    if (p.kind === 'support') {
      row.actor = identifier(p.actor);
      row.distance = finite(p.distance ?? 200, 'distance', 1, 10000);
      row.start_offset = finite(p.start_offset ?? 10, 'start_offset', 0, 1000);
    } else {
      row.start = vector(p.start, 'start'); row.end = vector(p.end, 'end');
      if (Math.hypot(...row.end.map((v,j) => v - row.start[j])) > 100000) throw new Error('probe length is capped at 100000 centimeters');
    }
    if (p.kind === 'capsule') {
      row.radius = finite(p.radius, 'radius', 0.1, 10000);
      row.half_height = finite(p.half_height, 'half_height', row.radius, 10000);
    }
    if (p.ignore_actors !== undefined && (!Array.isArray(p.ignore_actors) || p.ignore_actors.length > 20)) throw new Error('ignore_actors is capped at 20');
    row.ignore_actors = (p.ignore_actors || []).map(identifier);
    return row;
  }) };
}

export function buildPlacementProbe(args = {}, binding) {
  const input = normalized(args);
  const pid = binding ? Number(binding.processId) : 0;
  if (binding && (!Number.isInteger(pid) || pid < 1 || !registeredProjectRoot(binding))) throw refusal('editor_transport_not_bound');
  const guard = binding ? `
_expected_pid = ${pid}
_expected_project = ${JSON.stringify(normalizeProjectPath(registeredProjectRoot(binding)))}
if int(os.getpid()) != _expected_pid or str(unreal.Paths.project_dir()).replace("\\\\", "/").rstrip("/").lower() != _expected_project:
    raise RuntimeError("editor_transport_not_bound")
` : '';
  const fileTime = binding?.processStartedFileTime;
  if (fileTime && !/^[1-9][0-9]{16,17}$/.test(fileTime)) throw refusal('editor_transport_not_bound');
  const creationGuard = fileTime ? `
import ctypes as _ctypes
from ctypes import wintypes as _wt
_kernel32 = _ctypes.WinDLL("kernel32")
_kernel32.GetCurrentProcess.restype = _wt.HANDLE
_kernel32.GetProcessTimes.argtypes = [_wt.HANDLE] + [_ctypes.POINTER(_wt.FILETIME)] * 4
_kernel32.GetProcessTimes.restype = _wt.BOOL
_created, _exited, _kernel, _user = [_wt.FILETIME() for _ in range(4)]
if (not _kernel32.GetProcessTimes(_kernel32.GetCurrentProcess(), _ctypes.byref(_created), _ctypes.byref(_exited), _ctypes.byref(_kernel), _ctypes.byref(_user))
        or ((_created.dwHighDateTime << 32) | _created.dwLowDateTime) != ${fileTime}):
    raise RuntimeError("editor_transport_not_bound")
` : '';
  // Exact loaded object paths or current selection only: no whole-level scan/loading.
  // The identity check shares this payload so a replaced relay cannot pass a separate probe.
  return `
import ${binding ? 'os, ' : ''}unreal, json, datetime
${guard}${creationGuard}_input = json.loads(${JSON.stringify(JSON.stringify(input))})
def _path(value):
    return str(value.get_path_name()) if value is not None else None
def _xyz(value):
    return [float(value.x), float(value.y), float(value.z)]
def _read(fn):
    try:
        return {"status": "observed", "value": fn()}
    except Exception as error:
        return {"status": "unavailable", "reason": str(error)[:180]}
try:
    _selected = list(unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_selected_level_actors())
except Exception:
    _selected = []
if len(_selected) > 20:
    _selected = []
_cache = {}
def _find(ident):
    if ident in _cache:
        return _cache[ident]
    actor = None
    if ident.startswith("/"):
        try:
            actor = unreal.find_object(None, ident)
            if actor is not None and not isinstance(actor, unreal.Actor):
                actor = None
        except Exception:
            actor = None
    else:
        matches = []
        for candidate in _selected:
            try:
                if ident in (str(candidate.get_actor_label()), str(candidate.get_name()), str(candidate.get_path_name())):
                    matches.append(candidate)
            except Exception:
                pass
        if len(matches) == 1:
            actor = matches[0]
    if actor is None:
        raise RuntimeError("Actor unresolved: supply an exact loaded actor path or select at most 20 actors and use a unique label/name.")
    _cache[ident] = actor
    return actor
def _bounds(actor):
    origin, extent = actor.get_actor_bounds(False, False)
    return {"origin": _xyz(origin), "extent": _xyz(extent), "interpretation": "axis_aligned_bounds_only"}
def _component(comp):
    result = {"name": str(comp.get_name()), "class": str(comp.get_class().get_name())}
    result["collision_enabled"] = _read(lambda: str(comp.get_collision_enabled()))
    result["collision_profile"] = _read(lambda: str(comp.get_collision_profile_name()))
    result["collision_object_type"] = _read(lambda: str(comp.get_collision_object_type()))
    result["asset_refs"] = {}
    for prop in ("static_mesh", "skeletal_mesh_asset", "skeletal_mesh"):
        result["asset_refs"][prop] = _read(lambda prop=prop: _path(comp.get_editor_property(prop)))
    result["materials"] = _read(lambda: [_path(comp.get_material(i)) for i in range(min(16, comp.get_num_materials()))])
    return result
def _components(actor):
    comps = actor.get_components_by_class(unreal.ActorComponent)
    return {"items": [_component(c) for c in list(comps)[:64]], "truncated": len(comps) > 64}
_actors = []
for _ident in _input["actors"]:
    try:
        _actor = _find(_ident)
        _row = {"identifier": _ident, "status": "observed", "path": _path(_actor), "class": str(_actor.get_class().get_name())}
        _row["label"] = _read(lambda: str(_actor.get_actor_label()))
        _row["location"] = _read(lambda: _xyz(_actor.get_actor_location()))
        _row["rotation"] = _read(lambda: {"pitch": float(_actor.get_actor_rotation().pitch), "yaw": float(_actor.get_actor_rotation().yaw), "roll": float(_actor.get_actor_rotation().roll)})
        _row["scale"] = _read(lambda: _xyz(_actor.get_actor_scale3d()))
        _row["bounds"] = _read(lambda: _bounds(_actor))
        _row["collision_enabled"] = _read(lambda: bool(_actor.get_actor_enable_collision()))
        _row["components"] = _read(lambda: _components(_actor))
        _actors.append(_row)
    except Exception as error:
        _actors.append({"identifier": _ident, "status": "unavailable", "reason": str(error)[:180]})
try:
    _world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
except Exception:
    _world = None
def _hit_field(hit, name):
    try:
        return getattr(hit, name)
    except Exception:
        return hit.get_editor_property(name)
def _hit(hit):
    if hit is None:
        return {"blocking_hit": False, "hit": None}
    blocking = _hit_field(hit, "blocking_hit")
    if not isinstance(blocking, bool):
        raise RuntimeError("Unsupported HitResult shape; blocking hit is not witnessed.")
    result = {"blocking_hit": blocking}
    for name in ("initial_overlap", "distance", "time"):
        result[name] = _read(lambda name=name: _hit_field(hit, name))
    for name in ("location", "impact_point", "impact_normal", "trace_start", "trace_end"):
        result[name] = _read(lambda name=name: _xyz(_hit_field(hit, name)))
    for name in ("hit_actor", "hit_component"):
        result[name] = _read(lambda name=name: _path(_hit_field(hit, name)))
    return result
_probes = []
for _probe in _input["probes"]:
    _row = {"id": _probe["id"], "kind": _probe["kind"], "profile": _probe["profile"], "trace_complex": _probe["trace_complex"]}
    try:
        if _world is None:
            raise RuntimeError("Editor world unavailable.")
        _ignored = [_find(ident) for ident in _probe["ignore_actors"]]
        if _probe["kind"] == "support":
            _actor = _find(_probe["actor"])
            _bound = _bounds(_actor)
            _bottom = _bound["origin"][2] - _bound["extent"][2]
            _start = [_bound["origin"][0], _bound["origin"][1], _bottom + _probe["start_offset"]]
            _end = [_start[0], _start[1], _bottom - _probe["distance"]]
            _ignored.append(_actor)
        else:
            _start, _end = _probe["start"], _probe["end"]
        _row.update({"start": _start, "end": _end, "ignored_actors": [_path(a) for a in _ignored]})
        _method = "capsule_trace_single_by_profile" if _probe["kind"] == "capsule" else "line_trace_single_by_profile"
        _fn = getattr(unreal.SystemLibrary, _method, None)
        if not callable(_fn):
            raise RuntimeError(_method + " is unavailable in this editor build.")
        _args = {"world_context_object": _world, "start": unreal.Vector(*_start), "end": unreal.Vector(*_end), "profile_name": _probe["profile"], "trace_complex": _probe["trace_complex"], "actors_to_ignore": _ignored, "draw_debug_type": unreal.DrawDebugTrace.NONE, "ignore_self": False}
        if _probe["kind"] == "capsule":
            _args.update({"radius": _probe["radius"], "half_height": _probe["half_height"]})
            _row.update({"radius": _probe["radius"], "half_height": _probe["half_height"]})
        _row.update(_hit(_fn(**_args)))
        _row.update({"status": "observed", "api": _method})
    except Exception as error:
        _row.update({"status": "unavailable", "reason": str(error)[:240]})
    _probes.append(_row)
RESULT = {"schema_version": 1, "actors": _actors, "probes": _probes, "world": _read(lambda: _path(_world)), "engine_version": _read(lambda: str(unreal.SystemLibrary.get_engine_version())), "captured_at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "navigation": "NOT_WITNESSED", "runtime": "NOT_WITNESSED", "notes": ["Native editor world only; session collision or cooked behavior may differ.", "Bounds describe an AABB and do not establish overlap or collision clearance.", "A hit or miss applies only to the explicit trace/profile/complexity; it is not route acceptance."]}
`;
}

export async function placementProbe(args = {}, deps = {}) {
  const code = buildPlacementProbe(args, deps.editorBinding);
  const common = { proof_level: 'native_editor_probe', read_only: true, navigation: 'NOT_WITNESSED', runtime: 'NOT_WITNESSED' };
  try {
    const reply = await (deps.runEditorPython || runEditorPython)(code, {
      timeoutMs: 20000, expectedEditorRuntimeId: deps.editorBinding?.editorRuntimeId,
    });
    if (String(reply?.error || '').includes('editor_transport_not_bound')) throw refusal('editor_transport_not_bound');
    if (!reply?.ok || !reply.result || reply.result.schema_version !== 1 || !Array.isArray(reply.result.actors) || !Array.isArray(reply.result.probes)) return { ...common, status: 'unavailable', error: redactEvidence(reply?.error || 'native probe result unavailable') };
    const result = redactEvidence(reply.result);
    const anyObserved = [...result.actors, ...result.probes].some(row => row.status === 'observed');
    return { ...result, ...common, status: anyObserved ? 'observed' : 'unavailable' };
  } catch (error) {
    if (error.refusedBeforeEffect) throw error;
    return { ...common, status: 'unavailable', error: redactEvidence(error.message) };
  }
}

export async function reviewPlacement(args = {}, deps = {}) {
  const native = await placementProbe(args, deps);
  let visual;
  try { visual = await (deps.reviewScene || reviewScene)({ ...args, checks: args.checks || ['contact','obstruction','navigation'] }, deps); }
  catch (error) { visual = { status: 'error', error: redactEvidence(error.message), proof_level: 'visual_observation' }; }
  return { outcome: 'REVIEW_REQUIRED', native, visual, note: 'Native collision queries and visual judgments are independent evidence. No navigation or runtime acceptance is inferred.' };
}
