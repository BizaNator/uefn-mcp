// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// MCP registration for the `graph` toolset (off by default; enable_toolset('graph')).
// Local only: parses Verse on this machine, stores SQLite next to the digest DB,
// uploads nothing. Playbook: get_skill('verse-dependency-audit').

import { z } from 'zod';
import { promises as fs } from 'fs';
import { join } from 'path';
import { indexProject, loadGraph, defaultRoot, readSymbolSource } from './store.js';
import { search, symbol, traverse, explain, impact, audit, findNode, graphStats, RELATIONS, RESOLUTIONS, CAVEAT } from './graph.js';
import { bootstrapBrief, readCachedBrief } from './bootstrap.js';
import { PANEL_URI, PANEL_MIME, PANEL_HTML, panelToolMeta, panelResourceMeta, panelText } from './panel.js';

export const GRAPH_TOOLS = Object.freeze([
  'verse_graph_index',
  'verse_graph_search',
  'verse_graph_symbol',
  'verse_graph_traverse',
  'verse_graph_explain',
  'verse_graph_impact',
  'verse_graph_audit',
  'verse_graph_bootstrap',
  'verse_graph_open_panel',
]);

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const rootArg = z.string().optional().describe('Folder to index (island folder, its Content, or a Plugins/<name>/Content folder). Default: UEFN_PROJECT_PATH.');

function ok(obj) { return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], structuredContent: obj }; }
function fail(msg, extra = {}) { const o = { ok: false, error: msg, ...extra }; return { content: [{ type: 'text', text: JSON.stringify(o, null, 2) }], structuredContent: o, isError: true }; }

async function graphFor(root) {
  const r = root || defaultRoot();
  if (!r) throw new Error('No project root. Pass root or set UEFN_PROJECT_PATH, then call verse_graph_index.');
  let g = await loadGraph({ root: r });
  if (!g) { await indexProject({ root: r }); g = await loadGraph({ root: r }); }
  return g;
}

async function policyFor(g, policy, policyPath) {
  if (policy && typeof policy === 'object') return policy;
  const p = policyPath || join(g.root, 'verse-graph.policy.json');
  try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return {}; }
}

export const RESPONSE_DEVICE_ROWS = 100;

/** Keep the MCP response small on big maps; the saved brief keeps every row. */
export function capDeviceRows(brief, max = RESPONSE_DEVICE_ROWS) {
  const rows = brief?.editor?.verse_devices;
  const limit = Number.isInteger(max) ? max : RESPONSE_DEVICE_ROWS;
  if (!Array.isArray(rows) || rows.length <= limit) return brief;
  return {
    ...brief,
    editor: {
      ...brief.editor,
      verse_devices: rows.slice(0, limit),
      verse_devices_in_response: limit,
      verse_devices_note: `${rows.length - limit} more placed device row(s) are in ${brief.saved?.json || 'the saved .brief.json'}; raise max_device_rows to return them.`,
    },
  };
}

function wrap(fn) {
  return async (args) => {
    try { return await fn(args || {}); } catch (err) { return fail(err.message); }
  };
}

/**
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {{ runEditor?: (code:string)=>Promise<any> }} deps
 */
export function registerVerseGraphTools(server, { runEditor } = {}) {
  server.registerResource('verse-graph-panel', PANEL_URI, {
    title: 'Verse graph', description: 'Graph and dependency-audit panel for verse_graph_* results.', mimeType: PANEL_MIME, _meta: panelResourceMeta(),
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: PANEL_MIME, text: PANEL_HTML, _meta: panelResourceMeta() }] }));

  server.registerTool('verse_graph_index', {
    description: `CLIENT (graph toolset): parse this project's .verse files on this PC and build or refresh the local SQLite symbol graph next to the digest DB (%LOCALAPPDATA%/uefn-mcp/verse-graph). Content-hash incremental. Skips *.digest.verse, Intermediate/Saved, symlinks, files over 2 MB. Uploads nothing. ${CAVEAT} Playbook: get_skill('verse-dependency-audit').`,
    inputSchema: { root: rootArg, force: z.boolean().optional().describe('Reparse every file even if unchanged') },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, wrap(async ({ root, force }) => ok(await indexProject({ root, force }))));

  server.registerTool('verse_graph_search', {
    description: 'CLIENT (graph toolset): find project Verse declarations by name substring, kind (class, struct, interface, enum, module, function, field, enum_value, file) or file. Indexes first if needed. Project code only: Epic API lives in search_digest / get_symbol.',
    inputSchema: { query: z.string().describe('Name substring (case-insensitive)'), kind: z.string().optional(), file: z.string().optional(), limit: z.number().int().min(1).max(500).optional(), root: rootArg },
    annotations: READ,
  }, wrap(async ({ query, kind, file, limit, root }) => { const g = await graphFor(root); return ok({ ok: true, ...search(g, { query, kind, file, limit }), caveat: CAVEAT }); }));

  server.registerTool('verse_graph_symbol', {
    description: 'CLIENT (graph toolset): one symbol (id or unique name) with location, signature, members, and incoming/outgoing edges, each labelled resolved/guessed/ambiguous/unknown. Source text is returned only when include_source=true (use when the user opens a symbol).',
    inputSchema: { symbol: z.string(), include_source: z.boolean().optional(), root: rootArg },
    annotations: READ,
  }, wrap(async ({ symbol: ref, include_source, root }) => {
    const g = await graphFor(root);
    const r = symbol(g, ref);
    if (!r.ok) return fail(r.error, { candidates: r.candidates });
    if (include_source) r.source = await readSymbolSource(g, findNode(g, ref).node);
    return ok(r);
  }));

  server.registerTool('verse_graph_traverse', {
    description: 'CLIENT (graph toolset): subgraph around seed symbols. direction out (what it depends on), in (who depends on it) or both; filter relations and minimum resolution; depth and node_budget bound the result. Returns nodes, edges, the unknown frontier, and the truncation frontier when the budget is hit.',
    inputSchema: {
      seeds: z.array(z.string()).min(1), direction: z.enum(['out', 'in', 'both']).optional(),
      relations: z.array(z.enum(RELATIONS)).optional(), min_resolution: z.enum(RESOLUTIONS).optional(),
      depth: z.number().int().min(1).max(8).optional(), node_budget: z.number().int().min(1).max(2000).optional(), root: rootArg,
    },
    annotations: READ,
  }, wrap(async ({ seeds, direction, relations, min_resolution, depth, node_budget, root }) => {
    const g = await graphFor(root);
    return ok({ ok: true, ...traverse(g, { seeds, direction, relations, minResolution: min_resolution, depth, nodeBudget: node_budget }), caveat: CAVEAT });
  }));

  server.registerTool('verse_graph_explain', {
    description: 'CLIENT (graph toolset): evidence path for "why does A depend on B": the strongest path (resolved edges preferred over guessed over ambiguous) with each hop\'s resolution and the weakest link. No path does not prove independence.',
    inputSchema: { from: z.string(), to: z.string(), relations: z.array(z.enum(RELATIONS)).optional(), root: rootArg },
    annotations: READ,
  }, wrap(async ({ from, to, relations, root }) => { const g = await graphFor(root); return ok({ ...explain(g, from, to, { relations }), caveat: CAVEAT }); }));

  server.registerTool('verse_graph_impact', {
    description: 'CLIENT (graph toolset): reverse dependencies of a symbol (and its members), split into code, listeners (subscribe/await/signal), @editable bindings in Verse, and inheritance. Editor-placed values and device wiring are not included.',
    inputSchema: { symbol: z.string(), depth: z.number().int().min(1).max(8).optional(), root: rootArg },
    annotations: READ,
  }, wrap(async ({ symbol: ref, depth, root }) => { const g = await graphFor(root); const r = impact(g, ref, { depth }); return r.ok ? ok({ ...r, caveat: CAVEAT }) : fail(r.error, { candidates: r.candidates }); }));

  server.registerTool('verse_graph_audit', {
    description: 'CLIENT (graph toolset): dependency audit: cycles (folder, file and type level, with exact paths and weakest link), rule violations from a policy (verse-graph.policy.json in the root, or policy: {layers, forbid, roots, entryBases, publicIsRoot}), declarations unreachable under policy (never reported as "unused"), ambiguous references and the unknown frontier.',
    inputSchema: {
      policy: z.object({
        layers: z.array(z.object({ name: z.string().optional(), paths: z.array(z.string()) })).optional(),
        forbid: z.array(z.object({ name: z.string().optional(), from: z.string(), to: z.string() })).optional(),
        roots: z.array(z.string()).optional(), entryBases: z.array(z.string()).optional(), publicIsRoot: z.boolean().optional(),
      }).optional(),
      policy_path: z.string().optional(), include_ambiguous: z.boolean().optional().describe('Also follow ambiguous edges when looking for cycles'),
      limit: z.number().int().min(1).max(1000).optional(), root: rootArg,
    },
    annotations: READ,
  }, wrap(async ({ policy, policy_path, include_ambiguous, limit, root }) => {
    const g = await graphFor(root);
    return ok({ ok: true, ...audit(g, { policy: await policyFor(g, policy, policy_path), includeAmbiguous: include_ambiguous, limit }) });
  }));

  server.registerTool('verse_graph_bootstrap', {
    description: 'CLIENT (graph toolset): learn-the-map brief for a new session. Indexes the Verse source, then summarises modules, Verse devices (creative_device subclasses) with their @editable fields and subscriptions, and the audit headline. When the editor relay (:8765) answers, adds the open level: every placed Verse device (VerseDevice_C wrapper resolved to its Verse class through its script instance) with @editable values read back (device references resolved to the bound actor), per-class counts, actors on unloaded data layers counted from World Partition descriptors (not enumerable until loaded), and counts of other actor classes. Epic device-to-device wiring is not readable and is marked as such. Saves <graph>.brief.md / .brief.json locally (the JSON holds every device row; the response caps rows at max_device_rows); refresh=false returns the cached brief when the index is unchanged.',
    inputSchema: {
      root: rootArg, refresh: z.boolean().optional(), include_editor: z.boolean().optional().describe('Default true: ask the editor relay for placed devices'),
      max_device_rows: z.number().int().min(0).max(5000).optional().describe(`Placed device rows in the response (default ${RESPONSE_DEVICE_ROWS}); counts and the saved .brief.json are always complete`),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, wrap(async ({ root, refresh, include_editor, max_device_rows }) => {
    const r = root || defaultRoot();
    const idx = await indexProject({ root: r });
    if (!refresh && idx.reparsed === 0 && idx.removed === 0) {
      const cached = await readCachedBrief(idx.root);
      if (cached) return ok({ ok: true, ...capDeviceRows(cached, max_device_rows) });
    }
    const g = await loadGraph({ root: idx.root });
    return ok({ ok: true, ...capDeviceRows(await bootstrapBrief(g, { runEditor, includeEditor: include_editor !== false }), max_device_rows) });
  }));

  server.registerTool('verse_graph_open_panel', {
    title: 'Verse graph panel',
    description: 'CLIENT (graph toolset): show the Verse graph panel (Graph tab + Dependency audit tab) in hosts with MCP UI (Claude, Codex, ChatGPT). Renders only this tool\'s result; no source unless the user opens a symbol. Without seeds it shows the top-level types. Hosts without UI get a text summary.',
    inputSchema: {
      view: z.enum(['graph', 'audit']).optional(), seeds: z.array(z.string()).optional(),
      depth: z.number().int().min(1).max(6).optional(), node_budget: z.number().int().min(1).max(2000).optional(), root: rootArg,
    },
    annotations: READ,
    _meta: panelToolMeta(),
  }, wrap(async ({ view, seeds, depth, node_budget, root }) => {
    const g = await graphFor(root);
    const startSeeds = seeds && seeds.length ? seeds
      : g.nodes.filter((n) => ['class', 'struct', 'interface', 'enum', 'module'].includes(n.kind) && g.byId.get(n.parent)?.kind === 'file').map((n) => n.id).slice(0, 60);
    const graph = traverse(g, { seeds: startSeeds, direction: 'both', depth: depth || 2, nodeBudget: node_budget || 300 });
    const payload = { verse_graph: true, view: view || 'graph', stats: graphStats(g), graph, audit: audit(g, { policy: await policyFor(g), limit: 200 }), caveat: CAVEAT };
    return { content: [{ type: 'text', text: panelText(payload) }], structuredContent: payload };
  }));
}
