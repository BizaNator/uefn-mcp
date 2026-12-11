// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Map bootstrap: a reusable project brief built from the local Verse graph and,
// when the editor Python relay answers, from the open level (placed Verse
// devices, their @editable values, Epic device counts). Written to local cache
// files next to the graph DB so the next session can read it instead of
// re-studying the project. Nothing is uploaded.

import { promises as fs } from 'fs';
import { audit, graphStats, CAVEAT } from './graph.js';
import { dbPathFor } from './store.js';
import { SAFE_ACTORS_PY } from '../safe-actors.js';

function entryDevices(g) {
  const devices = [];
  const isDevice = (n, seen = new Set()) => {
    if (!n || seen.has(n.id)) return false; seen.add(n.id);
    if ((n.bases || []).includes('creative_device')) return true;
    return (g.out.get(n.id) || []).some((e) => e.relation === 'inherits' && e.dst && isDevice(g.byId.get(e.dst), seen));
  };
  for (const n of g.nodes) {
    if (n.kind !== 'class' || !isDevice(n)) continue;
    const members = (g.out.get(n.id) || []).filter((e) => e.relation === 'contains').map((e) => g.byId.get(e.dst));
    const editables = members.filter((m) => m.kind === 'field' && (m.attributes || []).includes('editable')).map((m) => ({ name: m.name, type: m.type }));
    const subs = [];
    for (const m of members) for (const e of g.out.get(m.id) || []) {
      if (e.relation === 'subscribes') subs.push({ event: e.event || null, handler: e.dst_name, resolution: e.resolution, in: m.name });
    }
    devices.push({ class: n.name, id: n.id, file: n.file, line: n.line, bases: n.bases, editables, subscriptions: subs, functions: members.filter((m) => m.kind === 'function').map((m) => m.name) });
  }
  return devices.sort((a, b) => a.class.localeCompare(b.class));
}

function modules(g) {
  const out = new Map();
  for (const n of g.nodes) {
    if (n.kind === 'folder' || n.kind === 'file') continue;
    const key = n.module || '(root)';
    const r = out.get(key) || { module: key, files: new Set(), types: [], functions: 0, fields: 0 };
    if (n.file) r.files.add(n.file);
    if (['class', 'struct', 'interface', 'enum', 'module'].includes(n.kind)) r.types.push(`${n.name} (${n.kind})`);
    if (n.kind === 'function') r.functions++;
    if (n.kind === 'field') r.fields++;
    out.set(key, r);
  }
  return [...out.values()].map((r) => ({ ...r, files: r.files.size })).sort((a, b) => a.module.localeCompare(b.module));
}

/**
 * Editor relay script: placed actors, Verse device @editable values. Read-only.
 *
 * A placed Verse device is NOT an actor of its Verse class. UEFN places a
 * wrapper actor of class /CRD_VerseDevices/VerseDevice.VerseDevice_C (native
 * ScriptDevice); the compiled Verse class is the class of the instance held in
 * the wrapper's `script` property (/<Project>/_Verse.Verse-<Path>-<class>).
 * Matching the actor class against "/_Verse" or a graph class name finds none
 * of them. @editable values live on that inner instance; the wrapper has no
 * UPROPERTY for them, so they are read through DeviceToolset (List/Get
 * DeviceProperties). Object references come back as the property's own
 * refPath, never the bound target, so native wrappers are resolved through
 * savedActor (read only). Actors on unloaded data layers / World Partition
 * cells are not in get_all_level_actors: they are counted from the actor
 * descriptors, but their Verse class is unknown until they are loaded.
 */
export function buildEditorSurveyPython(deviceFields, { maxDevices = 2000, maxUnloadedRows = 200 } = {}) {
  return `
import unreal, json
${SAFE_ACTORS_PY}
_fields = json.loads(${JSON.stringify(JSON.stringify(deviceFields))})
_MAX_DEVICES = ${Number(maxDevices) || 2000}
_MAX_UNLOADED = ${Number(maxUnloadedRows) || 200}
# UEFN 44.00 crashes on whole-level enumeration (FORT-1209377); per-class there.
_actors = list(_uefn_level_actors())
try:
    _tool = unreal.DeviceToolset.get_default_object()
except Exception:
    _tool = None
_SD = getattr(unreal, "ScriptDevice", None)

def _is_native_wrapper(cls_path):
    # Epic device references (/CreativeCoreDevices/_Verse.trigger_device,
    # /CRD_Volume/_Verse.volume_device, ...) are instanced wrappers whose bound
    # target is savedActor. Project Verse classes are mangled "Verse-..." names.
    if "/_Verse." not in cls_path:
        return False
    leaf = cls_path.rsplit(".", 1)[-1]
    return not leaf.startswith("Verse-") and "VERSE_DEAD" not in leaf

def _short(name):
    # Verse-Scripts-MiniGameSystem-shopping_cart_race_device -> shopping_cart_race_device
    return name.rsplit("-", 1)[-1] if name.startswith("Verse-") else name

def _label(o):
    try:
        return o.get_actor_label()
    except Exception:
        return None

def _outer_actor(o):
    cur = o
    for _i in range(6):
        if cur is None:
            return None
        if isinstance(cur, unreal.Actor):
            return cur
        try:
            cur = cur.get_outer()
        except Exception:
            return None
    return None

def _ref(path):
    # Read-only resolution of an @editable object reference.
    if not path:
        return {"ref": None}
    try:
        o = unreal.find_object(None, path)
    except Exception:
        o = None
    if o is None:
        return {"ref": path, "resolved": False}
    oc = o.get_class().get_path_name()
    if _is_native_wrapper(oc):
        try:
            t = o.get_editor_property("savedActor")
        except Exception as ex:
            return {"ref": path, "wrapper_class": oc, "unread": str(ex)[:80]}
        return {"bound": _label(t) if t else None, "bound_path": t.get_path_name() if t else None, "type": oc.rsplit(".", 1)[-1]}
    oa = _outer_actor(o)
    return {"ref_class": oc, "ref_actor": _label(oa) if oa is not None else None, "ref": path}

def _val(v, depth=0):
    if isinstance(v, dict):
        if "refPath" in v and len(v) == 1:
            return _ref(v.get("refPath"))
        if depth > 2:
            return str(v)[:120]
        return {k: _val(x, depth + 1) for k, x in list(v.items())[:20]}
    if isinstance(v, list):
        return [_val(x, depth + 1) for x in v[:20]]
    if isinstance(v, str):
        return v[:200]
    return v

def _editables(actor, inst, short):
    if _tool is not None:
        try:
            listed = _tool.call_method("ListDeviceProperties", (actor,)) or ""
            # A device with no @editable fields returns an empty string, not "{}".
            names = list(json.loads(listed).keys()) if listed.strip() else []
            if not names:
                return {}, "DeviceToolset"
            raw = json.loads(_tool.call_method("GetDeviceProperties", (actor, names)))
            return {k: _val(raw.get(k)) for k in names}, "DeviceToolset"
        except Exception:
            pass
    vals = {}
    for _f in _fields.get(short, []):
        try:
            vals[_f] = _fmt(inst.get_editor_property(_f))
        except Exception as ex:
            vals[_f] = {"unread": str(ex)[:80]}
    return vals, "get_editor_property"

_counts = {}
_verse = []
_verse_classes = {}
_wrapper_without_script = 0
def _fmt(v):
    try:
        if v is None: return None
        if isinstance(v, unreal.Actor): return {"actor": v.get_actor_label()}
        if isinstance(v, (int, float, bool, str)): return v
        if isinstance(v, (list, tuple, unreal.Array)): return [_fmt(x) for x in list(v)[:20]]
        if hasattr(v, "get_path_name"): return {"path": v.get_path_name()}
        return str(v)[:120]
    except Exception as ex:
        return {"error": str(ex)[:80]}
for _a in _actors:
    try:
        _c = _a.get_class()
        _cn = _c.get_name()
        _cp = _c.get_path_name()
    except Exception:
        continue
    _inst = None
    if (_SD is not None and isinstance(_a, _SD)) or "VerseDevice" in _cp:
        try:
            _inst = _a.get_editor_property("script")
        except Exception:
            _inst = None
        if _inst is None:
            _wrapper_without_script += 1
    elif "/_Verse" in _cp or _cn in _fields:
        _inst = _a
    if _inst is None:
        _counts[_cn] = _counts.get(_cn, 0) + 1
        continue
    _vc = _inst.get_class()
    _short_name = _short(_vc.get_name())
    _verse_classes[_short_name] = _verse_classes.get(_short_name, 0) + 1
    if len(_verse) >= _MAX_DEVICES:
        continue
    _vals, _src = _editables(_a, _inst, _short_name)
    _verse.append({
        "label": _label(_a), "class": _short_name, "verse_class_path": _vc.get_path_name(),
        "actor_class": _cp, "actor_path": _a.get_path_name(),
        "editables": _vals, "editables_source": _src,
    })

_unloaded = {"available": False, "reason": "WorldPartitionBlueprintLibrary not available (not a World Partition map, or API missing)"}
_W = getattr(unreal, "WorldPartitionBlueprintLibrary", None)
if _W is not None:
    try:
        _lg = set(d.get_editor_property("guid").export_text() for d in _W.get_actor_descs_for_actors(_actors))
        _all = list(_W.get_actor_descs())
        _un = [d for d in _all if d.get_editor_property("guid").export_text() not in _lg]
        _by_dl = {}
        _uv = []
        _uvn = 0
        for _d in _un:
            _dls = [x.export_text() for x in _d.get_editor_property("data_layer_assets")]
            for _k in (_dls or ["(no data layer: unloaded cell)"]):
                _by_dl[_k] = _by_dl.get(_k, 0) + 1
            _cls = _d.get_editor_property("class_").export_text()
            if "VerseDevice" in _cls or "/_Verse" in _cls:
                _uvn += 1
                if len(_uv) < _MAX_UNLOADED:
                    _uv.append({"label": str(_d.get_editor_property("label")), "actor_path": str(_d.get_editor_property("actor_path")), "data_layers": _dls})
        _unloaded = {
            "available": True,
            "actor_descriptors": len(_all),
            "unloaded_actor_count": len(_un),
            "unloaded_verse_device_count": _uvn,
            "unloaded_verse_devices": _uv,
            "unloaded_by_data_layer": dict(sorted(_by_dl.items(), key=lambda kv: -kv[1])[:20]),
        }
    except Exception as ex:
        _unloaded = {"available": False, "reason": "actor descriptors unreadable: " + str(ex)[:120]}

_w = unreal.EditorLevelLibrary.get_editor_world()
RESULT = {
    "level": _w.get_path_name() if _w else None,
    "actor_count": len(_actors),
    "verse_device_count": sum(_verse_classes.values()),
    "verse_device_classes": dict(sorted(_verse_classes.items(), key=lambda kv: -kv[1])),
    "verse_devices": _verse,
    "verse_devices_truncated": sum(_verse_classes.values()) > len(_verse),
    "verse_wrappers_without_script": _wrapper_without_script,
    "unloaded": _unloaded,
    "other_actor_classes": dict(sorted(_counts.items(), key=lambda kv: -kv[1])[:60]),
}
`;
}

const MARKDOWN_DEVICE_ROWS = 60;

const UNLOADED_NOTE = 'Actors on unloaded data layers or World Partition cells are not returned by the level enumeration (get_all_level_actors, or the per-class queries used on UEFN 44.x). They are counted from the actor descriptors (unloaded.*); their Verse class and @editable values cannot be read until they are loaded.';

function markdown(brief) {
  const L = [];
  L.push(`# Project brief: ${brief.project}`);
  L.push('');
  L.push(`Generated ${brief.generated_at} by verse_graph_bootstrap. ${CAVEAT}`);
  L.push('');
  const s = brief.stats;
  L.push(`Files ${s.files}, declarations ${s.declarations}, edges ${s.edges} (resolved ${s.edges_by_resolution.resolved}, guessed ${s.edges_by_resolution.guessed}, ambiguous ${s.edges_by_resolution.ambiguous}, unknown ${s.edges_by_resolution.unknown}).`);
  L.push('');
  L.push('## Verse modules');
  for (const m of brief.modules) L.push(`- ${m.module}: ${m.files} file(s), ${m.functions} function(s)${m.types.length ? '; types ' + m.types.join(', ') : ''}`);
  L.push('');
  L.push('## Verse devices (creative_device subclasses)');
  for (const d of brief.verse_devices) {
    L.push(`- ${d.class} (${d.file}:${d.line})`);
    if (d.editables.length) L.push(`  - @editable: ${d.editables.map((e) => `${e.name}:${e.type}`).join(', ')}`);
    if (d.subscriptions.length) L.push(`  - subscribes: ${d.subscriptions.map((x) => `${x.event || '?'} -> ${x.handler} [${x.resolution}]`).join(', ')}`);
  }
  L.push('');
  L.push('## Level (editor relay)');
  if (!brief.editor.available) L.push(`- Not read: ${brief.editor.reason}`);
  else {
    const ed = brief.editor;
    const placed = ed.verse_device_count ?? (ed.verse_devices || []).length;
    L.push(`- Level ${ed.level || '?'}; ${ed.actor_count} loaded actors; ${placed} placed Verse device(s).`);
    const classes = Object.entries(ed.verse_device_classes || {});
    if (classes.length) {
      L.push(`- placed Verse classes: ${classes.map(([k, n]) => `${k} x${n}${(ed.classes_not_in_graph || []).includes(k) ? ' (not in this graph)' : ''}`).join(', ')}`);
    }
    const rows = ed.verse_devices || [];
    for (const v of rows.slice(0, MARKDOWN_DEVICE_ROWS)) L.push(`- placed ${v.class} "${v.label}": ${JSON.stringify(v.editables)}`);
    if (rows.length > MARKDOWN_DEVICE_ROWS) L.push(`- ... ${rows.length - MARKDOWN_DEVICE_ROWS} more placed device row(s) in the .brief.json.`);
    if (ed.verse_devices_truncated) L.push(`- device rows truncated at ${rows.length}; class counts above are complete for loaded actors.`);
    const u = ed.unloaded;
    if (u?.available) {
      L.push(`- unloaded (data layers / cells, not enumerable until loaded): ${u.unloaded_actor_count} actor(s) of ${u.actor_descriptors} descriptors, including ${u.unloaded_verse_device_count} Verse device wrapper(s) whose Verse class and @editables are unknown.`);
    } else if (u) L.push(`- unloaded actors not counted: ${u.reason}`);
    const top = Object.entries(brief.editor.other_actor_classes || {}).slice(0, 15).map(([k, n]) => `${k} x${n}`).join(', ');
    if (top) L.push(`- other actors: ${top}`);
    L.push(`- ${brief.editor.wiring_note}`);
  }
  L.push('');
  L.push('## Audit headline');
  L.push(`- cycles ${brief.audit.cycle_count}, ambiguous edges ${brief.audit.ambiguous_count}, unreachable under policy ${brief.audit.unreachable_under_policy_count} (not "unused").`);
  return L.join('\n') + '\n';
}

/**
 * @param {object} g  loaded graph
 * @param {{ runEditor?: (code:string)=>Promise<any>, includeEditor?: boolean }} opts
 */
export async function bootstrapBrief(g, { runEditor, includeEditor = true, env = process.env } = {}) {
  const devices = entryDevices(g);
  const a = audit(g, { limit: 20 });
  let editor = { available: false, reason: 'includeEditor=false' };
  if (includeEditor && runEditor) {
    const fields = Object.fromEntries(devices.map((d) => [d.class, d.editables.map((e) => e.name)]));
    try {
      const out = await runEditor(buildEditorSurveyPython(fields));
      if (out?.ok && out.result) {
        const known = new Set(devices.map((d) => d.class));
        const placedClasses = Object.keys(out.result.verse_device_classes || {});
        editor = {
          available: true, ...out.result,
          classes_not_in_graph: placedClasses.filter((c) => !known.has(c)),
          unloaded_note: UNLOADED_NOTE,
          wiring_note: 'Epic device-to-device event bindings (Details panel wiring) are not exposed to Python here; they are not in this brief. @editable values are read from the inner Verse instance through DeviceToolset; native device references are resolved through savedActor (bound = target label, null = unbound). Custom Verse references report the instance and its owning actor, not a verified binding.',
        };
      } else editor = { available: false, reason: out?.error || 'editor relay did not answer (UEFN closed or :8765 relay not armed)' };
    } catch (err) {
      editor = { available: false, reason: `editor relay unavailable: ${err.message}` };
    }
  } else if (includeEditor) editor = { available: false, reason: 'no editor relay in this process' };

  const brief = {
    project: g.root.split(/[\\/]/).pop(),
    root: g.root,
    generated_at: new Date().toISOString(),
    indexed_at: g.meta?.indexed_at || null,
    stats: graphStats(g),
    modules: modules(g),
    verse_devices: devices,
    editor,
    audit: {
      cycle_count: a.cycle_count, ambiguous_count: a.ambiguous_count,
      unreachable_under_policy_count: a.unreachable_under_policy_count,
      top_unknown: a.unknown_frontier.slice(0, 10).map((u) => u.name),
    },
    caveat: CAVEAT,
  };
  brief.markdown = markdown(brief);
  const base = dbPathFor(g.root, env);
  await fs.writeFile(base + '.brief.md', brief.markdown);
  await fs.writeFile(base + '.brief.json', JSON.stringify({ ...brief, markdown: undefined }, null, 2));
  brief.saved = { markdown: base + '.brief.md', json: base + '.brief.json' };
  return brief;
}

export async function readCachedBrief(root, env = process.env) {
  const base = dbPathFor(root, env);
  const md = await fs.readFile(base + '.brief.md', 'utf8').catch(() => null);
  const js = await fs.readFile(base + '.brief.json', 'utf8').catch(() => null);
  if (!md || !js) return null;
  return { ...JSON.parse(js), markdown: md, saved: { markdown: base + '.brief.md', json: base + '.brief.json' }, cached: true };
}
