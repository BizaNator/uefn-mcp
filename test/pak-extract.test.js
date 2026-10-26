import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import { CORE_TOOLS, TOOLSETS } from '../src/toolsets.js';
import {
  PAK_EXTRACT_BUCKET,
  PAK_EXTRACT_CLASSES,
  PAK_SLUG_RE,
  buildExtractorArgs,
  extractPakIcons,
  extractorLaunch,
  formatPakExtractResult,
  pakExtractUploadUrl,
  pakResultKey,
  pathMatchesPrefix,
  resolvePakDir,
  resolvePakExtractor,
  runPakExtractor,
  slugFromAssetPath,
  validatePakExtractRequest,
} from '../src/pak-extract.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const BANNED = /\b(EROS|HYDRA|BRAINZ)\b/;

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function tempPakDirs() {
  const before = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith('uefn-mcp-pak-')));
  return {
    created() {
      return readdirSync(tmpdir()).filter((name) => name.startsWith('uefn-mcp-pak-') && !before.has(name));
    },
  };
}

describe('pak extract contract', () => {
  it('rejects a missing or unknown class and accepts the four contract classes', () => {
    for (const input of [{}, { class: '' }, { class: 'outfit' }, { class: 'Device' }, { class: 1 }]) {
      const bad = validatePakExtractRequest(input);
      assert.equal(bad.ok, false);
      assert.equal(bad.error.code, 'bad_class');
    }
    for (const cls of PAK_EXTRACT_CLASSES) {
      const ok = validatePakExtractRequest({ class: cls });
      assert.equal(ok.ok, true);
      assert.equal(ok.value.class, cls);
      assert.equal(ok.value.dry_run, false);
      assert.equal(ok.value.limit, undefined);
    }
  });

  it('enforces limit, prefix, and dry_run', () => {
    assert.equal(validatePakExtractRequest({ class: 'item', limit: 1 }).ok, true);
    assert.equal(validatePakExtractRequest({ class: 'item', limit: 500 }).value.limit, 500);
    for (const limit of [0, 501, 1.5, -1, Number.NaN]) {
      const bad = validatePakExtractRequest({ class: 'item', limit });
      assert.equal(bad.ok, false, String(limit));
      assert.equal(bad.error.code, 'bad_limit');
    }
    const prefix = 'FortniteGame/Content/UI';
    assert.equal(validatePakExtractRequest({ class: 'prop', prefix }).value.prefix, prefix);
    assert.equal(validatePakExtractRequest({ class: 'prop', prefix: 'a'.repeat(180) }).ok, true);
    assert.equal(validatePakExtractRequest({ class: 'prop', prefix: 'a'.repeat(181) }).error.code, 'bad_prefix');
    assert.equal(validatePakExtractRequest({ class: 'prop', prefix: 'Foo/../Bar' }).error.code, 'bad_prefix');
    assert.equal(validatePakExtractRequest({ class: 'prop', prefix: '..' }).error.code, 'bad_prefix');
    assert.equal(validatePakExtractRequest({ class: 'device', dry_run: true }).value.dry_run, true);
    assert.equal(validatePakExtractRequest({ class: 'device', dry_run: 'true' }).error.code, 'bad_dry_run');
    assert.equal(validatePakExtractRequest([]).error.code, 'bad_request');
  });

  it('builds slugs and verseisland-media keys', () => {
    assert.equal(PAK_EXTRACT_BUCKET, 'verseisland-media');
    assert.equal(PAK_SLUG_RE.source, '^[a-z0-9][a-z0-9-]{0,80}$');
    assert.equal(slugFromAssetPath('FortniteGame/Content/UI/T-Icon-Device-Button.uasset'), 't-icon-device-button');
    assert.equal(slugFromAssetPath('UI\\T_Icon_Baz.png'), 't-icon-baz');
    assert.equal(slugFromAssetPath('!!!'), null);
    assert.equal(slugFromAssetPath(`${'A'.repeat(90)}_Tail.uasset`), 'a'.repeat(81));
    assert.equal(pakResultKey('device', 't-icon-device-button'), 'pak-extract/device/t-icon-device-button.png');
    assert.equal(pakResultKey('device', 'a'.repeat(81)), `pak-extract/device/${'a'.repeat(81)}.png`);
    assert.equal(pakResultKey('device', 'a-'), 'pak-extract/device/a-.png');
    assert.equal(pakResultKey('device', 'a'.repeat(82)), null);
    assert.equal(pakResultKey('device', '-a'), null);
    assert.equal(pakResultKey('outfit', 'a'), null);
    assert.equal(pakResultKey('device', 'Has_Upper'), null);
    assert.equal(pathMatchesPrefix('FortniteGame/Content/UI/T-Icon-Device-Button.uasset', 'Content/UI'), true);
    assert.equal(pathMatchesPrefix('FortniteGame/Content/UI/T-Icon-Device-Button.uasset', 'T-Icon-Device'), true);
    assert.equal(pathMatchesPrefix('FortniteGame/Content/UI/T-Icon-Device-Button.uasset', 'Content/Audio'), false);
  });

  it('discovers the extractor and pak directory without a fixed machine path', () => {
    const root = mkdtempSync(join(tmpdir(), 'pak-install-'));
    const paks = join(root, 'FortniteGame', 'Content', 'Paks');
    const exe = join(root, 'FortniteGame', 'Binaries', 'Win64', 'UnrealEditorFortnite.exe');
    const extractor = join(root, 'tools', 'extract_assets.cmd');
    mkdirSync(paks, { recursive: true });
    mkdirSync(dirname(exe), { recursive: true });
    mkdirSync(dirname(extractor), { recursive: true });
    writeFileSync(exe, '');
    writeFileSync(extractor, '');
    try {
      assert.equal(resolvePakDir({ UEFN_EDITOR_EXE: exe }).dir, paks);
      assert.equal(resolvePakDir({ UEFNMCP_FORTNITE_ROOT: root }).dir, paks);
      const missing = resolvePakDir({ UEFNMCP_PAK_DIR: join(root, 'missing-paks') });
      assert.equal(missing.error.startsWith('UEFNMCP_PAK_DIR'), true);
      const found = resolvePakExtractor({
        UEFNMCP_PAK_EXTRACTOR: join('tools', 'extract_assets.cmd'),
        UEFNMCP_FORTNITE_ROOT: root,
      });
      assert.equal(found.exe, extractor);
      const folder = mkdtempSync(join(tmpdir(), 'pak-ext-'));
      writeFileSync(join(folder, 'AssetExtractor.exe'), '');
      assert.equal(resolvePakExtractor({ UEFNMCP_PAK_EXTRACTOR: folder }).exe, join(folder, 'AssetExtractor.exe'));
      rmSync(folder, { recursive: true, force: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    assert.equal(resolvePakExtractor({}).error.includes('UEFNMCP_PAK_EXTRACTOR'), true);
    assert.equal(extractorLaunch('/opt/AssetExtractor.dll', {}).command, 'dotnet');
    assert.deepEqual(extractorLaunch('/opt/AssetExtractor.dll', { UEFNMCP_DOTNET: '/opt/dotnet' }), {
      command: '/opt/dotnet',
      prefix: ['/opt/AssetExtractor.dll'],
    });
    assert.deepEqual(
      buildExtractorArgs({ cls: 'item', limit: 2, prefix: 'Foo Bar', pakDir: '/paks', dryRun: true }),
      ['--class', 'item', '--limit', '2', '--prefix', 'Foo Bar', '--paks', '/paks', '--dry-run'],
    );
    assert.equal(buildExtractorArgs({ cls: 'device', limit: 1, outDir: '/out', dryRun: false }).includes('--out'), true);
    assert.equal(buildExtractorArgs({ cls: 'device', limit: 1, outDir: '/out', dryRun: false }).includes('--dry-run'), false);
  });
});

describe('extract_pak_icons behavior', () => {
  it('dry_run lists keys and does not upload or create an output directory', async () => {
    const watch = tempPakDirs();
    let uploads = 0;
    const result = await extractPakIcons(
      { class: 'device', dry_run: true, limit: 10, prefix: 'Content/UI' },
      {
        env: {},
        fetchImpl() { uploads += 1; throw new Error('upload during dry_run'); },
        mkdtempSync() { throw new Error('dry_run created a directory'); },
        runExtractor(spec) {
          assert.equal(spec.dry_run, true);
          assert.equal(spec.limit, 10);
          return {
            ok: true,
            entries: [
              { path: 'FortniteGame/Content/UI/T-Icon-Device-Button.uasset' },
              { path: 'FortniteGame/Content/UI/!!!.uasset' },
              { path: '../escape.uasset' },
              { path: 'FortniteGame/Content/UI/Other/T-Icon-Device-Button.uasset' },
              { path: 'FortniteGame/Content/Audio/T-Icon-Skip.uasset' },
            ],
          };
        },
      },
    );
    assert.equal(result.ok, true);
    assert.equal(uploads, 0);
    assert.deepEqual(watch.created(), []);
    assert.deepEqual(result.uploaded, []);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.paths, [{
      path: 'FortniteGame/Content/UI/T-Icon-Device-Button.uasset',
      slug: 't-icon-device-button',
      key: 'pak-extract/device/t-icon-device-button.png',
    }]);
    assert.deepEqual(result.skipped.map((row) => row.reason).sort(), ['bad_path', 'bad_slug', 'duplicate_slug']);
    const formatted = formatPakExtractResult(result);
    const payload = JSON.parse(formatted.content[0].text);
    assert.equal(formatted.isError, undefined);
    assert.deepEqual(Object.keys(payload).sort(), ['dry_run', 'errors', 'paths', 'skipped', 'uploaded']);
  });

  it('uploads one PNG per slug through the hosted pak-extract path', async () => {
    const out = mkdtempSync(join(tmpdir(), 'pak-out-'));
    writeFileSync(join(out, 'T-Icon-Device-Button.png'), PNG);
    const calls = [];
    try {
      const result = await extractPakIcons(
        { class: 'character', limit: 5 },
        {
          env: {},
          url: 'https://example.test/mcp',
          token: 'test-token',
          runExtractor: () => ({
            ok: true,
            outDir: out,
            entries: [
              { path: 'FortniteGame/Content/UI/T-Icon-Device-Button.uasset', file: 'T-Icon-Device-Button.png' },
              { path: 'FortniteGame/Content/UI/Nope.uasset', file: '../secret.png' },
            ],
          }),
          async fetchImpl(url, init) {
            calls.push({ url, init });
            return {
              status: 201,
              async text() { return JSON.stringify({ key: 'pak-extract/character/t-icon-device-button.png' }); },
            };
          },
          rmSync() {},
        },
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://example.test/mcp-api/pak-extract/character/t-icon-device-button');
      assert.equal(calls[0].init.method, 'POST');
      assert.equal(calls[0].init.headers.Authorization, 'Bearer test-token');
      assert.equal(calls[0].init.headers['Content-Type'], 'image/png');
      assert.equal(calls[0].init.redirect, 'manual');
      assert.ok(calls[0].init.body.equals(PNG));
      assert.deepEqual(result.uploaded, [{
        path: 'FortniteGame/Content/UI/T-Icon-Device-Button.uasset',
        slug: 't-icon-device-button',
        key: 'pak-extract/character/t-icon-device-button.png',
      }]);
      assert.equal(result.skipped.some((row) => row.reason === 'bad_path'), true);
      assert.deepEqual(result.errors, []);
      assert.equal(pakExtractUploadUrl('https://example.test/mcp', 'device', 'a'), 'https://example.test/mcp-api/pak-extract/device/a');
      assert.equal(pakExtractUploadUrl('https://example.test/mcp', 'outfit', 'a'), null);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('counts an existing object as skipped and a hosted rejection as an error', async () => {
    const out = mkdtempSync(join(tmpdir(), 'pak-out-'));
    writeFileSync(join(out, 'button.png'), PNG);
    writeFileSync(join(out, 'other.png'), PNG);
    try {
      const result = await extractPakIcons(
        { class: 'item' },
        {
          env: {},
          url: 'https://example.test/mcp',
          token: 'tok',
          runExtractor: () => ({
            ok: true,
            outDir: out,
            entries: [
              { path: 'UI/Button.uasset', file: 'button.png' },
              { path: 'UI/Other.uasset', file: 'other.png' },
            ],
          }),
          async fetchImpl(url) {
            if (String(url).endsWith('/button')) {
              return { status: 409, async text() { return JSON.stringify({ error: { message: 'exists' } }); } };
            }
            return { status: 500, async text() { return JSON.stringify({ error: { message: 'nope' } }); } };
          },
          rmSync() {},
        },
      );
      assert.deepEqual(result.uploaded, []);
      assert.equal(result.skipped[0].reason, 'exists');
      assert.equal(result.skipped[0].key, 'pak-extract/item/button.png');
      assert.equal(result.errors[0].message, 'nope');
      const formatted = formatPakExtractResult(result);
      assert.equal(formatted.isError, true);
      const payload = JSON.parse(formatted.content[0].text);
      assert.deepEqual(Object.keys(payload).sort(), ['errors', 'skipped', 'uploaded']);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('refuses a hosted key that is not pakResultKey', async () => {
    const out = mkdtempSync(join(tmpdir(), 'pak-out-'));
    writeFileSync(join(out, 'button.png'), PNG);
    try {
      const result = await extractPakIcons(
        { class: 'prop' },
        {
          env: {},
          url: 'https://example.test/mcp',
          token: 'tok',
          runExtractor: () => ({
            ok: true,
            outDir: out,
            entries: [{ path: 'UI/Button.uasset', file: 'button.png' }],
          }),
          async fetchImpl() {
            return { status: 201, async text() { return JSON.stringify({ key: 'other/button.png' }); } };
          },
          rmSync() {},
        },
      );
      assert.deepEqual(result.uploaded, []);
      assert.match(result.errors[0].message, /pak-extract\/prop\/button\.png/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('dry_run through a fake extractor writes nothing and keeps the aes key off argv', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pak-fake-'));
    const script = join(dir, 'extract.mjs');
    const secret = 'aes-secret-do-not-leak';
    writeFileSync(script, `
const args = process.argv.slice(2);
if (args.some((arg) => arg.includes(process.env.UEFNMCP_PAK_AES || ''))) {
  console.error('aes on argv');
  process.exit(3);
}
if (args.includes('--dry-run')) {
  if (args.includes('--out')) {
    console.error('dry-run received --out');
    process.exit(2);
  }
  process.stdout.write(JSON.stringify({ paths: ['FortniteGame/Content/UI/T-Icon-Device-Button.uasset'] }));
  process.exit(0);
}
process.exit(2);
`);
    const watch = tempPakDirs();
    try {
      const result = await extractPakIcons(
        { class: 'device', dry_run: true, prefix: 'Content/UI' },
        { env: { UEFNMCP_PAK_EXTRACTOR: script, UEFNMCP_PAK_AES: secret } },
      );
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.paths[0].key, 'pak-extract/device/t-icon-device-button.png');
      assert.deepEqual(watch.created(), []);
      assert.equal(JSON.stringify(result).includes(secret), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a real extractor run uploads the png and deletes the staging directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pak-fake-'));
    const script = join(dir, 'extract.mjs');
    const marker = join(dir, 'marker.json');
    writeFileSync(script, `
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const out = outAt === -1 ? '' : args[outAt + 1];
writeFileSync(process.env.PAK_TEST_MARKER, JSON.stringify({ args, out }));
if (args.includes('--dry-run') || !out) process.exit(2);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'T-Icon-Device-Button.png'), Buffer.from('89504e470d0a1a0a00000000', 'hex'));
process.stdout.write(JSON.stringify({ icons: [{ path: 'FortniteGame/Content/UI/T-Icon-Device-Button.uasset', file: 'T-Icon-Device-Button.png' }] }));
`);
    try {
      const result = await extractPakIcons(
        { class: 'device', limit: 1 },
        {
          env: { UEFNMCP_PAK_EXTRACTOR: script, PAK_TEST_MARKER: marker },
          url: 'https://example.test/mcp',
          token: 'tok',
          async fetchImpl() {
            return { status: 200, async text() { return ''; } };
          },
        },
      );
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.uploaded[0].key, 'pak-extract/device/t-icon-device-button.png');
      const recorded = JSON.parse(readFileSync(marker, 'utf8'));
      assert.equal(recorded.args.includes('--dry-run'), false);
      assert.equal(recorded.args.includes('--out'), true);
      assert.equal(existsSync(recorded.out), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('redacts the aes value from an extractor failure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pak-fake-'));
    const script = join(dir, 'fail.mjs');
    const secret = 'super-secret-aes-value';
    writeFileSync(script, 'console.error(process.env.UEFNMCP_PAK_AES); process.exit(1);\n');
    try {
      const result = runPakExtractor(
        { class: 'device', limit: 1, dryRun: true },
        { UEFNMCP_PAK_EXTRACTOR: script, UEFNMCP_PAK_AES: secret },
      );
      assert.equal(result.ok, false);
      assert.equal(result.error.message.includes(secret), false);
      assert.match(result.error.message, /redacted/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not create a staging directory when the extractor is only listing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pak-fake-'));
    const script = join(dir, 'list.mjs');
    writeFileSync(script, `
if (process.argv.includes('--out')) process.exit(2);
process.stdout.write(JSON.stringify({ paths: [] }));
`);
    let made = false;
    try {
      const result = runPakExtractor(
        { class: 'prop', limit: 1, dryRun: true },
        { UEFNMCP_PAK_EXTRACTOR: script },
        { mkdtempSync() { made = true; throw new Error('mkdir'); } },
      );
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(made, false);
      assert.deepEqual(result.entries, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('extract_pak_icons registration', () => {
  it('is a scene tool and not part of the always-on core', () => {
    const scene = TOOLSETS.find((row) => row.id === 'scene');
    assert.ok(scene.tools.includes('extract_pak_icons'));
    assert.equal(CORE_TOOLS.includes('extract_pak_icons'), false);
    assert.match(read('scripts/smoke.js'), /'extract_pak_icons'/);
    assert.match(read('src/server.js'), /server\.tool\(\s*'extract_pak_icons'/);
    assert.match(read('src/server.js'), /z\.enum\(\['device', 'character', 'item', 'prop'\]\)/);
    for (const rel of [
      'src/pak-extract.js',
      'skills/uefn-scene-building/SKILL.md',
      'plugins/uefnmcp/skills/uefn-scene-building/SKILL.md',
    ]) {
      assert.doesNotMatch(read(rel), BANNED, rel);
    }
    assert.equal(statSync(join(ROOT, 'src/pak-extract.js')).isFile(), true);
  });

  it('is listed when scene is enabled and rejects an unnamed class', async () => {
    const server = createUeFnMcpServer({ toolsets: 'all' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'pak-extract-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const tools = (await client.listTools()).tools;
      const tool = tools.find((row) => row.name === 'extract_pak_icons');
      assert.ok(tool);
      assert.deepEqual(tool.inputSchema.properties.class.enum, [...PAK_EXTRACT_CLASSES]);
      assert.ok(tool.inputSchema.required.includes('class'));
      const core = createUeFnMcpServer({ toolsets: 'core' });
      const [coreClientTransport, coreServerTransport] = InMemoryTransport.createLinkedPair();
      const coreClient = new Client({ name: 'pak-core', version: '0' }, { capabilities: {} });
      await Promise.all([core.connect(coreServerTransport), coreClient.connect(coreClientTransport)]);
      try {
        const names = (await coreClient.listTools()).tools.map((row) => row.name);
        assert.equal(names.includes('extract_pak_icons'), false);
      } finally {
        await coreClient.close();
      }
      let failed = false;
      try {
        const res = await client.callTool({ name: 'extract_pak_icons', arguments: {} });
        failed = res.isError === true;
      } catch {
        failed = true;
      }
      assert.equal(failed, true);
    } finally {
      await client.close();
    }
  });
});
