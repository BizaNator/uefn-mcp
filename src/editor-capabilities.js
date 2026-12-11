// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Discovery only: no editor tool other than the advertised discovery meta-tools.
import { createHash, randomUUID } from 'node:crypto';
import { EpicMcpClient, assertLoopbackEpicMcpUrl } from './epic-mcp-client.js';
import { UnrealMcpClient } from './unreal-mcp-client.js';

const catalogs = new Map();
const queues = new Map();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const workflowMatchers = [
  ['pcg', /\bpcg\b|procedural content/i, 'Inspect example graphs and the installed PCG skill before bounded graph edits.'],
  ['animation', /retarget|\bik\b|animation/i, 'Inspect the adopted source and target skeletons before a retarget plan.'],
  ['cinematics', /sequenc|cinematic/i, 'Inspect sequence bindings and timing before editing cameras or tracks.'],
  ['profiling', /profil|timing insights|memory snapshot/i, 'Capture a controlled scenario through the discovered schema; compare retained evidence.'],
  ['blender', /blender|\bfbx\b|interchange|import.*asset/i, 'Prepare a versioned export manifest; inspect the supported import schema before importing.'],
  ['level_design', /scene|level|actor|prefab|capture/i, 'Inspect selected objects and transforms before a bounded layout change.'],
];

export function invalidateEditorCapabilities(endpoint, cache = catalogs) {
  for (const [key, entry] of cache) if (!endpoint || entry.endpoint === endpoint) cache.delete(key);
}

// Shared by callers that need to serialize related discovery/relay operations.
export async function withEditorCapabilityLock(endpoint, operation) {
  const previous = queues.get(endpoint) || Promise.resolve();
  const task = previous.catch(() => {}).then(operation);
  queues.set(endpoint, task);
  try { return await task; } finally { if (queues.get(endpoint) === task) queues.delete(endpoint); }
}

/**
 * unreal-mcp 6 answers list_toolsets with text lines "- Module.Toolset: description"
 * instead of JSON. A description can run onto the next lines and hold its own
 * bullets ("- Graph: ..."); a toolset name always has a dot, so those stay text.
 */
export function parseToolsetListText(text) {
  const toolsets = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^- ([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+):\s?(.*)$/.exec(line);
    if (m) toolsets.push({ name: m[1], description: m[2] });
    else if (toolsets.length && line.trim()) toolsets[toolsets.length - 1].description += `\n${line}`;
  }
  return toolsets.length ? { toolsets } : null;
}

export function editorDiscoveryPayload(result) {
  if (result?.isError) throw new Error('Editor discovery returned an error');
  let value = result?.structuredContent;
  if (value === undefined && Array.isArray(result?.content)) {
    const text = result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
    if (text.length > 2 * 1024 * 1024) throw new Error('Discovery response exceeds limit');
    try { value = JSON.parse(text); } catch (err) { value = parseToolsetListText(text); if (!value) throw err; }
  }
  value ??= result;
  return value && Object.hasOwn(value, 'returnValue') ? value.returnValue : value;
}

export function editorDiscoveryRows(value, field) {
  const list = Array.isArray(value) ? value : value?.[field];
  if (!Array.isArray(list) || list.length > 4096) throw new Error('Unsupported discovery catalog shape');
  return list.map(row => typeof row === 'string' ? { name: row } : row)
    .filter(row => row && typeof row.name === 'string' && row.name.length <= 1024);
}

/** The editor's toolset description tool: describe_toolset (older builds) or describe_toolsets (unreal-mcp 6). */
export function editorDescribeTool(tools) {
  const names = new Set((tools || []).map(t => t?.name));
  if (names.has('describe_toolsets')) return 'describe_toolsets';
  if (names.has('describe_toolset')) return 'describe_toolset';
  return null;
}

/**
 * Whether discovery can call this description tool with the arguments it sends.
 * describe_toolset must take toolset_name and nothing else required, as before.
 * describe_toolsets may leave its properties out, but must not require anything
 * besides toolset_names and include_schemas. Discovery skips a tool that does not
 * fit and lists the toolsets undescribed, as it did before unreal-mcp 6.
 */
export function describeToolFits(tool) {
  const schema = tool?.inputSchema;
  const props = schema?.properties;
  const required = Array.isArray(schema?.required) ? schema.required : [];
  if (tool?.name === 'describe_toolset') return Boolean(props?.toolset_name) && required.every(k => k === 'toolset_name');
  if (tool?.name === 'describe_toolsets') {
    const declared = props && typeof props === 'object' && Object.keys(props).length > 0;
    return (!declared || Boolean(props.toolset_names)) && required.every(k => k === 'toolset_names' || k === 'include_schemas');
  }
  return false;
}

/** Tools of one toolset, read with whichever description tool the editor has. */
export async function describeEditorToolset(request, describeTool, toolset) {
  if (describeTool === 'describe_toolsets') {
    const value = editorDiscoveryPayload(await request('tools/call', { name: 'describe_toolsets', arguments: { toolset_names: [toolset], include_schemas: true } }));
    const sets = value?.toolsets;
    const entry = Array.isArray(sets) ? sets.find(set => set?.name === toolset) : sets?.[toolset];
    return editorDiscoveryRows(entry, 'tools');
  }
  if (describeTool === 'describe_toolset') {
    return editorDiscoveryRows(editorDiscoveryPayload(await request('tools/call', { name: 'describe_toolset', arguments: { toolset_name: toolset } })), 'tools');
  }
  throw new Error('Editor has no toolset description tool');
}

/**
 * Live read-only discovery. Each invocation initializes and lists tools again;
 * only toolset descriptions are cached, keyed by editor identity + catalog.
 * Dependencies are internal JS arguments, never exposed as MCP tool arguments.
 */
export async function discoverEditorCapabilities(
  { engine = 'uefn', query = '', refresh = false, url, maxToolsets = 12 } = {},
  { clientFactory, cache = catalogs, now = () => new Date().toISOString() } = {},
) {
  if (!['uefn', 'unreal'].includes(engine)) throw new Error('engine must be uefn or unreal');
  if (typeof query !== 'string' || query.length > 256) throw new Error('query must be at most 256 characters');
  if (!Number.isInteger(maxToolsets) || maxToolsets < 1 || maxToolsets > 256) throw new Error('maxToolsets must be 1..256');
  if (url) assertLoopbackEpicMcpUrl(url);
  const client = clientFactory ? clientFactory({ engine, url, timeoutMs: 15_000 })
    : new (engine === 'uefn' ? EpicMcpClient : UnrealMcpClient)({ url, timeoutMs: 15_000 });
  const endpoint = assertLoopbackEpicMcpUrl(client.url);
  return withEditorCapabilityLock(endpoint, async () => {
    const checkedAt = now();
    const deadline = Date.now() + 60000;
    const withinBudget = () => { if (Date.now() > deadline) throw new Error('Discovery time budget exceeded'); };
    const base = { schemaVersion: 'uefn.editor-capabilities.v1', engine, endpoint, checkedAt };
    let reachable = false;
    try {
      await client.connect();
      const identity = { serverInfo: client.serverInfo || null, instance: client.instance || null,
        sessionId: client.sessionId || null, protocolVersion: client.protocolVersion || null };
      const tools = [];
      let cursor;
      for (let page = 0; page < 8; page++) {
        withinBudget();
        const result = await client.request('tools/list', cursor ? { cursor } : {});
        reachable = true;
        tools.push(...editorDiscoveryRows(result, 'tools'));
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      if (cursor) throw new Error('Editor catalog pagination exceeds limit');
      const list = tools.find(t => t.name === 'list_toolsets');
      const describeTool = ['describe_toolsets', 'describe_toolset'].find(name => describeToolFits(tools.find(t => t.name === name))) || null;
      let available = [];
      if (list) {
        if ((list.inputSchema?.required || []).length) throw new Error('Unsupported list_toolsets schema');
        withinBudget();
        available = editorDiscoveryRows(editorDiscoveryPayload(await client.request('tools/call', { name: list.name, arguments: {} })), 'toolsets');
      }
      const cacheKey = digest({ endpoint, engine, serverInfo: identity.serverInfo,
        instance: identity.instance || { sessionId: identity.sessionId || randomUUID() }, tools, available });
      if (refresh) invalidateEditorCapabilities(endpoint, cache);
      for (const [key, item] of cache) if (item.endpoint === endpoint && key !== cacheKey) cache.delete(key);
      let entry = cache.get(cacheKey);
      const reused = !!entry;
      if (!entry) entry = { endpoint, descriptions: new Map(), discoveredAt: checkedAt };
      const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
      const matches = row => !tokens.length || tokens.some(token => `${row.name} ${row.description || ''}`.toLowerCase().includes(token));
      const selected = available.filter(matches);
      const toolsets = [];
      for (const set of selected.slice(0, maxToolsets)) {
        withinBudget();
        let detail = entry.descriptions.get(set.name);
        if (!detail && describeTool) {
          detail = { ...set, tools: await describeEditorToolset((m, p) => client.request(m, p), describeTool, set.name), described: true };
          entry.descriptions.set(set.name, detail);
        }
        toolsets.push(detail || { ...set, tools: [], described: false });
      }
      cache.set(cacheKey, entry);
      while (cache.size > 32) cache.delete(cache.keys().next().value);
      const candidates = [...tools.filter(matches), ...toolsets.flatMap(set => set.tools.map(tool => ({ ...tool, toolset: set.name })))];
      const workflows = workflowMatchers.map(([id, pattern, suggestion]) => {
        const matched = candidates.filter(tool => pattern.test(`${tool.name} ${tool.description || ''} ${tool.toolset || ''}`));
        return { id, state: matched.length ? 'catalog_match' : 'not_discovered',
          tools: matched.map(t => ({ name: t.name, ...(t.toolset ? { toolset: t.toolset } : {}) })),
          ...(matched.length ? { suggestion } : {}) };
      });
      return { ...base, ok: true, connectivity: { state: 'reachable', checkedAt, basis: 'successful tools/list' }, identity,
        instructions: client.instructions || '',
        catalog: { state: 'discovered', cacheKey, descriptionsReused: reused, discoveredAt: entry.discoveredAt,
          tools: tools.filter(matches), toolsets, availableToolsets: available, truncated: selected.length > maxToolsets }, workflows,
        runtimeAcceptance: 'not_witnessed', note: 'Catalog matches are discovery hints, not authorization or proof a workflow works. Read inputSchema before calling.' };
    } catch {
      invalidateEditorCapabilities(endpoint, cache);
      return { ...base, ok: false, connectivity: { state: reachable ? 'reachable' : 'unreachable', checkedAt,
        basis: reachable ? 'tools/list succeeded; later catalog discovery failed' : 'discovery connection failed' },
        catalog: { state: 'unavailable', tools: [], toolsets: [] }, runtimeAcceptance: 'not_witnessed',
        error: 'editor_discovery_failed', note: 'No stale catalog is returned. Reconcile editor identity and connection before refreshing.' };
    }
  });
}
