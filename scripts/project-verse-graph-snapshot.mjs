import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const symbol = (name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(name) ? name : 'Symbol';
const findings = (rows, project) => rows.slice(0, 100).map(project);

const kindSchema = z.enum(['folder', 'file', 'module', 'class', 'struct', 'interface', 'enum', 'enum_value', 'function', 'field']);
const relationSchema = z.enum(['contains', 'imports', 'inherits', 'extends_type', 'uses_type', 'calls', 'subscribes', 'awaits', 'emits']);
const resolutionSchema = z.enum(['resolved', 'guessed', 'ambiguous', 'unknown']);
const indexedAtSchema = z.iso.datetime();
const levelSchema = z.enum(['folder', 'file', 'type']);
const countSchema = z.number().int().min(0).max(1_000_000_000);
const positiveCountSchema = countSchema.min(1);
const revisionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('git'), value: z.string().regex(/^[0-9a-f]{40}$/) }),
  z.object({ kind: z.literal('p4'), value: z.string().regex(/^[1-9][0-9]{0,14}$/) }),
  z.object({ kind: z.literal('sha256'), value: z.string().regex(/^[0-9a-f]{64}$/) }),
]);
const MAX_PANEL_BYTES = 32 * 1024 * 1024;

function readPanelFile(file) {
  // Opening nonblocking lets us reject a named pipe without waiting for a writer.
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_PANEL_BYTES) throw new Error('Invalid panel file.');
    const bytes = Buffer.alloc(info.size + 1);
    let received = 0;
    while (received < bytes.length) {
      const count = readSync(fd, bytes, received, bytes.length - received, null);
      if (count === 0) break;
      received += count;
    }
    if (received !== info.size) throw new Error('Panel file changed while reading.');
    return JSON.parse(bytes.toString('utf8', 0, received));
  } finally {
    closeSync(fd);
  }
}

/** Project the actual structuredContent of verse_graph_open_panel before transport. */
export function projectVerseGraphPanel(panel, { indexed_at, source_revision }) {
  if (panel?.verse_graph !== true) throw new Error('Expected verse_graph_open_panel structuredContent.');
  const { graph, audit, stats } = panel;
  const ids = new Map();
  const names = new Map(graph.nodes.map(node => [node.id, node.name]));
  const nodes = graph.nodes.slice(0, 300).map((node, index) => {
    const id = index + 1;
    ids.set(node.id, id);
    const kind = kindSchema.parse(node.kind);
    const structural = kind === 'file' || kind === 'folder';
    return { id, kind, label: structural ? `${kind}_${id}` : symbol(node.name) };
  });
  const edges = [];
  for (const edge of [...graph.edges, ...graph.unknown_frontier]) {
    if (edges.length === 600) break;
    if (!ids.has(edge.src) || (edge.dst !== null && !ids.has(edge.dst))) continue;
    edges.push({ src: ids.get(edge.src), dst: ids.get(edge.dst) ?? null, relation: relationSchema.parse(edge.relation), resolution: resolutionSchema.parse(edge.resolution) });
  }

  const counts = {
    cycle_count: countSchema.parse(audit.cycle_count),
    rule_violation_count: countSchema.parse(audit.rule_violation_count),
    unreachable_under_policy_count: countSchema.parse(audit.unreachable_under_policy_count),
    ambiguous_count: countSchema.parse(audit.ambiguous_count),
    unknown_frontier_count: countSchema.parse(audit.unknown_frontier_count),
  };
  const details = {
    cycles: findings(audit.cycles, row => ({ level: levelSchema.parse(row.level), member_count: positiveCountSchema.parse(row.members.length),
      weakest_link: resolutionSchema.parse(row.weakest_link) })),
    rule_violations: findings(audit.rule_violations, row => ({ from: symbol(row.from.name), to: symbol(row.to.name),
      relation: relationSchema.parse(row.relation), resolution: resolutionSchema.parse(row.resolution) })),
    unreachable_under_policy: findings(audit.unreachable_under_policy, row => symbol(row.name)),
    ambiguous: findings(audit.ambiguous, row => ({ from: symbol(names.get(row.from)),
      name: symbol(row.name), relation: relationSchema.parse(row.relation) })),
    unknown_frontier: findings(audit.unknown_frontier, row => ({ name: symbol(row.name), count: countSchema.parse(row.count) })),
  };
  const { resolved, guessed, ambiguous, unknown } = stats.edges_by_resolution;
  return {
    schema_version: 1,
    indexed_at: indexedAtSchema.parse(indexed_at),
    source_revision: revisionSchema.parse(source_revision),
    stats: { files: countSchema.parse(stats.files), declarations: countSchema.parse(stats.declarations),
      edges: countSchema.parse(stats.edges), parse_warnings: countSchema.parse(stats.parse_warnings),
      edges_by_resolution: { resolved: countSchema.parse(resolved), guessed: countSchema.parse(guessed),
        ambiguous: countSchema.parse(ambiguous), unknown: countSchema.parse(unknown) } },
    graph: { nodes, edges, truncated: z.boolean().parse(graph.truncated) || nodes.length < graph.nodes.length ||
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
  try {
    if (!file) throw new Error('Expected a panel file.');
    const input = readPanelFile(file);
    console.log(JSON.stringify(projectVerseGraphPanel(input.structuredContent ?? input, {
      indexed_at, source_revision: { kind, value },
    }), null, 2));
  } catch {
    console.error('Usage: node scripts/project-verse-graph-snapshot.mjs <panel.json> <indexed_at UTC> <git|p4|sha256> <revision>');
    process.exitCode = 1;
  }
}
