import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import { CORE_TOOLS } from '../src/toolsets.js';
import { normalizeEpicCatalog, loadEpicToolCatalog, queryEpicToolCatalog, renderEpicCatalogMarkdown, publicEpicRegistryReceipt, publicEpicToolsListReceipt } from '../src/epic-tool-catalog.js';

const registryBytes = readFileSync(new URL('../data/epic-mcp/registry.json', import.meta.url));
const topLevelBytes = readFileSync(new URL('../data/epic-mcp/tools-list.json', import.meta.url));
const raw = JSON.parse(registryBytes);
const sets = JSON.parse(raw.schemas);
const catalog = loadEpicToolCatalog();

describe('exact Epic registry catalog', () => {
  it('retains all 826 unique native schemas in 56 toolsets and all 3 top-level tools', () => {
    assert.equal(catalog.counts.toolsets, 56);
    assert.equal(catalog.counts.tools, 826);
    assert.equal(catalog.tools.length, 826);
    assert.equal(new Set(catalog.tools.map((x) => x.name)).size, 826);
    assert.deepEqual(catalog.counts.access_modes, { read: 358, write: 409, execute: 59 });
    const indexed = new Map(catalog.tools.map((t) => [t.name, t]));
    for (const set of sets) for (const schema of set.tools) {
      const t = indexed.get(schema.name);
      assert.deepEqual(t.schema, schema);
      assert.equal(t.toolset_name, set.name);
      assert.equal(t.tool_name, schema.name.slice(set.name.length + 1));
      assert.equal(t.access_mode, schema.annotations.accessMode);
      assert.deepEqual(t.call_tool.arguments, { toolset_name: set.name, tool_name: t.tool_name, arguments: {} });
      assert.equal(t.execution_verified, false);
    }
    assert.deepEqual(catalog.top_level_tools.map((x) => x.name), ['list_toolsets', 'describe_toolset', 'call_tool']);
  });

  it('is reproducible byte for byte from pinned primary receipts', () => {
    const normalized = normalizeEpicCatalog(registryBytes, topLevelBytes, { registry: 'registry.json', topLevel: 'tools-list.json' });
    assert.deepEqual(normalized, catalog);
    assert.equal(catalog.provenance.registry_sha256, createHash('sha256').update(String(registryBytes).replaceAll('\r\n', '\n')).digest('hex'));
    assert.equal(catalog.provenance.editor_pid, 94444);
    assert.equal(catalog.provenance.engine_version, '6.0.0-59596594+++Fortnite+Release-43.00');
    assert.equal(catalog.provenance.original_registry_receipt_sha256, raw.source_receipt_sha256);
    assert.equal(renderEpicCatalogMarkdown(catalog), readFileSync(new URL('../docs/EPIC-TOOL-CATALOG.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n'));
  });

  it('keeps public provenance stable across Git LF/CRLF checkout conversion', () => {
    const lf = (b) => String(b).replaceAll('\r\n', '\n');
    const windows = (b) => Buffer.from(lf(b).replaceAll('\n', '\r\n'));
    const fromWindows = normalizeEpicCatalog(windows(registryBytes), windows(topLevelBytes), { registry: 'registry.json', topLevel: 'tools-list.json' });
    assert.deepEqual(fromWindows, catalog);
    assert.equal(fromWindows.provenance.original_registry_receipt_sha256, raw.source_receipt_sha256);
  });

  it('omits private project/world/dirty envelopes while preserving schemas and original hashes', () => {
    const privateReceipt = Buffer.from(JSON.stringify({ ...raw, world: '/PrivateProject/World', dirty_before: { maps: ['/PrivateProject/Peer'] } }));
    const sanitized = publicEpicRegistryReceipt(privateReceipt);
    assert.equal(sanitized.world, undefined);
    assert.equal(sanitized.dirty_before, undefined);
    assert.deepEqual(sanitized.schemas, raw.schemas);
    assert.equal(sanitized.source_receipt_sha256, raw.source_receipt_sha256);
    assert.equal(catalog.provenance.world, undefined);
    assert.deepEqual(publicEpicToolsListReceipt(topLevelBytes).tools, catalog.top_level_tools);
    assert.doesNotMatch(JSON.stringify(catalog.provenance), /CityOfBrains|PrivateProject|dirty_before/);
  });

  it('finds profiling, cinematics, UObject paths and exact schemas', () => {
    assert.equal(queryEpicToolCatalog({ query: 'profiling', limit: 1000 }, catalog).matched, 25);
    assert.equal(queryEpicToolCatalog({ category: 'cinematics', limit: 1000 }, catalog).matched, 279);
    const objects = queryEpicToolCatalog({ query: 'UObject', limit: 1000 }, catalog);
    assert.equal(objects.tools.filter((x) => x.toolset_name === 'EditorToolset.ObjectToolset').length, 6);
    assert.equal(queryEpicToolCatalog({ category: 'objects' }, catalog).matched, 6);
    const q = queryEpicToolCatalog({ query: 'EditorToolset.ObjectToolset.SetProperties', include_schemas: true }, catalog);
    assert.equal(q.matched, 1);
    assert.equal(q.tools[0].schema.inputSchema.properties.values.type, 'string');
    assert.match(q.tools[0].schema.inputSchema.properties.values.description, /dotted paths/);
    assert.equal(queryEpicToolCatalog({ query: 'ListTargets' }, catalog).tools[0].access_mode, 'execute');
  });

  it('pages the whole inventory without truncation or duplicated entries', () => {
    const names = []; let offset = 0;
    for (;;) {
      const page = queryEpicToolCatalog({ offset, limit: 37 }, catalog);
      names.push(...page.tools.map((x) => x.name));
      if (page.next_offset === null) break;
      offset = page.next_offset;
    }
    assert.deepEqual(names, catalog.tools.map((x) => x.name));
    assert.equal(queryEpicToolCatalog({ limit: 1000 }, catalog).returned, 826);
    assert.equal(queryEpicToolCatalog({ offset: 826 }, catalog).returned, 0);
  });

  it('treats unknown names as absent and never supplies execution authority', () => {
    const q = queryEpicToolCatalog({ query: 'InventedNestedVerseArraySetter' }, catalog);
    assert.equal(q.matched, 0);
    assert.deepEqual(q.tools, []);
    assert.equal(q.snapshot_only, true);
    assert.equal(q.live_verified_now, false);
    assert.equal(q.can_execute, false);
    assert.match(q.documented_not_observed[0].status, /not_observed/);
    assert.throws(() => queryEpicToolCatalog({ offset: -1 }, catalog));
    assert.throws(() => queryEpicToolCatalog({ limit: 0 }, catalog));
  });

  it('rejects duplicate/invalid names rather than silently dropping schemas', () => {
    const mutated = JSON.parse(registryBytes);
    const list = JSON.parse(mutated.schemas);
    list[0].tools.push(list[0].tools[0]);
    mutated.schemas = JSON.stringify(list);
    assert.throws(() => normalizeEpicCatalog(Buffer.from(JSON.stringify(mutated)), topLevelBytes), /Duplicate tool FQN/);
    list[0].tools.pop(); list[0].tools[0].name = 'Not.The.Observed.Toolset';
    mutated.schemas = JSON.stringify(list);
    assert.throws(() => normalizeEpicCatalog(Buffer.from(JSON.stringify(mutated)), topLevelBytes), /Malformed tool schema/);
  });
});

describe('offline discovery pointers', () => {
  it('points call_epic_mcp, the client skill, and the README at the catalog without a live editor', () => {
    const skill = readFileSync(new URL('../skills/epic-valkyrie-mcp/SKILL.md', import.meta.url), 'utf8');
    const plugin = readFileSync(new URL('../plugins/uefnmcp/skills/epic-valkyrie-mcp/SKILL.md', import.meta.url), 'utf8');
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const contracts = readFileSync(new URL('../skills/uefn-tool-contracts/SKILL.md', import.meta.url), 'utf8');
    assert.equal(plugin, skill);
    assert.match(skill, /get_epic_tool_catalog/);
    assert.match(skill, /action=list/);
    assert.match(skill, /not a permission/);
    assert.ok(skill.split('\n').length < 30);
    assert.doesNotMatch(skill, /826 tools/);
    assert.match(readme, /`access_mode` is not a permission or safety verdict/);
    assert.match(readme, /`action=list` before execute/);
    assert.match(contracts, /get_epic_tool_catalog/);
    assert.doesNotMatch(skill, /CityOfBrains|PrivateProject/);
  });
});

describe('offline core catalog registration', () => {
  it('lists one metadata tool and executes no Epic call while looking up a schema', async () => {
    assert.ok(CORE_TOOLS.includes('get_epic_tool_catalog'));
    const server = createUeFnMcpServer({ toolsets: 'core' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'epic-catalog-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const listed = (await client.listTools()).tools;
      const t = listed.find((x) => x.name === 'get_epic_tool_catalog');
      assert.ok(t);
      assert.match(t.description, /does not contact the editor/);
      assert.match(t.description, /action=list before actual execution/);
      assert.match(t.description, /Get\/List name/);
      assert.equal(listed.filter((x) => x.name === 'get_epic_tool_catalog').length, 1);
      const relay = listed.find((x) => x.name === 'call_epic_mcp');
      assert.match(relay.description, /get_epic_tool_catalog/);
      assert.match(relay.description, /not live availability/);
      assert.match(relay.description, /not a permission or safety verdict/);
      assert.match(relay.description, /action=list/);
      const result = await client.callTool({ name: 'get_epic_tool_catalog', arguments: { category: 'profiling', include_schemas: true, limit: 1000 } });
      const q = JSON.parse(result.content[0].text);
      assert.equal(q.returned, 25);
      assert.equal(q.can_execute, false);
      assert.ok(q.tools.every((x) => x.schema.inputSchema));
    } finally { await client.close(); await server.close(); }
  });
});
