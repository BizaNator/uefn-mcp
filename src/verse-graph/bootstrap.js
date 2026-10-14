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

/** Editor relay script: placed actors, Verse device @editable values. Read-only. */
export function buildEditorSurveyPython(deviceFields, { maxActors = 3000 } = {}) {
  return `
import unreal, json
_fields = json.loads(${JSON.stringify(JSON.stringify(deviceFields))})
_actors = unreal.EditorLevelLibrary.get_all_level_actors()
_counts = {}
_verse = []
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
for _a in list(_actors)[:${Number(maxActors) || 3000}]:
    _c = _a.get_class()
    _cn = _c.get_name()
    _cp = _c.get_path_name()
    if "/_Verse" in _cp or _cn in _fields:
        _row = {"label": _a.get_actor_label(), "class": _cn, "class_path": _cp}
        _vals = {}
        for _f in _fields.get(_cn, []):
            try:
                _vals[_f] = _fmt(_a.get_editor_property(_f))
            except Exception as ex:
                _vals[_f] = {"unread": str(ex)[:80]}
        _row["editables"] = _vals
        _verse.append(_row)
    else:
        _counts[_cn] = _counts.get(_cn, 0) + 1
_w = unreal.EditorLevelLibrary.get_editor_world()
RESULT = {
    "level": _w.get_path_name() if _w else None,
    "actor_count": len(_actors),
    "verse_devices": _verse,
    "other_actor_classes": dict(sorted(_counts.items(), key=lambda kv: -kv[1])[:60]),
}
`;
}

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
    L.push(`- Level ${brief.editor.level || '?'}; ${brief.editor.actor_count} actors.`);
    for (const v of brief.editor.verse_devices) L.push(`- placed ${v.class} "${v.label}": ${JSON.stringify(v.editables)}`);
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
        editor = {
          available: true, ...out.result,
          wiring_note: 'Epic device-to-device event bindings (Details panel wiring) are not exposed to Python here; they are not in this brief. @editable values above are read back with get_editor_property and can be missing for nested or struct fields.',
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
