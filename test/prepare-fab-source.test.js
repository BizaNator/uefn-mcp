import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import {
  FAB_MAX_ASSET_PATH,
  FAB_SOURCE_DOCS,
  FAB_ZIP_HARD_GATE,
  FAB_ZIP_HARD_GATE_ENV,
  collectFabVerseFiles,
  crc32,
  fabArchivePath,
  isFabZipHardGateEnabled,
  isValidFabPathSegment,
  isVagueFabName,
  prepareFabSource,
  readZipEntryNames,
  runFabZipHardGate,
  shouldExcludeFromZip,
  unwrapVerifyVerseCallsPayload,
  zipContainsEncryption,
} from '../src/prepare-fab-source.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function islandTree(name = 'DemoIsland') {
  const parent = mkdtempSync(join(tmpdir(), 'uefn-fab-'));
  const island = join(parent, name);
  mkdirSync(join(island, 'Content', 'Verse'), { recursive: true });
  writeFileSync(join(island, `${name}.uefnproject`), '{"project":"demo"}\n');
  writeFileSync(join(island, `${name}.uplugin`), '{"FileVersion":3}\n');
  writeFileSync(join(island, 'Content', 'Verse', 'demo_device.verse'), 'demo_device := class:\n');
  return { parent, island, name };
}

function writeRel(island, rel, body = 'x') {
  const dest = join(island, ...rel.split('/'));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, body);
  return dest;
}

describe('Fab path rules', () => {
  it('allows English alphanumeric + underscore segments and dotted file extensions', () => {
    assert.equal(isValidFabPathSegment('Content'), true);
    assert.equal(isValidFabPathSegment('demo_device', { isFile: true }), true);
    assert.equal(isValidFabPathSegment('SM_Box.uasset', { isFile: true }), true);
    assert.equal(isValidFabPathSegment('foo.bar.uasset', { isFile: true }), true);
    assert.equal(isValidFabPathSegment('My Asset'), false);
    assert.equal(isValidFabPathSegment('bad-name'), false);
    assert.equal(isValidFabPathSegment('Résumé'), false);
    assert.equal(isValidFabPathSegment('SM Box.uasset', { isFile: true }), false);
    assert.equal(isVagueFabName('Assets'), true);
    assert.equal(isVagueFabName('NewFolder'), true);
    assert.equal(isVagueFabName('new_folder'), true);
    assert.equal(isVagueFabName('Verse'), false);
    assert.equal(fabArchivePath('DemoIsland', 'Content/Verse/demo_device.verse'), 'DemoIsland/Content/Verse/demo_device.verse');
  });

  it('excludes .py, Saved/, Intermediate/ and junk from the zip set', () => {
    assert.equal(shouldExcludeFromZip('Content/Python/uefn_pyrelay.py', { fileName: 'uefn_pyrelay.py' }).reason, 'python_file');
    assert.equal(shouldExcludeFromZip('Saved/Logs/editor.log').reason, 'saved_folder');
    assert.equal(shouldExcludeFromZip('Intermediate/Build/x.txt').reason, 'intermediate_folder');
    assert.equal(shouldExcludeFromZip('Content/Saved/nope.uasset').reason, 'saved_folder');
    assert.equal(shouldExcludeFromZip('.git/HEAD').reason, 'junk_dir');
    assert.equal(shouldExcludeFromZip('Content/Verse/demo_device.verse').exclude, false);
  });
});

describe('scanFabSource findings', () => {
  it('reports .py, Saved/, Intermediate/, invalid segments, long paths, and vague names', async () => {
    const { island } = islandTree('ScanIsland');
    try {
      writeRel(island, 'Content/Python/uefn_pyrelay.py', 'print(1)\n');
      writeRel(island, 'Saved/Logs/editor.log', 'log\n');
      writeRel(island, 'Intermediate/Build/x.txt', 'x\n');
      writeRel(island, 'Content/Assets/box.uasset', 'asset\n');
      writeRel(island, 'Content/My Mesh/box.uasset', 'asset\n');
      const longLeaf = `SM_${'A'.repeat(FAB_MAX_ASSET_PATH)}.uasset`;
      writeRel(island, `Content/Verse/${longLeaf}`, 'long\n');

      const scan = await prepareFabSource({ mode: 'scan', projectPath: island, env: {} });
      assert.equal(scan.ok, true);
      assert.equal(scan.project_name, 'ScanIsland');
      assert.ok(scan.project_file.endsWith('.uefnproject'));
      assert.ok(scan.plugin_file.endsWith('.uplugin'));
      assert.equal(scan.docs, FAB_SOURCE_DOCS);

      const codes = scan.findings.map((f) => f.code);
      assert.ok(codes.includes('python_file'));
      assert.ok(codes.includes('saved_folder'));
      assert.ok(codes.includes('intermediate_folder'));
      assert.ok(codes.includes('invalid_path_segment'));
      assert.ok(codes.includes('path_too_long'));
      assert.ok(codes.includes('vague_name'));

      const py = scan.findings.find((f) => f.code === 'python_file');
      assert.equal(py.blocks_zip, false);
      assert.match(py.path, /uefn_pyrelay\.py$/);

      const invalid = scan.findings.find((f) => f.code === 'invalid_path_segment');
      assert.equal(invalid.blocks_zip, true);
      assert.match(invalid.path, /My Mesh/);

      const long = scan.findings.find((f) => f.code === 'path_too_long');
      assert.equal(long.blocks_zip, true);
      assert.ok(long.message.includes(String(FAB_MAX_ASSET_PATH)));

      const vague = scan.findings.find((f) => f.code === 'vague_name');
      assert.equal(vague.severity, 'warn');
      assert.equal(vague.blocks_zip, false);
      assert.match(vague.path, /Assets/);
    } finally {
      rmSync(dirname(island), { recursive: true, force: true });
    }
  });

  it('fails closed when the island is missing', async () => {
    const scan = await prepareFabSource({ mode: 'scan', projectPath: '/tmp/does-not-exist-fab', env: {} });
    assert.equal(scan.ok, false);
    assert.match(scan.error, /not found|required/i);
  });
});

describe('scrub + zip exclusion', () => {
  it('scrub deletes .py and leaves Saved/ Intermediate/ on disk', async () => {
    const { island } = islandTree('ScrubIsland');
    try {
      const py = writeRel(island, 'Content/Python/helper.py', 'x = 1\n');
      const saved = writeRel(island, 'Saved/Logs/editor.log', 'log\n');
      const inter = writeRel(island, 'Intermediate/Build/x.txt', 'x\n');

      const dry = await prepareFabSource({ mode: 'scrub', projectPath: island, dryRun: true, env: {} });
      assert.equal(dry.ok, true);
      assert.equal(dry.scrubbed[0].action, 'would_delete');
      assert.equal(existsSync(py), true);

      const scrub = await prepareFabSource({ mode: 'scrub', projectPath: island, env: {} });
      assert.equal(scrub.ok, true);
      assert.equal(existsSync(py), false);
      assert.equal(existsSync(saved), true);
      assert.equal(existsSync(inter), true);
      assert.ok(scrub.scrubbed.some((s) => s.path.endsWith('helper.py') && s.action === 'deleted'));
    } finally {
      rmSync(dirname(island), { recursive: true, force: true });
    }
  });

  it('zip excludes .py / Saved / Intermediate, includes project + plugin + Content, and is unprotected', async () => {
    const { island, parent, name } = islandTree('ZipIsland');
    try {
      writeRel(island, 'Content/Python/uefn_pyrelay.py', 'print(1)\n');
      writeRel(island, 'Saved/Logs/editor.log', 'log\n');
      writeRel(island, 'Intermediate/Build/x.txt', 'x\n');
      writeRel(island, 'Content/Props/SM_Box.uasset', 'asset\n');

      const outPath = join(parent, 'ZipIsland_fab_source.zip');
      const result = await prepareFabSource({
        mode: 'zip',
        projectPath: island,
        outPath,
        env: { [FAB_ZIP_HARD_GATE_ENV]: '0' },
      });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.zip.encrypted, false);
      assert.equal(result.zip.contains_one_project, true);
      assert.equal(result.hard_gate.skipped, true);
      assert.equal(result.hard_gate.wired, false);
      assert.equal(result.hard_gate.tool, 'verify_verse_calls');
      assert.equal(existsSync(outPath), true);

      const names = readZipEntryNames(readFileSync(outPath));
      assert.ok(names.includes('ZipIsland/'));
      assert.ok(names.some((n) => n.endsWith(`${name}.uefnproject`)));
      assert.ok(names.some((n) => n.endsWith(`${name}.uplugin`)));
      assert.ok(names.some((n) => n.endsWith('Content/Props/SM_Box.uasset')));
      assert.ok(names.some((n) => n.endsWith('Content/Verse/demo_device.verse')));
      assert.equal(names.some((n) => n.toLowerCase().includes('/saved/')), false);
      assert.equal(names.some((n) => n.toLowerCase().includes('/intermediate/')), false);
      assert.equal(names.some((n) => n.toLowerCase().endsWith('.py')), false);
      assert.equal(zipContainsEncryption(readFileSync(outPath)), false);
      assert.equal(existsSync(join(island, 'Content', 'Python', 'uefn_pyrelay.py')), true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('zip fail-closes on invalid or too-long paths and does not write an archive', async () => {
    const { island, parent } = islandTree('FailIsland');
    try {
      writeRel(island, 'Content/My Mesh/box.uasset', 'asset\n');
      const outPath = join(parent, 'should-not-exist.zip');
      const result = await prepareFabSource({
        mode: 'zip',
        projectPath: island,
        outPath,
        env: { [FAB_ZIP_HARD_GATE_ENV]: '0' },
      });
      assert.equal(result.ok, false);
      assert.match(result.error, /refused|blocker/i);
      assert.equal(result.zip, null);
      assert.equal(existsSync(outPath), false);
      assert.equal(result.hard_gate.skipped, true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('vague names warn but do not block zip', async () => {
    const { island, parent } = islandTree('WarnIsland');
    try {
      writeRel(island, 'Content/Assets/SM_Box.uasset', 'asset\n');
      const outPath = join(parent, 'warn.zip');
      const result = await prepareFabSource({
        mode: 'zip',
        projectPath: island,
        outPath,
        env: { [FAB_ZIP_HARD_GATE_ENV]: '0' },
      });
      assert.equal(result.ok, true, result.error);
      assert.ok(result.warnings.some((f) => f.code === 'vague_name'));
      assert.equal(existsSync(outPath), true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

function mockVerifyOk(digestVersion = 'hydra-42.10-test') {
  return {
    ok: true,
    remote: true,
    tool: 'verify_verse_calls',
    result: {
      content: [{
        type: 'text',
        text: JSON.stringify({
          digest_version: digestVersion,
          results: [{
            path: 'Content/Verse/demo_device.verse',
            status: 'verified',
            action: 'pass',
          }],
        }),
      }],
    },
  };
}

function mockVerifyReject(overrides = {}) {
  return {
    ok: true,
    remote: true,
    tool: 'verify_verse_calls',
    result: {
      digest_version: 'hydra-42.10-test',
      results: [{
        path: 'Content/Verse/demo_device.verse',
        status: 'misuse',
        action: 'escalate',
      }],
      ...overrides,
    },
  };
}

describe('verify_verse_calls hard-gate', () => {
  it('is ON by default (wired) without UEFN_FAB_ZIP_HARD_GATE=1', async () => {
    assert.equal(FAB_ZIP_HARD_GATE.wired, true);
    assert.equal(FAB_ZIP_HARD_GATE.tool, 'verify_verse_calls');
    assert.equal(FAB_ZIP_HARD_GATE.stamp, 'uefn_version');
    assert.equal(FAB_ZIP_HARD_GATE.env, FAB_ZIP_HARD_GATE_ENV);
    assert.equal(isFabZipHardGateEnabled({ env: {}, opts: {} }), true);
    assert.equal(isFabZipHardGateEnabled({ env: { [FAB_ZIP_HARD_GATE_ENV]: '1' }, opts: {} }), true);

    const src = readFileSync(join(ROOT, 'src', 'prepare-fab-source.js'), 'utf8');
    assert.match(src, /from '\.\/hosted-mcp-client\.js'/);
    assert.match(src, /verify_verse_calls/);
    assert.match(src, /uefn_version/);
    assert.match(src, /digest_version/);
    assert.match(src, /UEFN_FAB_ZIP_HARD_GATE/);
  });

  it('opts out when UEFN_FAB_ZIP_HARD_GATE is 0 / false / off / no', async () => {
    for (const value of ['0', 'false', 'off', 'no']) {
      assert.equal(
        isFabZipHardGateEnabled({ env: { [FAB_ZIP_HARD_GATE_ENV]: value }, opts: {} }),
        false,
        `expected opt-out for ${value}`,
      );
    }

    let called = false;
    const gate = await runFabZipHardGate({
      opts: {
        env: { [FAB_ZIP_HARD_GATE_ENV]: '0' },
        callHostedMcp: async () => {
          called = true;
          throw new Error('hosted verify_verse_calls must not run when opted out');
        },
      },
    });
    assert.equal(gate.ok, true);
    assert.equal(gate.skipped, true);
    assert.equal(gate.blocked, false);
    assert.equal(gate.wired, false);
    assert.match(gate.reason, /off|opt.?out|UEFN_FAB_ZIP_HARD_GATE=0/i);
    assert.equal(called, false);
  });

  it('fail-closes default zip when uefn_version is missing (no archive)', async () => {
    const { island, parent } = islandTree('GateMissingVerIsland');
    try {
      const outPath = join(parent, 'must-not-exist.zip');
      let called = false;
      const result = await prepareFabSource({
        mode: 'zip',
        projectPath: island,
        outPath,
        env: {},
        callHostedMcp: async () => {
          called = true;
          throw new Error('must not call hosted without uefn_version');
        },
      });
      assert.equal(result.ok, false);
      assert.equal(result.zip, null);
      assert.equal(existsSync(outPath), false);
      assert.equal(result.hard_gate.skipped, false);
      assert.equal(result.hard_gate.blocked, true);
      assert.equal(result.hard_gate.wired, true);
      assert.match(result.error, /uefn_version is missing/);
      assert.equal(called, false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('fail-closes zip when the verifier rejects; does not write an archive', async () => {
    const { island, parent } = islandTree('GateFailIsland');
    try {
      const outPath = join(parent, 'must-not-exist.zip');
      let hostedArgs;
      const result = await prepareFabSource({
        mode: 'zip',
        projectPath: island,
        outPath,
        env: {},
        uefnVersion: '42.10',
        callHostedMcp: async (tool, args) => {
          hostedArgs = { tool, args };
          return mockVerifyReject();
        },
      });
      assert.equal(hostedArgs.tool, 'verify_verse_calls');
      assert.equal(hostedArgs.args.uefn_version, '42.10');
      assert.equal(hostedArgs.args.mode, 'verify');
      assert.ok(hostedArgs.args.files.some((f) => f.path.endsWith('demo_device.verse') && f.source.includes('demo_device')));
      assert.equal(result.ok, false);
      assert.equal(result.zip, null);
      assert.equal(existsSync(outPath), false);
      assert.equal(result.hard_gate.skipped, false);
      assert.equal(result.hard_gate.blocked, true);
      assert.equal(result.hard_gate.wired, true);
      assert.match(result.error, /verify_verse_calls|refused|misuse/i);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('fail-closes when uefn_version is missing or unknown', async () => {
    const missing = await runFabZipHardGate({
      opts: {
        env: {},
        callHostedMcp: async () => {
          throw new Error('must not call hosted without uefn_version');
        },
      },
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.blocked, true);
    assert.match(missing.reason, /uefn_version is missing/);

    const unknown = await runFabZipHardGate({
      opts: {
        env: {},
        uefnVersion: '99.0',
        files: [],
        callHostedMcp: async () => ({
          ok: false,
          error: 'unknown uefn_version: 99.0',
        }),
      },
    });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.blocked, true);
    assert.match(unknown.reason, /unknown uefn_version/);

    const hostedError = await runFabZipHardGate({
      opts: {
        env: {},
        uefnVersion: '42.10',
        files: [],
        callHostedMcp: async () => {
          throw new Error('hosted down');
        },
      },
    });
    assert.equal(hostedError.ok, false);
    assert.equal(hostedError.blocked, true);
    assert.match(hostedError.reason, /threw|hosted down/);
  });

  it('passes through and writes the zip when the verifier okays the project', async () => {
    const { island, parent } = islandTree('GatePassIsland');
    try {
      const outPath = join(parent, 'gate-pass.zip');
      const result = await prepareFabSource({
        mode: 'zip',
        projectPath: island,
        outPath,
        env: { UEFN_VERSION: '42.10' },
        callHostedMcp: async (tool, args) => {
          assert.equal(tool, 'verify_verse_calls');
          assert.equal(args.uefn_version, '42.10');
          return mockVerifyOk('hydra-42.10-pass');
        },
      });
      assert.equal(result.ok, true, result.error);
      assert.equal(existsSync(outPath), true);
      assert.equal(result.hard_gate.skipped, false);
      assert.equal(result.hard_gate.blocked, false);
      assert.equal(result.hard_gate.ok, true);
      assert.equal(result.hard_gate.digest_version, 'hydra-42.10-pass');
      assert.equal(
        unwrapVerifyVerseCallsPayload(result.hard_gate.remote).digest_version,
        'hydra-42.10-pass',
      );
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('collects Verse sources from the scan and unwraps MCP envelopes', async () => {
    const { island, parent } = islandTree('GateFilesIsland');
    try {
      const scan = await prepareFabSource({ mode: 'scan', projectPath: island, env: {} });
      const files = collectFabVerseFiles(scan);
      assert.ok(files.some((f) => f.path === 'Content/Verse/demo_device.verse'));
      assert.match(files[0].source, /demo_device/);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('crc32 matches a known vector (ZIP integrity)', () => {
    assert.equal(crc32(Buffer.from('123456789')).toString(16), 'cbf43926');
  });
});

describe('prepare_fab_source MCP registration', () => {
  it('is registered, classified in fab, and listed in smoke', () => {
    const server = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
    const smoke = readFileSync(join(ROOT, 'scripts', 'smoke.js'), 'utf8');
    const toolsets = readFileSync(join(ROOT, 'src', 'toolsets.js'), 'utf8');
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    assert.match(server, /server\.tool\(\s*'prepare_fab_source'/);
    assert.match(server, /hard-gate is ON by default/);
    assert.match(server, /UEFN_FAB_ZIP_HARD_GATE=0/);
    assert.match(smoke, /'prepare_fab_source'/);
    assert.match(toolsets, /id: 'fab'/);
    assert.match(toolsets, /'prepare_fab_source'/);
    assert.match(readme, /prepare_fab_source/);
    assert.match(readme, /verify_verse_calls/);
    assert.match(readme, /upload-unreal-editor-for-fortnite-source-to-fab/);
  });

  it('enable_toolset(fab) exposes prepare_fab_source over MCP', async () => {
    const server = createUeFnMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'fab-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const before = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(!before.includes('prepare_fab_source'));
      const enabled = await client.callTool({ name: 'enable_toolset', arguments: { id: 'fab' } });
      const text = enabled.content?.find((c) => c.type === 'text')?.text;
      const payload = JSON.parse(text);
      assert.equal(payload.ok, true);
      assert.ok(payload.newly_enabled.includes('prepare_fab_source'));
      const after = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(after.includes('prepare_fab_source'));
    } finally {
      await client.close();
    }
  });
});
