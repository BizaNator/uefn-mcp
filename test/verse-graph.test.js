import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { parseVerse, maskSource } from '../src/verse-graph/parser.js';
import { buildGraph, audit, impact, explain, traverse, symbol, search, RESOLUTIONS } from '../src/verse-graph/graph.js';
import { indexProject, loadGraph } from '../src/verse-graph/store.js';
import { bootstrapBrief, buildEditorSurveyPython } from '../src/verse-graph/bootstrap.js';
import { PANEL_HTML, PANEL_URI, panelText } from '../src/verse-graph/panel.js';
import { createUeFnMcpServer } from '../src/server.js';
import { TOOLSETS, DEFAULT_TOOLSETS, CORE_TOOLS } from '../src/toolsets.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'verse-graph', 'sample_island');
const env = { ...process.env, UEFN_VERSE_GRAPH_DIR: mkdtempSync(join(tmpdir(), 'vg-db-')) };
process.env.UEFN_VERSE_GRAPH_DIR = env.UEFN_VERSE_GRAPH_DIR;

let g;
before(async () => {
  await indexProject({ root: FIXTURE, env, force: true });
  g = await loadGraph({ root: FIXTURE, env });
});

const edge = (src, rel, name) => g.edges.find((e) => e.src.endsWith(src) && e.relation === rel && e.dst_name === name);

describe('verse graph parser', () => {
  it('masks comments and strings but keeps line numbers', () => {
    const src = 'A := 1 # Foo()\n<# Bar()\n nested <# Baz() #> #>\nPrint("Qux() {Real()}")\n';
    const m = maskSource(src);
    assert.equal(m.split('\n').length, src.split('\n').length);
    assert.ok(!/Foo|Bar|Baz|Qux/.test(m));
    assert.ok(/Real\(\)/.test(m), 'string interpolation stays visible');
  });

  it('reads declarations, specifiers, params and @editable', () => {
    const p = parseVerse(readFileSync(join(FIXTURE, 'Content/Game/arena_device.verse'), 'utf8'), 'Content/Game/arena_device.verse');
    const names = p.decls.map((d) => `${d.kind}:${d.name}`);
    for (const n of ['class:arena_device', 'field:StartButton', 'field:Manager', 'function:OnBegin', 'function:OnStartPressed']) assert.ok(names.includes(n), n);
    const btn = p.decls.find((d) => d.name === 'StartButton');
    assert.deepEqual(btn.attributes, ['editable']);
    const onBegin = p.decls.find((d) => d.name === 'OnBegin');
    assert.deepEqual(onBegin.specifiers, ['override']);
    assert.deepEqual(onBegin.effects, ['suspends']);
    assert.deepEqual(p.usings.map((u) => u.path), ['/Fortnite.com/Devices', '/Verse.org/Simulation', 'Core']);
  });

  it('is deterministic on the fixture', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vg-det-'));
    const a = await indexProject({ root: FIXTURE, env: { ...env, UEFN_VERSE_GRAPH_DIR: dir }, force: true });
    const g2 = await loadGraph({ root: FIXTURE, env: { ...env, UEFN_VERSE_GRAPH_DIR: dir } });
    assert.deepEqual(g2.nodes.map((n) => n.id), g.nodes.map((n) => n.id));
    assert.deepEqual(g2.edges.map((e) => [e.src, e.dst, e.relation, e.resolution]), g.edges.map((e) => [e.src, e.dst, e.relation, e.resolution]));
    assert.equal(a.files_indexed, 7, 'digest files are skipped');
  });

  it('flags the broken file instead of failing', () => {
    const f = g.nodes.find((n) => n.id === 'file:Content/Broken/half_written.verse');
    assert.ok(f.parseErrors >= 1);
  });
});

describe('verse graph resolution labels', () => {
  it('labels every edge with one of the four states', () => {
    for (const e of g.edges) assert.ok(RESOLUTIONS.includes(e.resolution), JSON.stringify(e));
  });
  it('resolved: same-class handler and typed receiver', () => {
    assert.equal(edge('arena_device.OnBegin', 'subscribes', 'OnStartPressed').resolution, 'resolved');
    assert.equal(edge('arena_device.OnStartPressed', 'calls', 'AddScore').resolution, 'resolved');
    assert.equal(edge('score_manager.AddScore', 'emits', 'ScoreChangedEvent').resolution, 'resolved');
  });
  it('guessed: unique name in another folder, or picked by using{}', () => {
    assert.equal(edge('arena_device.OnStartPressed', 'calls', 'DoubleIt').resolution, 'guessed');
    const c = edge('arena_device.OnStartPressed', 'calls', 'Clamp');
    assert.equal(c.resolution, 'guessed');
    assert.equal(c.candidates.length, 2, 'the losing candidate is still listed');
  });
  it('ambiguous: two equal candidates and no import to choose', () => {
    const c = edge('spawn_controller.OnBegin', 'calls', 'Clamp');
    assert.equal(c.resolution, 'ambiguous');
    assert.equal(c.dst, null);
    assert.equal(c.candidates.length, 2);
  });
  it('unknown: Epic API and unknown receivers', () => {
    assert.equal(edge('arena_device', 'inherits', 'creative_device').resolution, 'unknown');
    assert.equal(edge('arena_device.OnBegin', 'calls', 'Print').resolution, 'unknown');
    assert.equal(edge('arena_device.OnStartPressed', 'calls', 'Refresh').resolution, 'unknown');
  });
});

describe('verse graph queries', () => {
  it('search / symbol / traverse', () => {
    assert.equal(search(g, { query: 'score_manager', kind: 'class' }).results[0].name, 'score_manager');
    const s = symbol(g, 'score_manager');
    assert.ok(s.ok && s.members.some((m) => m.name === 'AddScore'));
    assert.equal(s.source, undefined, 'no source unless asked');
    const t = traverse(g, { seeds: ['arena_device'], depth: 2, nodeBudget: 3 });
    assert.equal(t.truncated, true);
    assert.ok(t.nodes.length <= 3);
  });
  it('explain gives the path and weakest link', () => {
    const x = explain(g, 'arena_device', 'round_rules');
    assert.equal(x.found, true);
    assert.equal(x.weakest_link, 'guessed');
  });
  it('impact separates code, listeners and bindings', () => {
    const r = impact(g, 'arena_device');
    assert.ok(r.bindings.some((b) => b.name === 'Arena'), 'the @editable Arena field is a binding');
    const s = impact(g, 'score_manager');
    assert.ok(s.listeners.length >= 1 && s.code.length >= 1);
  });
});

describe('verse graph audit', () => {
  it('finds the Core <-> Game cycle at folder, file and type level', () => {
    const a = audit(g);
    const levels = a.cycles.map((c) => c.level).sort();
    assert.deepEqual(levels, ['file', 'folder', 'type']);
    assert.ok(a.cycles.every((c) => c.path[0] === c.path[c.path.length - 1]));
  });
  it('reports unreachable under policy, never unused', () => {
    const a = audit(g);
    const names = a.unreachable_under_policy.map((u) => u.name);
    assert.ok(names.includes('OrphanHelper'));
    assert.ok(!names.includes('DoubleIt'), '<public> is a root by default');
    assert.ok(!names.includes('score_manager'));
    assert.ok(a.unreachable_under_policy.every((u) => u.status === 'unreachable_under_policy'));
    assert.ok(!/"unused"\s*:/.test(JSON.stringify(a)));
    assert.match(a.unreachable_note, /NOT "unused"/);
  });
  it('applies layer and forbid rules', () => {
    const a = audit(g, { policy: { layers: [{ name: 'core', paths: ['Content/Core/**'] }, { name: 'game', paths: ['Content/Game/**'] }], forbid: [{ name: 'ui-is-a-leaf', from: 'Content/Game/**', to: 'Content/UI/**' }] } });
    assert.ok(a.rule_violations.some((v) => v.rule.startsWith('layer core') && v.from.file.includes('round_rules')));
  });
});

describe('verse graph bootstrap', () => {
  it('works without the editor and says why', async () => {
    const b = await bootstrapBrief(g, { includeEditor: true, env });
    assert.equal(b.editor.available, false);
    assert.ok(b.verse_devices.some((d) => d.class === 'arena_device' && d.editables.some((e) => e.name === 'StartButton')));
    assert.match(b.markdown, /## Verse modules/);
    assert.ok(readFileSync(b.saved.markdown, 'utf8').includes('arena_device'));
  });
  it('folds in placed devices when the relay answers', async () => {
    let sent = '';
    const runEditor = async (code) => { sent = code; return { ok: true, result: { level: '/Sample/Map', actor_count: 3, verse_devices: [{ label: 'Arena1', class: 'arena_device', editables: { StartButton: { actor: 'Button1' } } }], other_actor_classes: { BP_Button_C: 1 } } }; };
    const b = await bootstrapBrief(g, { runEditor, env });
    assert.equal(b.editor.available, true);
    assert.match(sent, /get_editor_property/);
    assert.match(b.markdown, /Arena1/);
    assert.match(b.editor.wiring_note, /not exposed/);
    assert.match(buildEditorSurveyPython({ x: ['A'] }), /RESULT = /);
  });
});

describe('verse graph MCP surface', () => {
  async function connect(options) {
    const server = createUeFnMcpServer(options);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'vg-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(st), client.connect(ct)]);
    return client;
  }
  it('graph toolset is off by default and lists every tool', async () => {
    const ts = TOOLSETS.find((t) => t.id === 'graph');
    assert.ok(ts && !ts.always_on && !DEFAULT_TOOLSETS.includes('graph'));
    for (const n of ['verse_graph_index', 'verse_graph_search', 'verse_graph_symbol', 'verse_graph_traverse', 'verse_graph_explain', 'verse_graph_impact', 'verse_graph_audit', 'verse_graph_bootstrap', 'verse_graph_open_panel']) {
      assert.ok(ts.tools.includes(n), n);
      assert.ok(!CORE_TOOLS.includes(n));
    }
    const client = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(!names.includes('verse_graph_index'));
    await client.callTool({ name: 'enable_toolset', arguments: { id: 'graph' } });
    const after = (await client.listTools()).tools;
    const panel = after.find((t) => t.name === 'verse_graph_open_panel');
    assert.ok(panel, 'panel tool listed after enable');
    assert.equal(panel._meta.ui.resourceUri, PANEL_URI);
  });
  it('panel resource and tool result carry no source text', async () => {
    const client = await connect({ toolsets: 'all' });
    const res = await client.readResource({ uri: PANEL_URI });
    assert.match(res.contents[0].mimeType, /mcp-app/);
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(PANEL_HTML), 'panel loads nothing remote');
    const r = await client.callTool({ name: 'verse_graph_open_panel', arguments: { root: FIXTURE } });
    const sc = r.structuredContent;
    assert.ok(sc.graph.nodes.length > 0 && sc.audit);
    assert.ok(!JSON.stringify(sc).includes('ScoreChangedEvent.Signal(Score)'), 'no source bodies in the payload');
    assert.match(r.content[0].text, /Verse graph: \d+ files/);
    const open = await client.callTool({ name: 'verse_graph_symbol', arguments: { root: FIXTURE, symbol: 'AddScore', include_source: true } });
    assert.match(open.structuredContent.source.text, /Signal\(Score\)/);
  });
  it('text fallback mentions unreachable-under-policy wording', () => {
    const t = panelText({ stats: {}, audit: audit(g) });
    assert.match(t, /unreachable under policy \(not "unused"\)/);
  });
});

describe('verse graph incremental index', () => {
  it('reuses unchanged files and reparses edited ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vg-inc-'));
    cpSync(FIXTURE, dir, { recursive: true });
    const e = { ...env, UEFN_VERSE_GRAPH_DIR: mkdtempSync(join(tmpdir(), 'vg-incdb-')) };
    const first = await indexProject({ root: dir, env: e });
    assert.equal(first.reparsed, 7);
    writeFileSync(join(dir, 'Content/Core/math_utils.verse'), readFileSync(join(dir, 'Content/Core/math_utils.verse'), 'utf8') + '\nNewHelper():int = 1\n');
    const second = await indexProject({ root: dir, env: e });
    assert.equal(second.reparsed, 1);
    assert.equal(second.reused, 6);
  });
});
