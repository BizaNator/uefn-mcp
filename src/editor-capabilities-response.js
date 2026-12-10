// Compact conversational discovery. Native registration uses the full internal
// discovery result; this projection never changes first-class tools/list schemas.
import { createHash } from 'node:crypto';
import { currentCaller } from './request-context.js';
import { discoverEditorCapabilities } from './editor-capabilities.js';

const evidence = new Map();
const callerId = () => currentCaller()?.uid || (currentCaller() ? 'lan-unidentified' : 'local-stdio');
const fullName = (set, name) => set && !name.startsWith(`${set}.`) ? `${set}.${name}` : name;

export async function discoverEditorCapabilitiesResponse(args = {}, deps = {}) {
  const { detail = 'summary', offset = 0, limit = 25, evidence_id, ...discoveryArgs } = args;
  if (!['summary', 'schemas', 'full'].includes(detail)) throw new Error('invalid_discovery_detail');
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid_discovery_page');
  const store = deps.evidence || evidence;
  const owner = callerId();
  let retained;
  if (evidence_id !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(evidence_id)) throw new Error('invalid_discovery_evidence_id');
    retained = store.get(evidence_id);
    if (!retained || retained.owner !== owner) throw new Error('editor_capability_evidence_unavailable');
  } else {
    const result = await (deps.discover || discoverEditorCapabilities)(discoveryArgs, deps.discoveryDeps);
    const json = JSON.stringify(result);
    const sha256 = createHash('sha256').update(json).digest('hex');
    retained = { owner, json, sha256, bytes: Buffer.byteLength(json) };
    // Caller-scoped ids prevent one studio member reading another's receipts.
    const id = createHash('sha256').update(`${owner}\n${sha256}`).digest('hex');
    retained.id = id;
    store.set(id, retained);
    while (store.size > 32) store.delete(store.keys().next().value);
  }
  const source = JSON.parse(retained.json);
  const receipt = { id: retained.id, sha256: retained.sha256, bytes: retained.bytes,
    retention: 'Last 32 receipts in this MCP process; reconnect clears retained discovery.',
    availability_rechecked: evidence_id === undefined };
  if (detail === 'full') return { ...source, evidence: receipt };
  const sets = source.catalog?.toolsets || [];
  const tools = [...(source.catalog?.tools || []), ...sets.flatMap(set => (set.tools || []).map(tool => ({ ...tool, toolset: set.name })))];
  const page = tools.slice(offset, offset + limit);
  return {
    schemaVersion: source.schemaVersion, engine: source.engine, endpoint: source.endpoint,
    checkedAt: source.checkedAt, ok: source.ok, connectivity: source.connectivity, identity: source.identity,
    ...(source.error ? { error: source.error } : {}), evidence: receipt,
    catalog: { state: source.catalog?.state, cacheKey: source.catalog?.cacheKey,
      truncated: source.catalog?.truncated || false, total: tools.length, offset, limit,
      next_offset: offset + page.length < tools.length ? offset + page.length : null,
      toolset_count: sets.length, available_toolset_count: source.catalog?.availableToolsets?.length || 0,
      toolsets: sets.map(set => ({ name: set.name, tool_count: set.tools?.length || 0, described: set.described })),
      tools: page.map(tool => detail === 'schemas' ? tool : ({ name: fullName(tool.toolset, tool.name),
        ...(tool.toolset ? { toolset: tool.toolset } : {}), description: (tool.description || '').slice(0, 400) })),
    },
    workflows: (source.workflows || []).map(({ id, state, tools: matched }) => ({ id, state, tool_count: matched?.length || 0 })),
    runtimeAcceptance: source.runtimeAcceptance, note: source.note,
  };
}
