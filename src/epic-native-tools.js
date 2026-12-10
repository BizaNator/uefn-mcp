// First-class MCP tools backed only by the current local editor catalog.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { EpicMcpClient, assertLoopbackEpicMcpUrl } from './epic-mcp-client.js';
import { UnrealMcpClient } from './unreal-mcp-client.js';
import { discoverEditorCapabilities, editorDiscoveryPayload, editorDiscoveryRows, invalidateEditorCapabilities, withEditorCapabilityLock } from './editor-capabilities.js';
import { nativeDestructiveGate } from './autonomy-policy.js';
import { fabGateForNativeTool } from './fab-toolset-policy.js';

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const schemaSha256 = schema => createHash('sha256').update(canonicalJson(schema)).digest('hex');
const qualified = (toolset, name) => toolset && !name.startsWith(`${toolset}.`) ? `${toolset}.${name}` : name;
export function nativeToolName(engine, toolset, name) {
  const full = qualified(toolset, name), prefix = engine === 'unreal' ? 'unreal_' : 'epic_';
  const suffix = createHash('sha256').update(`${engine}\n${toolset || ''}\n${full}`).digest('hex').slice(0, 12);
  const slug = full.replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().slice(0, 64 - prefix.length - 13);
  return `${prefix}${slug}_${suffix}`;
}

function validationSchema(schema, depth = 0) {
  if (depth > 32) throw new Error('native_schema_depth_exceeded');
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const out = { ...schema }; delete out.default;
  for (const key of ['properties', '$defs', 'definitions', 'patternProperties']) if (out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) out[key] = Object.fromEntries(Object.entries(out[key]).map(([k, v]) => [k, validationSchema(v, depth + 1)]));
  for (const key of ['items', 'additionalProperties', 'propertyNames', 'not', 'if', 'then', 'else', 'contains']) if (out[key] !== undefined) out[key] = validationSchema(out[key], depth + 1);
  for (const key of ['oneOf', 'anyOf', 'allOf', 'prefixItems']) if (Array.isArray(out[key])) out[key] = out[key].map(v => validationSchema(v, depth + 1));
  return out;
}
export function nativeInputSchema(schema) {
  if (schema?.type !== 'object' || typeof z.fromJSONSchema !== 'function') throw new Error('native_schema_requires_object_and_zod4');
  const converted = z.fromJSONSchema(validationSchema(schema));
  if (!(converted instanceof z.ZodObject)) throw new Error('unsupported_native_input_schema');
  return converted;
}

/** Shared with outbound connectors: full native names and sorted-key input hashes. */
export function normalizeNativeCatalog(discovery) {
  if (!discovery?.ok || discovery.catalog?.state !== 'discovered') return [];
  const output = new Map();
  const add = (raw, toolset = '') => {
    if (typeof raw?.name !== 'string' || !raw.inputSchema || output.size >= 4096) return;
    const tool = qualified(toolset, raw.name), name = nativeToolName(discovery.engine, toolset, tool);
    const existing = output.get(name);
    if (existing && (existing.tool !== tool || existing.toolset !== toolset)) throw new Error('native_tool_name_collision');
    output.set(name, { name, toolset, tool, dispatchName: toolset ? tool.slice(toolset.length + 1) : raw.name,
      description: raw.description || '', inputSchema: raw.inputSchema, schema_sha256: schemaSha256(raw.inputSchema),
      readOnly: raw.annotations?.readOnlyHint === true || raw.annotations?.accessMode === 'read' });
  };
  for (const tool of discovery.catalog.tools || []) add(tool);
  for (const set of discovery.catalog.toolsets || []) for (const tool of set.tools || []) add(tool, set.name);
  return [...output.values()];
}
function identityFingerprint(client) {
  const instance = client.instance || (client.sessionId ? { sessionId: client.sessionId } : null);
  return instance ? canonicalJson({ serverInfo: client.serverInfo || null, instance }) : null;
}
export const NATIVE_DISCOVERY_TIMEOUT_MS = 15_000;
export const NATIVE_EXECUTION_TIMEOUT_MS = 120_000;
const errorResult = (code, dispatched = false) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: code,
  state: dispatched ? 'uncertain' : 'not_dispatched', automatic_retry_allowed: false,
  recovery: 'Refresh editor tools and reconcile the current editor/project before another call. No automatic execution retry.' }) }] });

export function createEditorNativeToolManager(server, { engines = ['uefn', 'unreal'], clientFactory } = {}) {
  if (!engines.length || engines.some(engine => !['uefn', 'unreal'].includes(engine))) throw new Error('invalid_native_engines');
  const states = new Map(); let refreshQueue = Promise.resolve();
  const makeClient = engine => clientFactory ? clientFactory({ engine, timeoutMs: NATIVE_DISCOVERY_TIMEOUT_MS })
    : new (engine === 'unreal' ? UnrealMcpClient : EpicMcpClient)({ timeoutMs: NATIVE_DISCOVERY_TIMEOUT_MS });
  function clear(engine) {
    const old = states.get(engine);
    if (old) {
      old.active = false;
      for (const registration of old.registrations) registration.remove();
      invalidateEditorCapabilities(old.endpoint);
      states.delete(engine);
    }
  }
  async function execute(state, tool, args) {
    const gate = nativeDestructiveGate(tool.tool || tool.dispatchName || tool.name);
    if (!gate.allow) {
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, ...gate }) }] };
    }
    return withEditorCapabilityLock(state.endpoint, async () => {
      if (!state.active || states.get(state.engine) !== state) return errorResult('native_catalog_replaced');
      let dispatched = false;
      try {
        state.client.timeoutMs = NATIVE_DISCOVERY_TIMEOUT_MS;
        // Initialize on the same session to refresh identity. A restarted server
        // that rejects the old session is unavailable, never an execution retry.
        state.client.connected = false;
        await state.client.connect();
        const currentIdentity = identityFingerprint(state.client);
        if (!state.identity || currentIdentity !== state.identity) throw new Error('native_editor_identity_changed');
        let tools = [], cursor;
        for (let page = 0; page < 8; page++) {
          const listed = await state.client.request('tools/list', cursor ? { cursor } : {});
          tools.push(...editorDiscoveryRows(listed, 'tools'));
          cursor = listed.nextCursor; if (!cursor) break;
        }
        if (cursor) throw new Error('native_catalog_pagination_exceeded');
        if (tool.toolset) {
          if (!tools.some(t => t.name === 'describe_toolset') || !tools.some(t => t.name === 'call_tool')) throw new Error('native_toolset_discovery_unavailable');
          tools = editorDiscoveryRows(editorDiscoveryPayload(await state.client.request('tools/call', { name: 'describe_toolset', arguments: { toolset_name: tool.toolset } })), 'tools');
        }
        const live = tools.find(t => qualified(tool.toolset, t.name) === tool.tool);
        if (!live || schemaSha256(live.inputSchema) !== tool.schema_sha256) throw new Error('native_capability_schema_changed');
        nativeInputSchema(live.inputSchema).parse(args);
        const fab = fabGateForNativeTool({
          ...tool,
          dispatchName: live.name,
          description: live.description || tool.description || '',
          annotations: live.annotations,
          access_mode: live.annotations?.accessMode,
        }, args);
        if (!fab.ok) {
          return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, ...fab }) }] };
        }
        state.client.timeoutMs = NATIVE_EXECUTION_TIMEOUT_MS;
        dispatched = true;
        const response = await state.client.request('tools/call', tool.toolset
          ? { name: 'call_tool', arguments: { toolset_name: tool.toolset, tool_name: tool.dispatchName, arguments: args } }
          : { name: tool.dispatchName, arguments: args });
        if (response?.isError) { clear(state.engine); return response; }
        if (!response || !Array.isArray(response.content)) throw new Error('native_tool_reply_invalid');
        return response;
      } catch (error) {
        clear(state.engine);
        const known = /^native_[a-z_]+$/.test(error.message) ? error.message : 'native_editor_call_failed';
        return errorResult(known, dispatched);
      } finally {
        state.client.timeoutMs = NATIVE_DISCOVERY_TIMEOUT_MS;
      }
    });
  }
  async function refreshEngine(engine) {
    clear(engine);
    const client = makeClient(engine);
    const endpoint = assertLoopbackEpicMcpUrl(client.url);
    const discovered = await discoverEditorCapabilities({ engine, maxToolsets: 64, refresh: true }, { clientFactory: () => client });
    if (!discovered.ok) return { engine, state: 'unavailable', tool_count: 0, connectivity: discovered.connectivity };
    const state = { engine, endpoint, client, identity: identityFingerprint(client), active: true, registrations: [] };
    states.set(engine, state);
    const skipped = [];
    try {
      for (const tool of normalizeNativeCatalog(discovered)) {
        let schema;
        try { schema = nativeInputSchema(tool.inputSchema); } catch { skipped.push({ tool: tool.tool, reason: 'unsupported_input_schema' }); continue; }
        const registration = server.registerTool(tool.name, {
          description: `${tool.description}\nNative ${engine} tool ${tool.tool}. Current editor identity and schema are rechecked before forwarding.`,
          inputSchema: schema,
          annotations: { readOnlyHint: tool.readOnly, destructiveHint: !tool.readOnly, openWorldHint: true },
          _meta: { 'uefn.native.generated': true, engine, toolset: tool.toolset, native_tool: tool.tool, input_schema_sha256: tool.schema_sha256 },
        }, args => execute(state, tool, args));
        state.registrations.push(registration);
      }
      return { engine, state: 'discovered', tool_count: state.registrations.length, skipped,
        truncated: discovered.catalog.truncated, identity: discovered.identity, execution_identity_bound: !!state.identity };
    } catch { clear(engine); return { engine, state: 'unavailable', tool_count: 0, error: 'native_tool_registration_failed' }; }
  }
  function refresh({ engine = 'all' } = {}) {
    if (!['all', ...engines].includes(engine)) return Promise.reject(new Error('invalid_native_engine'));
    const task = refreshQueue.catch(() => {}).then(async () => ({ engines: await Promise.all((engine === 'all' ? engines : [engine]).map(async name => {
      try { return await refreshEngine(name); } catch { clear(name); return { engine: name, state: 'unavailable', tool_count: 0 }; }
    })) }));
    refreshQueue = task; return task;
  }
  server.registerTool('refresh_editor_tools', {
    description: 'CLIENT read-only: refresh first-class epic_/unreal_ tools from current local catalogs. Removes stale registrations. Does not start editors or execute native content tools.',
    inputSchema: { engine: z.enum(['all', 'uefn', 'unreal']).optional() },
  }, async args => ({ content: [{ type: 'text', text: JSON.stringify(await refresh(args)) }] }));
  return { refresh, start: () => refresh(), stop: () => { for (const engine of engines) clear(engine); } };
}
