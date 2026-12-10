// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Shared inlined Python for live-editor relay snippets.
// uefn_pyrelay executes snippets in a persistent namespace. Helpers are
// prepended here; scoped variants keep synchronous UObject locals per-call. New scene/library tools each live in
// their own src/*.js file (VISL-427); this module is the common prelude only.

import { randomUUID } from 'node:crypto';

export const EDITOR_PRELUDE = `
import unreal, json

_EAS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)

def _all_actors():
    # EditorActorSubsystem.get_all_level_actors() is BLIND TO SCENE GRAPH
    # ENTITIES: UEFN prefabs/entities spawn as EntityProxyActor and simply do
    # not appear in that list. Relying on it alone makes a placed prefab look
    # like it was deleted (cost a long debugging detour on the CCA project,
    # 2026-07-22 — it caused a phantom "your entity is gone" diagnosis and a
    # duplicate spawn). GameplayStatics.get_all_actors_of_class(Actor) DOES
    # return them, so union both and de-dupe by path.
    _seen = {}
    for _a in _EAS.get_all_level_actors():
        try:
            _seen[_a.get_path_name()] = _a
        except Exception:
            pass
    try:
        _w = unreal.EditorLevelLibrary.get_editor_world()
        for _a in unreal.GameplayStatics.get_all_actors_of_class(_w, unreal.Actor):
            try:
                _seen.setdefault(_a.get_path_name(), _a)
            except Exception:
                pass
    except Exception:
        pass
    # Destroyed-but-not-yet-collected objects get renamed with a TRASH_ prefix
    # and keep stale Verse class pointers; they are not live level content.
    return [_a for _p, _a in _seen.items() if "TRASH_" not in _p]

def _find_actor(ident):
    # Match on user-facing label first, then full path, then internal name.
    for a in _all_actors():
        if a.get_actor_label() == ident:
            return a
    for a in _all_actors():
        if a.get_path_name() == ident or a.get_name() == ident:
            return a
    return None

def _xyz(v):
    return [round(v.x, 4), round(v.y, 4), round(v.z, 4)]

def _actor_brief(a):
    return {
        "label": a.get_actor_label(),
        "class": a.get_class().get_name(),
        "path": a.get_path_name(),
    }

def _actor_full(a):
    t = a.get_actor_transform()
    r = t.rotation.rotator()
    comps = []
    try:
        for c in a.get_components_by_class(unreal.ActorComponent):
            comps.append({"name": c.get_name(), "class": c.get_class().get_name()})
    except Exception as e:
        comps = [{"error": str(e)}]
    return {
        "label": a.get_actor_label(),
        "class": a.get_class().get_name(),
        "path": a.get_path_name(),
        "location": _xyz(t.translation),
        "rotation": [round(r.pitch, 4), round(r.yaw, 4), round(r.roll, 4)],
        "scale": _xyz(t.scale3d),
        "components": comps,
    }
`;

export const ASSET_PRELUDE_EXTRA = `
_AR = unreal.AssetRegistryHelpers.get_asset_registry()

def _jsonable(v):
    # Best-effort conversion of an arbitrary unreal value to a JSON-safe value.
    if isinstance(v, (int, float, str, bool)) or v is None:
        return v
    if isinstance(v, unreal.Vector):
        return {"x": round(v.x, 4), "y": round(v.y, 4), "z": round(v.z, 4)}
    if isinstance(v, unreal.Rotator):
        return {"pitch": round(v.pitch, 4), "yaw": round(v.yaw, 4), "roll": round(v.roll, 4)}
    if isinstance(v, (unreal.Name, unreal.Text)):
        return str(v)
    if isinstance(v, unreal.Array):
        try:
            return [_jsonable(x) for x in v][:50]
        except Exception:
            return "<Array>"
    if isinstance(v, unreal.Object):
        try:
            return {"_object": v.get_name(), "_class": v.get_class().get_name()}
        except Exception:
            return "<Object>"
    return type(v).__name__

def _coerce(_before, _val):
    if isinstance(_before, unreal.Vector) and isinstance(_val, (list, tuple)) and len(_val) == 3:
        return unreal.Vector(float(_val[0]), float(_val[1]), float(_val[2]))
    if isinstance(_before, unreal.Rotator) and isinstance(_val, (list, tuple)) and len(_val) == 3:
        return unreal.Rotator(pitch=float(_val[0]), yaw=float(_val[1]), roll=float(_val[2]))
    if isinstance(_before, unreal.Name) and isinstance(_val, str):
        return unreal.Name(_val)
    return _val

def _asset_brief(_data):
    _name = str(_data.asset_name)
    _pkg = str(_data.package_name)
    _cls = str(_data.asset_class_path.asset_name) if hasattr(_data, "asset_class_path") else str(getattr(_data, "asset_class", ""))
    _obj = _name[:-2] if _name.endswith("_C") else _name
    _load = _pkg + "." + _obj + "_C" if _cls == "BlueprintGeneratedClass" else _pkg + "." + _name
    return {"name": _name, "path": _pkg, "class": _cls, "load_path": _load}
`;

/**
 * One editor undo step around a mutating snippet. The label is a Python
 * string literal. A snippet that already opens ScopedEditorTransaction is
 * left unchanged.
 */
export function wrapEditorTransaction(code, label) {
  const source = String(code ?? '');
  if (/^\s*with\s+unreal\.ScopedEditorTransaction\s*\(/.test(source)) return source;
  const name = String(label || 'uefn-mcp').replace(/[\r\n]/g, ' ').slice(0, 80);
  const indented = source.replace(/\n$/, '').split('\n').map((line) => (line.trim() === '' ? '' : `    ${line}`)).join('\n');
  return `with unreal.ScopedEditorTransaction(${JSON.stringify(name)}):\n${indented}\n`;
}

export function withEditorPrelude(body) {
  return `${EDITOR_PRELUDE}\n${body}\n`;
}

export function withAssetPrelude(body) {
  return `${EDITOR_PRELUDE}\n${ASSET_PRELUDE_EXTRA}\n${body}\n`;
}

// Opt-in for synchronous, JSON-result tools only. Do not scope APIs that
// intentionally retain asynchronous handles or alter the shared relay state.
function withCallScope(source) {
  const name = '_uefn_mcp_call_' + randomUUID().replaceAll('-', '');
  const body = source.split('\n').map(line => '    ' + line).join('\n');
  return 'def ' + name + '():\n' + body + '\n    return RESULT\n' +
    'try:\n    RESULT = ' + name + '()\nfinally:\n    del ' + name + '\n';
}

export function withScopedEditorPrelude(body) {
  return withCallScope(withEditorPrelude(body));
}

export function withScopedAssetPrelude(body) {
  return withCallScope(withAssetPrelude(body));
}
