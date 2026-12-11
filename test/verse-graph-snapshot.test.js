
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import { projectVerseGraphPanel } from '../scripts/project-verse-graph-snapshot.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SCRIPT = join(ROOT, 'scripts', 'project-verse-graph-snapshot.mjs');
const FIXTURE = join(HERE, 'fixtures', 'verse-graph', 'sample_island');
process.env.UEFN_VERSE_GRAPH_DIR = mkdtempSync(join(tmpdir(), 'vg-snapshot-'));

const GIT = '0123456789abcdef0123456789abcdef01234567';
const AT = '2026-12-10T21:30:00Z';
const LABEL = /^[A-Za-z_][A-Za-z0-9_]{0,79}$/;
const KINDS = new Set(['folder', 'file', 'module', 'class', 'struct', 'interface', 'enum', 'enum_value', 'function', 'field']);
const RELATIONS = new Set(['contains', 'imports', 'inherits', 'extends_type', 'uses_type', 'calls', 'subscribes', 'awaits', 'emits']);
const RESOLUTIONS = new Set(['resolved', 'guessed', 'ambiguous', 'unknown']);

let panel;
before(async () => {
  const server = await createUeFnMcpServer();
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'snapshot-test', version: '1' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  await client.callTool({ name: 'enable_toolset', arguments: { id: 'graph' } });
  await client.callTool({ name: 'verse_graph_index', arguments: { root: FIXTURE } });
  const r = await client.callTool({ name: 'verse_graph_open_panel', arguments: { root: FIXTURE } });
  panel = r.structuredContent;
  await client.close();
});

describe('project verse graph snapshot', () => {
  it('projects a real verse_graph_open_panel result into the hosted snapshot shape', () => {
    assert.equal(panel?.verse_graph, true);
    const snap = projectVerseGraphPanel(panel, { indexed_at: AT, source_revision: { kind: 'git', value: GIT } });
    assert.deepEqual(Object.keys(snap).sort(), ['audit', 'graph', 'indexed_at', 'schema_version', 'source_revision', 'stats']);
    assert.equal(snap.schema_version, 1);
    assert.deepEqual(Object.keys(snap.stats).sort(), ['declarations', 'edges', 'edges_by_resolution', 'files', 'parse_warnings']);
    const ids = new Set(snap.graph.nodes.map((n) => n.id));
    assert.equal(ids.size, snap.graph.nodes.length);
    assert.ok(snap.graph.nodes.length > 0 && snap.graph.nodes.length <= 300);
    for (const n of snap.graph.nodes) {
      assert.ok(KINDS.has(n.kind), n.kind);
      if (n.kind === 'file' || n.kind === 'folder') assert.equal(n.label, n.kind + '_' + n.id);
      else assert.match(n.label, LABEL);
    }
    assert.ok(snap.graph.edges.length <= 600);
    for (const e of snap.graph.edges) {
      assert.ok(ids.has(e.src));
      assert.ok(RELATIONS.has(e.relation), e.relation);
      assert.ok(RESOLUTIONS.has(e.resolution), e.resolution);
      if (e.dst === null) assert.ok(e.resolution === 'ambiguous' || e.resolution === 'unknown');
      else assert.ok(ids.has(e.dst));
    }
    const text = JSON.stringify(snap);
    assert.ok(!text.includes('.verse'), 'no file paths');
    assert.ok(!text.includes('Content/'), 'no folder paths');
    assert.ok(!text.includes('signature'), 'no signatures');
    assert.ok(snap.audit.cycle_count >= 1);
  });

  it('rejects input that is not a verse_graph_open_panel result', () => {
    assert.throws(() => projectVerseGraphPanel({ ok: true }, { indexed_at: AT, source_revision: { kind: 'git', value: GIT } }));
  });

  it('CLI runs from a relative path and accepts the saved tool result or its structuredContent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vg-snap-cli-'));
    writeFileSync(join(dir, 'result.json'), JSON.stringify({ content: [], structuredContent: panel }));
    writeFileSync(join(dir, 'panel.json'), JSON.stringify(panel));
    const run = (file, ...rest) => spawnSync(process.execPath, ['scripts/project-verse-graph-snapshot.mjs', join(dir, file), ...rest], { cwd: ROOT, encoding: 'utf8' });
    const a = run('result.json', AT, 'p4', '12345');
    assert.equal(a.status, 0, a.stderr);
    const b = run('panel.json', AT, 'p4', '12345');
    assert.equal(b.status, 0, b.stderr);
    assert.equal(a.stdout, b.stdout);
    assert.equal(JSON.parse(a.stdout).source_revision.kind, 'p4');
  });

  it('CLI refuses revisions and times the hosted schema would reject', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vg-snap-bad-'));
    writeFileSync(join(dir, 'panel.json'), JSON.stringify(panel));
    const run = (...args) => spawnSync(process.execPath, [SCRIPT, join(dir, 'panel.json'), ...args], { cwd: ROOT, encoding: 'utf8' });
    for (const args of [[AT, 'p4', '0'], [AT, 'git', 'abc123'], [AT, 'svn', '1'], ['yesterday', 'git', GIT], [AT, 'git']]) {
      const r = run(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /Usage:/);
    }
  });
});

