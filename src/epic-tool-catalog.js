// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Offline discovery metadata only. This module never connects to an editor.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const EPIC_CATALOG_URL = new URL('../data/epic-mcp/catalog.json', import.meta.url);

const PROFILING = new Set(['SpatialProfilerToolset.ProfilerToolset', 'InsightsToolset.InsightsTargetToolset', 'InsightsToolset.TimingProfilerToolset', 'InsightsToolset.MemorySnapshotToolset']);
const CATEGORY_WORDS = {
  profiling: 'profiling performance timing insights memory snapshot spatial profiler',
  cinematics: 'cinematics cinematic sequencer camera animation keyframe control rig',
  objects: 'uobject object properties nested array getter setter inspection',
};

export function epicCategory(name) {
  if (PROFILING.has(name)) return 'profiling';
  if (name.startsWith('animation_toolset.')) return 'cinematics';
  if (name === 'EditorToolset.ObjectToolset') return 'objects';
  if (name.includes('Material')) return 'materials';
  if (/UMG|Widget|MVVM|VerseFields/.test(name)) return 'ui';
  if (name.startsWith('Niagara')) return 'niagara';
  if (/EntityToolset|PrefabToolset/.test(name)) return 'scene-graph';
  if (name.startsWith('PCG')) return 'pcg';
  if (/SoundWave|MetaSound/.test(name)) return 'audio';
  if (name.includes('DeviceToolset')) return 'devices';
  if (name.includes('SessionToolset')) return 'sessions';
  if (/Python|programmatic/.test(name)) return 'scripting';
  if (name.includes('SceneCapture')) return 'scene-capture';
  return 'other';
}

function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function catalogSourceDigest(bytes) { return digest(Buffer.from(String(bytes).replaceAll('\r\n', '\n'), 'utf8')); }

export function unwrapEpicToolsList(receipt) {
  if (Array.isArray(receipt?.tools)) return receipt.tools;
  const texts = receipt?.content?.filter((x) => x.type === 'text').map((x) => x.text) || [];
  if (texts.length !== 1) throw new Error('Expected one exact Epic tools/list JSON response');
  const parsed = JSON.parse(texts[0]);
  if (!Array.isArray(parsed.tools)) throw new Error('Epic tools/list has no tools array');
  return parsed.tools;
}

export function publicEpicRegistryReceipt(bytes) {
  const raw = JSON.parse(String(bytes));
  return { format: 'uefn.epic-registry-schemas.v1', utc: raw.utc, pid: raw.pid,
    engine_version: raw.engine_version, method_signature: raw.method_signature ?? null,
    schemas: raw.schemas,
    source_receipt_sha256: raw.source_receipt_sha256 ?? digest(bytes) };
}

export function publicEpicToolsListReceipt(bytes) {
  const raw = JSON.parse(String(bytes));
  return { format: 'uefn.epic-tools-list.v1', tools: unwrapEpicToolsList(raw),
    source_receipt_sha256: raw.source_receipt_sha256 ?? digest(bytes) };
}

export function normalizeEpicCatalog(registryBytes, topLevelBytes, sourceNames = {}) {
  const registry = JSON.parse(String(registryBytes));
  const sets = typeof registry.schemas === 'string' ? JSON.parse(registry.schemas) : registry.schemas;
  if (!Array.isArray(sets) || !registry.utc || !registry.engine_version || !registry.pid) {
    throw new Error('Expected a captured ToolsetRegistry receipt with UTC, PID, engine_version and schemas');
  }
  const names = new Set();
  const toolsets = [];
  const tools = [];
  for (const set of sets) {
    if (typeof set.name !== 'string' || !Array.isArray(set.tools)) throw new Error('Malformed toolset');
    if (toolsets.some((x) => x.name === set.name)) throw new Error(`Duplicate toolset: ${set.name}`);
    const category = epicCategory(set.name);
    toolsets.push({ name: set.name, version: set.version ?? null, description: set.description ?? '', category, tool_count: set.tools.length });
    for (const schema of set.tools) {
      const prefix = `${set.name}.`;
      if (typeof schema.name !== 'string' || !schema.name.startsWith(prefix) || !schema.inputSchema) throw new Error(`Malformed tool schema in ${set.name}`);
      if (names.has(schema.name)) throw new Error(`Duplicate tool FQN: ${schema.name}`);
      names.add(schema.name);
      const toolName = schema.name.slice(prefix.length);
      if (!toolName) throw new Error('Empty tool name');
      tools.push({
        name: schema.name, toolset_name: set.name, tool_name: toolName, category,
        description: schema.description ?? '', access_mode: schema.annotations?.accessMode ?? null,
        availability: 'observed_in_registry_snapshot', execution_verified: false,
        schema,
        call_tool: { name: 'call_tool', arguments: { toolset_name: set.name, tool_name: toolName, arguments: {} } },
      });
    }
  }
  tools.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  toolsets.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const accessModes = {};
  const categories = {};
  for (const t of tools) {
    accessModes[t.access_mode ?? 'unknown'] = (accessModes[t.access_mode ?? 'unknown'] || 0) + 1;
    categories[t.category] = (categories[t.category] || 0) + 1;
  }
  const topLevelTools = unwrapEpicToolsList(JSON.parse(String(topLevelBytes)));
  return {
    format: 'uefn.epic-tool-catalog.v1',
    provenance: { observed_utc: registry.utc, editor_pid: registry.pid,
      engine_version: registry.engine_version, discovery_method: registry.method_signature ?? null,
      registry_file: sourceNames.registry ?? 'registry.json', registry_sha256: catalogSourceDigest(registryBytes),
      tools_list_file: sourceNames.topLevel ?? 'tools-list.json', tools_list_sha256: catalogSourceDigest(topLevelBytes),
      public_source_hash_encoding: 'utf8_with_LF_line_endings',
      original_registry_receipt_sha256: registry.source_receipt_sha256 ?? digest(registryBytes),
      original_tools_list_receipt_sha256: JSON.parse(String(topLevelBytes)).source_receipt_sha256 ?? digest(topLevelBytes) },
    status: 'snapshot_only_not_current_connection_or_execution_proof',
    counts: { toolsets: toolsets.length, tools: tools.length, top_level_tools: topLevelTools.length, access_modes: accessModes, categories },
    top_level_tools: topLevelTools, toolsets, tools,
    documented_not_observed: [{ family: 'IK Retargeter', exact_tool_names: [],
      status: 'documented_family_not_observed_in_this_registry_snapshot',
      source: 'https://dev.epicgames.com/documentation/en-us/fortnite/43-00-fortnite-ecosystem-updates-and-release-notes' }],
    limitations: [
      'Registry schemas prove discovery on the recorded editor only; re-list the connected editor before execution.',
      'Native accessMode annotations are preserved verbatim; a Get/List name does not imply read-only safety.',
      'call_tool descriptors are metadata with empty example arguments, not executable commands or authorization.',
      'Generic UObject dotted-path/container schemas do not establish successful nested Verse editable-array binding.',
    ],
  };
}

export function loadEpicToolCatalog() { return JSON.parse(readFileSync(EPIC_CATALOG_URL, 'utf8')); }

export function queryEpicToolCatalog(options = {}, catalog = loadEpicToolCatalog()) {
  const { query = '', toolset = '', category = '', access_mode, offset = 0, limit = 50, include_schemas = false } = options;
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('offset must be nonnegative and limit must be 1..1000');
  const needle = String(query).toLowerCase();
  const matches = catalog.tools.filter((t) =>
    (!toolset || t.toolset_name.toLowerCase() === String(toolset).toLowerCase()) &&
    (!category || t.category.toLowerCase() === String(category).toLowerCase()) &&
    (!access_mode || t.access_mode === access_mode) &&
    (!needle || `${t.name}\n${t.description}\n${CATEGORY_WORDS[t.category] ?? t.category}`.toLowerCase().includes(needle)));
  const page = matches.slice(offset, offset + limit).map((t) => {
    const { schema, ...metadata } = t;
    return include_schemas ? { ...metadata, schema } : { ...metadata, required_arguments: schema.inputSchema.required ?? [] };
  });
  return { snapshot_only: true, live_verified_now: false, can_execute: false,
    provenance: catalog.provenance, catalog_counts: catalog.counts,
    matched: matches.length, offset, limit, returned: page.length,
    next_offset: offset + page.length < matches.length ? offset + page.length : null,
    tools: page, toolsets: catalog.toolsets, documented_not_observed: catalog.documented_not_observed,
    top_level_tools: catalog.top_level_tools,
    limitations: catalog.limitations };
}

export function renderEpicCatalogMarkdown(catalog) {
  const lines = ['# Epic MCP tool inventory', '',
    `Observed ${catalog.provenance.observed_utc}; ${catalog.provenance.engine_version}; PID ${catalog.provenance.editor_pid}.`,
    'Project/world paths and dirty-package envelopes are omitted; complete private capture receipts remain with the capture owner and are pinned by original-receipt hashes.', '',
    `**${catalog.counts.toolsets} toolsets / ${catalog.counts.tools} tools.** This is a captured registry, not proof of current availability or successful execution.`, '',
    'Use `get_epic_tool_catalog` to search names/descriptions, page through every entry, or request exact input/output schemas and split `call_tool` descriptors. Execution remains on `call_epic_mcp`; this catalog executes nothing.', '',
    'Native access modes are retained exactly. In particular, a tool named Get/List may be marked `execute`.', '',
    'The JSON catalog contains every exact native schema. Raw registry and top-level tools/list receipts are retained beside it and pinned by SHA-256 in provenance.', '',
    '| Category | Tools |', '|---|---:|',
    ...Object.entries(catalog.counts.categories).sort().map(([k, v]) => `| ${k} | ${v} |`), '',
    'Documented but absent from this snapshot: IK Retargeter. No exact missing RPC name is invented.', '',
    '## Top-level discovery and dispatch', '',
    '| Exact MCP name | Description |', '|---|---|',
    ...catalog.top_level_tools.map((t) => `| \`${t.name}\` | ${t.description.replaceAll('|', '\\|')} |`), '',
    'These three MCP entrypoints dispatch the 826 toolset tools below. Their exact input schemas are retained in the JSON catalog.', '',
    '## Complete toolset inventory', ''];
  for (const set of catalog.toolsets) {
    lines.push(`### ${set.name}`, '', `${set.tool_count} tools; category \`${set.category}\`.`, '',
      '| Exact tool FQN | Native access mode | Required input arguments |', '|---|---|---|');
    for (const t of catalog.tools.filter((x) => x.toolset_name === set.name)) {
      lines.push(`| \`${t.name}\` | ${t.access_mode ?? 'unknown'} | ${(t.schema.inputSchema.required ?? []).map((x) => `\`${x}\``).join(', ') || 'none'} |`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
