// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Turns parsed files (parser.js) into a symbol graph and answers queries.
// Every edge carries `resolution`:
//   resolved  - found by lexical scope (same class / its project bases / same
//               file or module), or a typed receiver whose type is a project class
//   guessed   - exactly one project declaration has that name, but the parser
//               could not prove it is the one in scope (no import or type check)
//   ambiguous - several project declarations match; all are listed in candidates
//   unknown   - nothing in the indexed project matches (often Epic / Verse API,
//               sometimes a parser miss)
// `origin` is always 'lexical' in this phase. Nothing here is compiler-verified.

import { isTypeKind } from './parser.js';

export const RESOLUTIONS = Object.freeze(['resolved', 'guessed', 'ambiguous', 'unknown']);
const RANK = { resolved: 3, guessed: 2, ambiguous: 1, unknown: 0 };
export const RELATIONS = Object.freeze([
  'contains', 'imports', 'inherits', 'extends_type', 'uses_type', 'calls', 'subscribes', 'awaits', 'emits',
]);
const DEPENDENCY_RELATIONS = new Set(['imports', 'inherits', 'extends_type', 'uses_type', 'calls', 'subscribes', 'awaits', 'emits']);

export const CAVEAT = 'Heuristic lexical graph, not compiler-verified. Edges marked guessed/ambiguous/unknown can be wrong or missing; editor bindings, asset references and reflection are not seen.';

function weakest(a, b) { return RANK[a] <= RANK[b] ? a : b; }

function moduleOfFile(rel) {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

/**
 * @param {Array<ReturnType<import('./parser.js').parseVerse>>} parsed  sorted by file
 */
export function buildGraph(parsed) {
  const nodes = [];
  const byId = new Map();
  const byName = new Map(); // simple name -> node[]
  const edges = [];
  const files = [...parsed].sort((a, b) => a.file.localeCompare(b.file));

  const addNode = (n) => {
    let id = n.id;
    if (byId.has(id)) id = `${n.id}~${n.line}`;
    n.id = id;
    nodes.push(n);
    byId.set(id, n);
    if (n.kind !== 'file' && n.kind !== 'folder') {
      if (!byName.has(n.name)) byName.set(n.name, []);
      byName.get(n.name).push(n);
    }
    return n;
  };

  // Folder modules: Verse treats each folder under the root as a module.
  const folders = new Set();
  for (const f of files) {
    let m = moduleOfFile(f.file);
    while (m) { folders.add(m); m = moduleOfFile(m); }
  }
  for (const folder of [...folders].sort()) {
    addNode({ id: `folder:${folder}`, kind: 'folder', name: folder.split('/').pop(), qualified: folder, file: null, line: null, module: moduleOfFile(folder) });
  }

  const perFile = [];
  for (const f of files) {
    const local = new Map();
    const fileNode = addNode({ id: `file:${f.file}`, kind: 'file', name: f.file.split('/').pop(), qualified: f.file, file: f.file, line: 1, module: moduleOfFile(f.file), parseErrors: f.errors.length });
    local.set(0, fileNode);
    for (const d of f.decls) {
      if (d.local === 0) continue;
      const parent = local.get(d.parent) || fileNode;
      const chain = parent.kind === 'file' ? d.name : `${parent.qualified.split('::').pop()}.${d.name}`;
      const node = addNode({
        id: `${f.file}::${chain}`,
        kind: d.kind,
        name: d.name,
        qualified: `${f.file}::${chain}`,
        file: f.file,
        line: d.line,
        module: moduleOfFile(f.file),
        parent: parent.id,
        specifiers: d.specifiers || [],
        attributes: d.attributes || [],
        signature: signatureOf(d),
        type: d.type || null,
        typeNames: d.typeNames || [],
        params: d.params || [],
        bases: d.bases || [],
        effects: d.effects || [],
        extendsType: d.extends?.type || null,
      });
      local.set(d.local, node);
      edges.push(mkEdge(parent.id, node.id, node.name, 'contains', 'resolved', f.file, d.line));
    }
    perFile.push({ f, local, fileNode });
  }

  const children = new Map();
  for (const n of nodes) {
    if (!n.parent) continue;
    if (!children.has(n.parent)) children.set(n.parent, []);
    children.get(n.parent).push(n);
  }
  const membersOf = (classNode) => children.get(classNode.id) || [];
  const typeNodes = (name) => (byName.get(name) || []).filter((n) => isTypeKind(n.kind));

  // Resolve bases first so member lookup can walk them.
  const baseCache = new Map();
  function projectBases(classNode, seen = new Set()) {
    if (baseCache.has(classNode.id)) return baseCache.get(classNode.id);
    const out = [];
    for (const b of classNode.bases || []) {
      const c = typeNodes(b);
      if (c.length === 1 && !seen.has(c[0].id)) {
        seen.add(c[0].id);
        out.push(c[0], ...projectBases(c[0], seen));
      }
    }
    baseCache.set(classNode.id, out);
    return out;
  }
  function memberLookup(classNode, name) {
    for (const c of [classNode, ...projectBases(classNode)]) {
      const hit = membersOf(c).filter((m) => m.name === name);
      if (hit.length) return hit;
    }
    return [];
  }
  function enclosingType(node) {
    let cur = node;
    while (cur && cur.parent) {
      const p = byId.get(cur.parent);
      if (!p) return null;
      if (isTypeKind(p.kind)) return p;
      cur = p;
    }
    return null;
  }
  function scopeChain(node) {
    const out = [];
    let cur = node;
    while (cur) { out.push(cur); cur = cur.parent ? byId.get(cur.parent) : null; }
    return out;
  }

  const kindOk = (relation, n) => {
    if (relation === 'inherits' || relation === 'uses_type' || relation === 'extends_type') return isTypeKind(n.kind);
    if (relation === 'calls') return n.kind === 'function' || isTypeKind(n.kind) || n.kind === 'field';
    if (relation === 'subscribes') return n.kind === 'function';
    if (relation === 'emits' || relation === 'awaits') return n.kind === 'field';
    return true;
  };

  function resolveName(fromNode, ref, usingsModules) {
    const { relation, name } = ref;
    const all = (byName.get(name) || []).filter((n) => kindOk(relation, n));
    // Receiver handling
    if (ref.receiver && ref.receiver !== 'Self') {
      if (ref.receiver === '?') return pickGlobal(all, true, usingsModules, fromNode);
      // Typed receiver: a parameter or field whose written type is a project type.
      const recvType = receiverType(fromNode, ref.receiver);
      if (recvType) {
        const hit = memberLookup(recvType, name).filter((n) => kindOk(relation, n));
        if (hit.length === 1) return { resolution: 'resolved', target: hit[0], candidates: [] };
        if (hit.length > 1) return { resolution: 'ambiguous', target: null, candidates: hit };
      }
      // Receiver could be a module or type name (Module.Func / type.Member).
      const recvTypes = typeNodes(ref.receiver);
      if (recvTypes.length === 1) {
        const hit = memberLookup(recvTypes[0], name).filter((n) => kindOk(relation, n));
        if (hit.length === 1) return { resolution: 'resolved', target: hit[0], candidates: [] };
      }
      const members = all.filter((n) => n.parent && byId.get(n.parent) && isTypeKind(byId.get(n.parent).kind));
      return pickGlobal(members, true, usingsModules, fromNode);
    }
    // Lexical scope: enclosing types (with project bases), then file, then same module.
    for (const scope of scopeChain(fromNode)) {
      if (isTypeKind(scope.kind) || scope.kind === 'module') {
        const hit = memberLookup(scope, name).filter((n) => kindOk(relation, n));
        if (hit.length === 1) return { resolution: 'resolved', target: hit[0], candidates: [] };
        if (hit.length > 1) return { resolution: 'ambiguous', target: null, candidates: hit };
      }
      if (scope.kind === 'function') {
        if ((scope.params || []).some((p) => p.name === name)) return null; // parameter, not a symbol edge
      }
    }
    const sameFile = all.filter((n) => n.file === fromNode.file && byId.get(n.parent)?.kind === 'file');
    if (sameFile.length === 1) return { resolution: 'resolved', target: sameFile[0], candidates: [] };
    const sameModule = all.filter((n) => n.module === fromNode.module && byId.get(n.parent)?.kind === 'file');
    if (sameModule.length === 1) return { resolution: 'resolved', target: sameModule[0], candidates: [] };
    const topLevel = all.filter((n) => {
      const p = byId.get(n.parent);
      return p && (p.kind === 'file' || p.kind === 'module');
    });
    return pickGlobal(topLevel.length ? topLevel : all, false, usingsModules, fromNode);
  }

  function pickGlobal(cands, member, usingsModules) {
    if (cands.length === 0) return { resolution: 'unknown', target: null, candidates: [] };
    if (cands.length === 1) return { resolution: 'guessed', target: cands[0], candidates: [] };
    // Prefer candidates in an imported module; still only a guess.
    const imported = cands.filter((n) => usingsModules.some((u) => {
      if (!n.module) return false;
      const tail = u.replace(/^\/+/, '').split('/').pop();
      return u === n.module || u.endsWith('/' + n.module) || tail === n.module.split('/').pop();
    }));
    if (imported.length === 1) return { resolution: 'guessed', target: imported[0], candidates: cands };
    void member;
    return { resolution: 'ambiguous', target: null, candidates: cands };
  }

  function receiverType(fromNode, recv) {
    for (const scope of scopeChain(fromNode)) {
      if (scope.kind === 'function') {
        const p = (scope.params || []).find((x) => x.name === recv);
        if (p && p.typeNames.length) {
          const t = typeNodes(p.typeNames[0]);
          if (t.length === 1) return t[0];
          return null;
        }
        if (scope.extendsType && recv === scope.extendsType) return null;
      }
      if (isTypeKind(scope.kind)) {
        const f = memberLookup(scope, recv).find((m) => m.kind === 'field');
        if (f && f.typeNames.length) {
          const t = typeNodes(f.typeNames[0]);
          if (t.length === 1) return t[0];
          return null;
        }
      }
    }
    return null;
  }

  const seen = new Map();
  function pushEdge(e) {
    const key = `${e.src}|${e.dst || ''}|${e.dst_name}|${e.relation}`;
    const prev = seen.get(key);
    if (prev) { prev.count++; return; }
    seen.set(key, e);
    edges.push(e);
  }

  for (const { f, local, fileNode } of perFile) {
    const usingsModules = f.usings.map((u) => u.path);
    for (const u of f.usings) {
      const tail = u.path.replace(/^\/+/, '').split('/').pop();
      const folderHit = [...folders].filter((m) => m === tail || m.endsWith('/' + tail));
      const modHit = (byName.get(tail) || []).filter((n) => n.kind === 'module');
      const hits = [...folderHit.map((m) => byId.get(`folder:${m}`)), ...modHit];
      const external = /^\/(Fortnite\.com|Verse\.org|UnrealEngine\.com)\//.test(u.path) || /^\/(Fortnite\.com|Verse\.org|UnrealEngine\.com)$/.test(u.path);
      const res = external ? 'unknown' : hits.length === 1 ? 'guessed' : hits.length > 1 ? 'ambiguous' : 'unknown';
      pushEdge(mkEdge(fileNode.id, hits.length === 1 && !external ? hits[0].id : null, u.path, 'imports', res, f.file, u.line, hits.length > 1 ? hits.map((h) => h.id) : [], external ? 'external module (Epic / Verse API)' : undefined));
    }
    for (const d of f.decls) {
      const from = local.get(d.local);
      if (!from) continue;
      for (const b of d.bases || []) {
        const r = resolveName(from, { relation: 'inherits', name: b }, usingsModules) || { resolution: 'unknown', target: null, candidates: [] };
        pushEdge(mkEdge(from.id, r.target?.id || null, b, 'inherits', r.resolution, f.file, d.line, r.candidates.map((c) => c.id)));
      }
      for (const ref of d.refs) {
        const r = resolveName(from, ref, usingsModules);
        if (!r) continue;
        if (r.target && r.target.id === from.id && ref.relation !== 'calls') continue;
        const e = mkEdge(from.id, r.target?.id || null, ref.name, ref.relation, r.resolution, f.file, ref.line, r.candidates.map((c) => c.id));
        if (ref.event) e.event = ref.event;
        if (ref.receiver) e.receiver = ref.receiver;
        pushEdge(e);
      }
    }
  }

  return finalize({ nodes, edges });
}

function signatureOf(d) {
  const spec = (d.specifiers || []).map((s) => `<${s}>`).join('');
  if (d.kind === 'function') {
    const params = (d.params || []).map((p) => `${p.name}:${p.type}`).join(', ');
    const eff = (d.effects || []).map((s) => `<${s}>`).join('');
    const ext = d.extends ? `(${d.extends.receiverName}:${d.extends.type}).` : '';
    return `${ext}${d.name}${spec}(${params})${eff}${d.returnType ? ':' + d.returnType : ''}`;
  }
  if (d.kind === 'field') return `${d.mutable ? 'var ' : ''}${d.name}${spec}:${d.type || '(inferred)'}`;
  if (d.kind === 'enum_value') return d.name;
  return `${d.name}${spec} := ${d.kind}${d.bases?.length ? '(' + d.bases.join(', ') + ')' : ''}`;
}

function mkEdge(src, dst, dstName, relation, resolution, file, line, candidates = [], note) {
  const e = { src, dst, dst_name: dstName, relation, resolution, origin: 'lexical', file, line, count: 1 };
  if (candidates && candidates.length) e.candidates = candidates;
  if (note) e.note = note;
  return e;
}

export function finalize(graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map();
  const inc = new Map();
  for (const e of graph.edges) {
    if (!out.has(e.src)) out.set(e.src, []);
    out.get(e.src).push(e);
    const targets = e.dst ? [e.dst] : (e.resolution === 'ambiguous' ? e.candidates || [] : []);
    for (const t of targets) {
      if (!inc.has(t)) inc.set(t, []);
      inc.get(t).push(e);
    }
  }
  return { ...graph, byId, out, inc };
}

export function graphStats(g) {
  const byRes = Object.fromEntries(RESOLUTIONS.map((r) => [r, 0]));
  const byRel = {};
  for (const e of g.edges) {
    if (e.relation === 'contains') continue;
    byRes[e.resolution]++;
    byRel[e.relation] = (byRel[e.relation] || 0) + 1;
  }
  const byKind = {};
  for (const n of g.nodes) byKind[n.kind] = (byKind[n.kind] || 0) + 1;
  const total = Object.values(byRes).reduce((a, b) => a + b, 0);
  return {
    files: byKind.file || 0,
    declarations: g.nodes.filter((n) => !['file', 'folder'].includes(n.kind)).length,
    nodes_by_kind: byKind,
    edges: total,
    edges_by_resolution: byRes,
    edges_by_relation: byRel,
    resolved_share: total ? Math.round((byRes.resolved / total) * 1000) / 1000 : null,
    parse_warnings: g.nodes.reduce((a, n) => a + (n.parseErrors || 0), 0),
  };
}

// ---------------------------------------------------------------- queries

function brief(n) {
  if (!n) return null;
  return { id: n.id, kind: n.kind, name: n.name, file: n.file, line: n.line, signature: n.signature || null, module: n.module };
}

export function search(g, { query = '', kind, file, limit = 50 } = {}) {
  const q = String(query).toLowerCase();
  const hits = g.nodes.filter((n) => n.kind !== 'folder'
    && (!kind || n.kind === kind)
    && (!file || (n.file || '').toLowerCase().includes(String(file).toLowerCase()))
    && (!q || n.name.toLowerCase().includes(q) || (n.qualified || '').toLowerCase().includes(q)));
  hits.sort((a, b) => score(b, q) - score(a, q) || a.id.localeCompare(b.id));
  return { total: hits.length, results: hits.slice(0, limit).map(brief), truncated: hits.length > limit };
}
function score(n, q) { const l = n.name.toLowerCase(); return l === q ? 3 : l.startsWith(q) ? 2 : 1; }

export function findNode(g, ref) {
  if (!ref) return { node: null, candidates: [] };
  if (g.byId.has(ref)) return { node: g.byId.get(ref), candidates: [] };
  const exact = g.nodes.filter((n) => n.name === ref || n.qualified === ref || n.qualified?.endsWith('::' + ref));
  if (exact.length === 1) return { node: exact[0], candidates: [] };
  return { node: null, candidates: exact.map(brief) };
}

function edgeView(g, e) {
  return {
    src: e.src, dst: e.dst, dst_name: e.dst_name, relation: e.relation, resolution: e.resolution,
    origin: e.origin, file: e.file, line: e.line, count: e.count,
    ...(e.candidates ? { candidates: e.candidates } : {}),
    ...(e.event ? { event: e.event } : {}),
    ...(e.note ? { note: e.note } : {}),
  };
}

export function symbol(g, ref, { edgeLimit = 200 } = {}) {
  const { node, candidates } = findNode(g, ref);
  if (!node) return { ok: false, error: candidates.length ? 'ambiguous symbol name; pass an id' : `no symbol ${ref}`, candidates };
  const outgoing = (g.out.get(node.id) || []).filter((e) => e.relation !== 'contains');
  const incoming = (g.inc.get(node.id) || []).filter((e) => e.relation !== 'contains');
  const members = (g.out.get(node.id) || []).filter((e) => e.relation === 'contains').map((e) => brief(g.byId.get(e.dst)));
  return {
    ok: true,
    symbol: { ...brief(node), specifiers: node.specifiers, attributes: node.attributes, parent: node.parent || null },
    members,
    outgoing: outgoing.slice(0, edgeLimit).map((e) => edgeView(g, e)),
    incoming: incoming.slice(0, edgeLimit).map((e) => edgeView(g, e)),
    truncated: outgoing.length > edgeLimit || incoming.length > edgeLimit,
  };
}

function passes(e, relations, minResolution) {
  if (relations && relations.length && !relations.includes(e.relation)) return false;
  if (minResolution && RANK[e.resolution] < RANK[minResolution]) return false;
  return true;
}

export function traverse(g, { seeds = [], direction = 'out', relations, depth = 2, nodeBudget = 300, minResolution } = {}) {
  const start = [];
  const missing = [];
  for (const s of seeds) { const { node } = findNode(g, s); if (node) start.push(node.id); else missing.push(s); }
  const visited = new Map(start.map((id) => [id, 0]));
  const outEdges = [];
  const frontier = [];
  const unknown = [];
  let queue = [...start];
  let truncated = false;
  for (let d = 0; d < depth && queue.length; d++) {
    const next = [];
    for (const id of queue) {
      const lists = [];
      if (direction === 'out' || direction === 'both') lists.push(...(g.out.get(id) || []).map((e) => [e, e.dst ? [e.dst] : e.candidates || []]));
      if (direction === 'in' || direction === 'both') lists.push(...(g.inc.get(id) || []).map((e) => [e, [e.src]]));
      for (const [e, targets] of lists) {
        if (!passes(e, relations, minResolution)) continue;
        if (!targets.length) { unknown.push(edgeView(g, e)); continue; }
        outEdges.push(edgeView(g, e));
        for (const t of targets) {
          if (visited.has(t)) continue;
          if (visited.size >= nodeBudget) { truncated = true; frontier.push(t); continue; }
          visited.set(t, d + 1);
          next.push(t);
        }
      }
    }
    queue = next;
  }
  if (queue.length) frontier.push(...queue.filter(() => false));
  const keep = new Set(visited.keys());
  const edges = dedupe(outEdges).filter((e) => keep.has(e.src) && (keep.has(e.dst) || (e.candidates || []).some((c) => keep.has(c))));
  return {
    nodes: [...visited.entries()].map(([id, dd]) => ({ ...brief(g.byId.get(id)), depth: dd })),
    edges,
    unknown_frontier: dedupe(unknown).slice(0, 100),
    truncated,
    truncation_frontier: [...new Set(frontier)].slice(0, 100),
    missing_seeds: missing,
  };
}

function dedupe(list) {
  const s = new Set();
  return list.filter((e) => { const k = `${e.src}|${e.dst}|${e.dst_name}|${e.relation}`; if (s.has(k)) return false; s.add(k); return true; });
}

/** Shortest evidence path from A to B, preferring stronger edges (Dijkstra on weakness). */
export function explain(g, from, to, { relations, maxPaths = 3 } = {}) {
  const a = findNode(g, from); const b = findNode(g, to);
  if (!a.node || !b.node) return { ok: false, error: 'from/to not found or ambiguous', from_candidates: a.candidates, to_candidates: b.candidates };
  const cost = { resolved: 1, guessed: 3, ambiguous: 8, unknown: 1000 };
  const dist = new Map([[a.node.id, 0]]);
  const prev = new Map();
  const pq = [[0, a.node.id]];
  while (pq.length) {
    pq.sort((x, y) => x[0] - y[0]);
    const [dcur, id] = pq.shift();
    if (id === b.node.id) break;
    if (dcur > (dist.get(id) ?? Infinity)) continue;
    for (const e of g.out.get(id) || []) {
      if (relations && relations.length && !relations.includes(e.relation)) continue;
      const targets = e.dst ? [e.dst] : e.candidates || [];
      for (const t of targets) {
        const nd = dcur + cost[e.resolution];
        if (nd < (dist.get(t) ?? Infinity)) { dist.set(t, nd); prev.set(t, { e, from: id }); pq.push([nd, t]); }
      }
    }
  }
  if (!prev.has(b.node.id) && a.node.id !== b.node.id) {
    return { ok: true, found: false, from: brief(a.node), to: brief(b.node), note: 'No path in the indexed graph. That does not prove independence: unknown edges, editor bindings and reflection are not followed.' };
  }
  const path = [];
  let cur = b.node.id;
  let weakestRes = 'resolved';
  while (cur !== a.node.id) {
    const p = prev.get(cur);
    path.unshift({ ...edgeView(g, p.e), via: p.e.dst ? undefined : cur });
    weakestRes = weakest(weakestRes, p.e.resolution);
    cur = p.from;
  }
  void maxPaths;
  return { ok: true, found: true, from: brief(a.node), to: brief(b.node), path, hops: path.length, weakest_link: weakestRes, nodes: [...new Set([a.node.id, ...path.map((p) => p.dst || p.via)])].map((id) => brief(g.byId.get(id))) };
}

/** Reverse dependencies, split by kind of effect. */
export function impact(g, ref, { depth = 3, nodeBudget = 500 } = {}) {
  const { node, candidates } = findNode(g, ref);
  if (!node) return { ok: false, error: `no single symbol ${ref}`, candidates };
  // Include members: changing a class affects users of its members.
  const targets = new Set([node.id]);
  for (const e of g.out.get(node.id) || []) if (e.relation === 'contains') targets.add(e.dst);
  const groups = { code: [], listeners: [], bindings: [], inheritance: [] };
  const seen = new Set(targets);
  let queue = [...targets];
  let truncated = false;
  for (let d = 1; d <= depth && queue.length; d++) {
    const next = [];
    for (const id of queue) {
      for (const e of g.inc.get(id) || []) {
        if (e.relation === 'contains' || e.relation === 'imports') continue;
        const src = g.byId.get(e.src);
        const row = { ...brief(src), depth: d, via: e.relation, resolution: e.resolution, edge_target: g.byId.get(id)?.name, line: e.line };
        if (e.relation === 'subscribes' || e.relation === 'awaits' || e.relation === 'emits') groups.listeners.push(row);
        else if (e.relation === 'inherits' || e.relation === 'extends_type') groups.inheritance.push(row);
        else if (src?.kind === 'field' && (src.attributes || []).includes('editable')) groups.bindings.push(row);
        else groups.code.push(row);
        if (!seen.has(e.src)) {
          if (seen.size >= nodeBudget) { truncated = true; continue; }
          seen.add(e.src); next.push(e.src);
          // walk up to the owning declaration so callers of the caller are found
          const parent = src?.parent && g.byId.get(src.parent);
          if (parent && parent.kind !== 'file' && !seen.has(parent.id)) { seen.add(parent.id); next.push(parent.id); }
        }
      }
    }
    queue = next;
  }
  for (const k of Object.keys(groups)) groups[k] = dedupeRows(groups[k]);
  return {
    ok: true,
    symbol: brief(node),
    ...groups,
    totals: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])),
    truncated,
    not_seen: 'Editor-placed instances and their @editable values, Blueprint/device event bindings, and asset references are not in this graph. Use verse_graph_bootstrap with the editor relay, or inspect_verse_editable_reference, before trusting an empty impact.',
  };
}
function dedupeRows(rows) {
  const s = new Set();
  return rows.filter((r) => { const k = `${r.id}|${r.via}|${r.edge_target}`; if (s.has(k)) return false; s.add(k); return true; });
}

// ---------------------------------------------------------------- audit

function globToRe(glob) {
  const esc = String(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '.').replace(/\u0000/g, '.*');
  return new RegExp(`^${esc}$`);
}
function matchAny(globs, value) { return (globs || []).some((gl) => globToRe(gl).test(value || '')); }

function tarjan(ids, adj) {
  let index = 0; const st = []; const on = new Set(); const idx = new Map(); const low = new Map(); const out = [];
  const strong = (v) => {
    idx.set(v, index); low.set(v, index); index++; st.push(v); on.add(v);
    for (const w of adj.get(v) || []) {
      if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const comp = []; let w;
      do { w = st.pop(); on.delete(w); comp.push(w); } while (w !== v);
      if (comp.length > 1 || (adj.get(v) || new Set()).has(v)) out.push(comp.sort());
    }
  };
  for (const v of ids) if (!idx.has(v)) strong(v);
  return out;
}

function cyclePath(comp, adj) {
  const set = new Set(comp);
  const startN = comp[0];
  const prev = new Map([[startN, null]]);
  const q = [startN];
  while (q.length) {
    const v = q.shift();
    for (const w of adj.get(v) || []) {
      if (!set.has(w)) continue;
      if (w === startN) { const p = [v]; let c = v; while (prev.get(c)) { c = prev.get(c); p.unshift(c); } return [...p, startN]; }
      if (!prev.has(w)) { prev.set(w, v); q.push(w); }
    }
  }
  return comp;
}

/** Owner key at a level: 'file' | 'folder' | 'type'. */
function ownerAt(g, node, level) {
  if (!node) return null;
  if (level === 'file') return node.file ? `file:${node.file}` : null;
  if (level === 'folder') return node.file ? (node.module || '(root)') : null;
  let cur = node;
  let top = null;
  while (cur) { if (isTypeKind(cur.kind) || cur.kind === 'module') top = cur; cur = cur.parent ? g.byId.get(cur.parent) : null; }
  return top ? top.id : null;
}

export function audit(g, { policy = {}, includeAmbiguous = false, limit = 100 } = {}) {
  const levels = ['folder', 'file', 'type'];
  const cycles = [];
  for (const level of levels) {
    const adj = new Map();
    const res = new Map();
    for (const e of g.edges) {
      if (!DEPENDENCY_RELATIONS.has(e.relation) || e.relation === 'imports') continue;
      if (e.resolution === 'unknown') continue;
      if (e.resolution === 'ambiguous' && !includeAmbiguous) continue;
      const targets = e.dst ? [e.dst] : e.candidates || [];
      const a = ownerAt(g, g.byId.get(e.src), level);
      for (const t of targets) {
        const b = ownerAt(g, g.byId.get(t), level);
        if (!a || !b || a === b) continue;
        if (!adj.has(a)) adj.set(a, new Set());
        adj.get(a).add(b);
        const k = `${a}|${b}`;
        res.set(k, weakest(res.get(k) || 'resolved', e.resolution));
      }
    }
    for (const comp of tarjan([...adj.keys()].sort(), adj)) {
      const path = cyclePath(comp, adj);
      let w = 'resolved';
      for (let i = 0; i + 1 < path.length; i++) w = weakest(w, res.get(`${path[i]}|${path[i + 1]}`) || 'resolved');
      cycles.push({ level, members: comp, path, weakest_link: w });
    }
  }

  // Rule violations
  const violations = [];
  const layers = policy.layers || [];
  const layerOf = (file) => layers.findIndex((L) => matchAny(L.paths || L, file));
  const forbids = policy.forbid || [];
  for (const e of g.edges) {
    if (!DEPENDENCY_RELATIONS.has(e.relation) || e.relation === 'imports') continue;
    if (e.resolution === 'unknown') continue;
    const src = g.byId.get(e.src);
    for (const t of e.dst ? [e.dst] : e.candidates || []) {
      const dst = g.byId.get(t);
      if (!src?.file || !dst?.file || src.file === dst.file) continue;
      for (const rule of forbids) {
        if (matchAny([rule.from], src.file) && matchAny([rule.to], dst.file)) {
          violations.push({ rule: rule.name || `forbid ${rule.from} -> ${rule.to}`, from: brief(src), to: brief(dst), relation: e.relation, resolution: e.resolution, line: e.line });
        }
      }
      if (layers.length) {
        const ls = layerOf(src.file); const ld = layerOf(dst.file);
        if (ls >= 0 && ld >= 0 && ld > ls) {
          violations.push({ rule: `layer ${layers[ls].name || ls} must not depend on higher layer ${layers[ld].name || ld}`, from: brief(src), to: brief(dst), relation: e.relation, resolution: e.resolution, line: e.line });
        }
      }
    }
  }

  // Reachability under policy. Roots: creative_device subclasses (placed by the
  // editor), policy.roots name globs, and <public> declarations unless
  // policy.publicIsRoot === false. Every edge strength counts (ambiguous edges
  // reach all candidates) so the report errs toward "reachable".
  const rootNames = policy.roots || [];
  const publicIsRoot = policy.publicIsRoot !== false;
  const deviceBases = new Set(policy.entryBases || ['creative_device']);
  const roots = new Set();
  const inheritsDevice = (n, seen = new Set()) => {
    if (!n || seen.has(n.id)) return false; seen.add(n.id);
    if ((n.bases || []).some((b) => deviceBases.has(b))) return true;
    for (const e of g.out.get(n.id) || []) if (e.relation === 'inherits' && e.dst && inheritsDevice(g.byId.get(e.dst), seen)) return true;
    return false;
  };
  for (const n of g.nodes) {
    if (n.kind === 'file' || n.kind === 'folder') continue;
    if (n.kind === 'class' && inheritsDevice(n)) roots.add(n.id);
    if (matchAny(rootNames, n.name) || matchAny(rootNames, n.qualified)) roots.add(n.id);
    if (publicIsRoot && (n.specifiers || []).includes('public')) roots.add(n.id);
    if ((n.specifiers || []).includes('override')) roots.add(n.id);
  }
  const reach = new Set(roots);
  const q = [...roots];
  while (q.length) {
    const id = q.shift();
    const n = g.byId.get(id);
    if (!n || n.kind === 'file' || n.kind === 'folder') continue;
    for (const e of g.out.get(id) || []) {
      for (const t of e.dst ? [e.dst] : e.candidates || []) if (!reach.has(t)) { reach.add(t); q.push(t); }
    }
    // a reachable member keeps its owning type alive (not its file)
    const owner = n.parent && g.byId.get(n.parent);
    if (owner && owner.kind !== 'file' && !reach.has(owner.id)) { reach.add(owner.id); q.push(owner.id); }
  }
  const unreachable = g.nodes
    .filter((n) => !['file', 'folder', 'enum_value'].includes(n.kind) && !reach.has(n.id))
    .filter((n) => !(n.parent && !reach.has(n.parent) && g.byId.get(n.parent)?.kind !== 'file'))
    .map((n) => ({ ...brief(n), status: 'unreachable_under_policy' }));

  const ambiguous = g.edges.filter((e) => e.resolution === 'ambiguous').map((e) => ({ from: e.src, name: e.dst_name, relation: e.relation, candidates: e.candidates || [], file: e.file, line: e.line }));
  const unknownByName = new Map();
  for (const e of g.edges) {
    if (e.resolution !== 'unknown' || e.relation === 'imports') continue;
    const r = unknownByName.get(e.dst_name) || { name: e.dst_name, relations: new Set(), count: 0, example: `${e.file}:${e.line}` };
    r.relations.add(e.relation); r.count += e.count; unknownByName.set(e.dst_name, r);
  }
  const unknownFrontier = [...unknownByName.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).map((r) => ({ ...r, relations: [...r.relations].sort() }));

  return {
    stats: graphStats(g),
    cycles: cycles.slice(0, limit),
    cycle_count: cycles.length,
    rule_violations: violations.slice(0, limit),
    rule_violation_count: violations.length,
    policy_used: { roots: rootNames, entryBases: [...deviceBases], publicIsRoot, layers: layers.length, forbid: forbids.length, includeAmbiguous },
    unreachable_under_policy: unreachable.slice(0, limit),
    unreachable_under_policy_count: unreachable.length,
    unreachable_note: 'Unreachable under policy means no indexed edge reaches it from the policy roots. It is NOT "unused": editor placement, @editable bindings, reflection, other projects and parser misses can all reach it. Check before deleting anything.',
    ambiguous: ambiguous.slice(0, limit),
    ambiguous_count: ambiguous.length,
    unknown_frontier: unknownFrontier.slice(0, limit),
    unknown_frontier_count: unknownFrontier.length,
    caveat: CAVEAT,
  };
}
