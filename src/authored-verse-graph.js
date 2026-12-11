// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
import { buildGraph } from './verse-graph/graph.js';
import { parseVerse } from './verse-graph/parser.js';
import { verseGraphPanelData } from './verse-graph/panel.js';
import { projectVerseGraphPanel } from '../scripts/project-verse-graph-snapshot.mjs';

/** Build from the same bytes whose hashes were accepted for the authored manifest. */
export function authoredGraphSnapshot(files, sha256, now) {
  const parsed = [...files.values()]
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(file => parseVerse(file.text, file.path));
  const snapshot = projectVerseGraphPanel(verseGraphPanelData(buildGraph(parsed)), {
    indexed_at: new Date(now).toISOString(),
    source_revision: { kind: 'sha256', value: sha256 },
  });
  return boundAuthoredGraphSnapshot(snapshot);
}

// The hosted storage limit is 128 KiB including the manifest proof. Leave
// headroom for that envelope and count the real UTF-8 JSON serialization.
export const AUTHORED_GRAPH_SNAPSHOT_BYTES = 124 * 1024;

export function boundAuthoredGraphSnapshot(snapshot) {
  const { graph, audit } = snapshot;
  const details = [
    [graph,'edges'], [audit,'cycles'], [audit,'rule_violations'], [audit,'unreachable_under_policy'],
    [audit,'ambiguous'], [audit,'unknown_frontier'], [graph,'nodes'],
  ];
  const byteLength = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
  while (byteLength(snapshot) > AUTHORED_GRAPH_SNAPSHOT_BYTES) {
    const [section, name] = details.reduce((largest, current) =>
      byteLength(current[0][current[1]]) > byteLength(largest[0][largest[1]]) ? current : largest);
    const rows = section[name];
    if (!rows.length) throw new Error('invalid_authored_graph_size');
    section[name] = rows.slice(0, Math.floor(rows.length * 0.75));
    section.truncated = true;
    if (name === 'nodes') {
      const ids = new Set(graph.nodes.map(node => node.id));
      graph.edges = graph.edges.filter(edge => ids.has(edge.src) && (edge.dst === null || ids.has(edge.dst)));
    }
  }
  return snapshot;
}
