import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { basename } from 'node:path';

const symbol = (name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(name) ? name : 'Symbol';
const findings = (rows, project) => rows.slice(0, 100).map(project);

/** Project the actual structuredContent of verse_graph_open_panel before transport. */
export function projectVerseGraphPanel(panel, { indexed_at, source_revision }) {
  if (panel?.verse_graph !== true) throw new Error('Expected verse_graph_open_panel structuredContent.');
  const { graph, audit, stats } = panel;
  const ids = new Map();
  const nodes = graph.nodes.slice(0, 300).map((node, index) => {
    const id = index + 1;
    ids.set(node.id, id);
    const structural = node.kind === 'file' || node.kind === 'folder';
    return { id, kind: node.kind, label: structural ? `${node.kind}_${id}` : symbol(node.name) };
  });
  const edges = [];
  for (const edge of [...graph.edges, ...graph.unknown_frontier]) {
    if (edges.length === 600) break;
    if (!ids.has(edge.src) || (edge.dst !== null && !ids.has(edge.dst))) continue;
    edges.push({ src: ids.get(edge.src), dst: ids.get(edge.dst) ?? null, relation: edge.relation, resolution: edge.resolution });
  }

  const counts = {
    cycle_count: audit.cycle_count,
    rule_violation_count: audit.rule_violation_count,
    unreachable_under_policy_count: audit.unreachable_under_policy_count,
    ambiguous_count: audit.ambiguous_count,
    unknown_frontier_count: audit.unknown_frontier_count,
  };
  const details = {
    cycles: findings(audit.cycles, row => ({ level: row.level, member_count: row.members.length, weakest_link: row.weakest_link })),
    rule_violations: findings(audit.rule_violations, row => ({ from: symbol(row.from.name), to: symbol(row.to.name),
      relation: row.relation, resolution: row.resolution })),
    unreachable_under_policy: findings(audit.unreachable_under_policy, row => symbol(row.name)),
    ambiguous: findings(audit.ambiguous, row => ({ from: symbol(graph.nodes.find(node => node.id === row.from)?.name),
      name: symbol(row.name), relation: row.relation })),
    unknown_frontier: findings(audit.unknown_frontier, row => ({ name: symbol(row.name), count: row.count })),
  };
  const { resolved, guessed, ambiguous, unknown } = stats.edges_by_resolution;
  return {
    schema_version: 1,
    indexed_at,
    source_revision: { kind: source_revision.kind, value: source_revision.value },
    stats: { files: stats.files, declarations: stats.declarations, edges: stats.edges, parse_warnings: stats.parse_warnings,
      edges_by_resolution: { resolved, guessed, ambiguous, unknown } },
    graph: { nodes, edges, truncated: graph.truncated || nodes.length < graph.nodes.length ||
      edges.length < graph.edges.length + graph.unknown_frontier.length },
    audit: { ...counts, ...details, truncated: details.cycles.length < counts.cycle_count ||
      details.rule_violations.length < counts.rule_violation_count ||
      details.unreachable_under_policy.length < counts.unreachable_under_policy_count ||
      details.ambiguous.length < counts.ambiguous_count || details.unknown_frontier.length < counts.unknown_frontier_count },
  };
}

// Compare resolved paths so `node scripts/...` (relative) runs the CLI too.
if (process.argv[1] && basename(process.argv[1]) === 'project-verse-graph-snapshot.mjs' &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , file, indexed_at, kind, value] = process.argv;
  // Same shapes the hosted studio_verse_graph_share snapshot schema accepts.
  const REVISION = { git: /^[0-9a-f]{40}$/, p4: /^[1-9][0-9]{0,14}$/, sha256: /^[0-9a-f]{64}$/ };
  const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  try {
    if (!file || !indexed_at || !REVISION[kind] || !value) throw new Error();
    if (!UTC.test(indexed_at) || Number.isNaN(Date.parse(indexed_at))) throw new Error();
    if (!REVISION[kind].test(value)) throw new Error();
    const input = JSON.parse(readFileSync(file, 'utf8'));
    console.log(JSON.stringify(projectVerseGraphPanel(input.structuredContent ?? input, {
      indexed_at, source_revision: { kind, value },
    }), null, 2));
  } catch {
    console.error('Usage: node scripts/project-verse-graph-snapshot.mjs <panel.json> <indexed_at UTC> <git|p4|sha256> <revision>');
    process.exitCode = 1;
  }
}
