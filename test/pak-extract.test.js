import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'http';
import { spawn } from 'child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import { CORE_TOOLS, TOOLSETS } from '../src/toolsets.js';
import {
  PAK_SLUG_RE,
  MAX_PNG_BYTES,
  PNG_MAGIC,
  extractPakIcons,
  extractorArgs,
  extractorSpawnSpec,
  formatPakExtractToolResult,
  pakExtractUploadUrl,
  pakResultKey,
  parseExtractorStdout,
  pathInside,
  resolveFortnitePaks,
  resolvePakExtractor,
  resolvePakOutDir,
  selectPakIcons,
  slugFromIconName,
  validatePakExtractRequest,
} from '../src/pak-extract.js';
import { EXTRACTOR_MISSING_MESSAGE, resolveAssetExtractor } from '../client/extract_assets.mjs';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const KEY = 'uefn_sk_test';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function withServer(handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({
      method: req.method,
      pathname: url.pathname,
      params: url.searchParams,
      headers: req.headers,
      body,
    });
    await handler(req, { url, body, requests }, res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        requests,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

const listing = (icons) => ({
  status: 0,
  stdout: JSON.stringify({ icons }),
  stderr: '',
});

function runLauncher(args, env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, 'client', 'extract_assets.mjs'), ...args], {
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('close', (status) => {
      done({
        status,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });
}

describe('validatePakExtractRequest', () => {
  it('accepts a minimal class and optional fields', () => {
    const ok = validatePakExtractRequest({
      class: 'item',
      limit: 500,
      prefix: 'FortniteGame/Content/UI',
      dry_run: false,
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.value, {
      class: 'item',
      limit: 500,
      prefix: 'FortniteGame/Content/UI',
      dry_run: false,
      upload: false,
    });
    assert.equal(validatePakExtractRequest({ class: 'prop' }).value.dry_run, false);
    assert.equal(validatePakExtractRequest({ class: 'prop' }).value.upload, false);
    assert.equal(validatePakExtractRequest({ class: 'prop', upload: true }).value.upload, true);
    assert.equal(validatePakExtractRequest({ class: 'device', prefix: '' }).value.prefix, undefined);
  });

  it('rejects a missing or unknown class before any extractor work', async () => {
    for (const input of [{}, { class: 'wildlife' }, { class: 'Device' }, { class: '' }, { class: null }, { limit: 1 }]) {
      let spawned = false;
      const result = await extractPakIcons(input, {
        spawnImpl: async () => {
          spawned = true;
          return listing([]);
        },
        fetchImpl: () => {
          throw new Error('fetch');
        },
      });
      assert.equal(spawned, false, JSON.stringify(input));
      assert.equal(result.ok, false);
      assert.equal(result.errors[0].code, 'bad_request');
      assert.match(result.errors[0].message, /class must be one of/);
      assert.deepEqual(result.uploaded, []);
      assert.deepEqual(result.skipped, []);
    }
    assert.equal(validatePakExtractRequest(null).ok, false);
    assert.match(validatePakExtractRequest([]).error, /object/);
  });

  it('rejects a bad limit, prefix, or dry_run', () => {
    for (const limit of [0, -1, 501, 1.5, Number.NaN, '1', true]) {
      const result = validatePakExtractRequest({ class: 'device', limit });
      assert.equal(result.ok, false, String(limit));
      assert.match(result.error, /limit/);
    }
    assert.equal(validatePakExtractRequest({ class: 'device', limit: 1 }).ok, true);
    const dot = validatePakExtractRequest({ class: 'device', prefix: 'UI/../Icons' });
    assert.equal(dot.ok, false);
    assert.match(dot.error, /prefix/);
    const long = validatePakExtractRequest({ class: 'device', prefix: 'a'.repeat(181) });
    assert.equal(long.ok, false);
    assert.equal(validatePakExtractRequest({ class: 'device', prefix: 'a'.repeat(180) }).ok, true);
    assert.match(validatePakExtractRequest({ class: 'device', prefix: 12 }).error, /prefix/);
    assert.match(validatePakExtractRequest({ class: 'device', dry_run: 'true' }).error, /dry_run/);
    assert.match(validatePakExtractRequest({ class: 'device', dry_run: 1 }).error, /dry_run/);
    assert.match(validatePakExtractRequest({ class: 'device', upload: 'true' }).error, /upload/);
    assert.match(validatePakExtractRequest({ class: 'device', upload: 1 }).error, /upload/);
    assert.match(validatePakExtractRequest({ class: 'device', out: 'a'.repeat(1025) }).error, /out/);
    assert.equal(validatePakExtractRequest({ class: 'device', out: 'icons' }).value.out, 'icons');
  });
});

describe('pakResultKey and slugs', () => {
  it('builds verseisland-media object keys and rejects a bad slug', () => {
    assert.equal(pakResultKey('device', 'button'), 'pak-extract/device/button.png');
    assert.equal(pakResultKey('character', 'a'), 'pak-extract/character/a.png');
    assert.equal(pakResultKey('item', 'a'.repeat(81)), `pak-extract/item/${'a'.repeat(81)}.png`);
    assert.equal(PAK_SLUG_RE.test('a'.repeat(81)), true);
    assert.equal(PAK_SLUG_RE.test('a'.repeat(82)), false);
    for (const slug of ['Button', '../x', 'a_b', '-ab', '', 'a'.repeat(82), 'has space']) {
      assert.throws(() => pakResultKey('prop', slug), /slug/);
    }
    assert.throws(() => pakResultKey('outfit', 'button'), /class/);
    assert.equal(slugFromIconName('T_Icon_Button_Device.png'), 't-icon-button-device');
    assert.equal(slugFromIconName('___'), null);
    const url = pakExtractUploadUrl('https://uefnmcp.com/mcp', 'device', 'button');
    assert.equal(url, 'https://uefnmcp.com/mcp-api/pak-extract/device/button');
    const parsed = new URL(url);
    assert.equal(parsed.pathname, '/mcp-api/pak-extract/device/button');
    assert.equal(parsed.search, '');
    assert.equal(pakExtractUploadUrl('https://uefnmcp.com/mcp', 'device', '../x'), null);
    assert.equal(MAX_PNG_BYTES, 4 * 1024 * 1024);
  });

  it('filters by prefix, drops a bad slug, and honors limit', () => {
    const { chosen, skipped } = selectPakIcons([
      { slug: '!!!', source: 'UI/' },
      { source: 'UI/Icons/Button.png' },
      { slug: 'button', source: 'UI/Icons/Button2.png' },
      { slug: 'door', source: 'World/Door.png' },
      { slug: 'chest', source: 'UI/Icons/Chest.png' },
    ], { iconClass: 'device', prefix: 'UI/', limit: 1 });
    assert.equal(chosen.length, 1);
    assert.equal(chosen[0].slug, 'button');
    assert.equal(chosen[0].key, 'pak-extract/device/button.png');
    assert.ok(skipped.some((row) => row.reason === 'bad_slug'));
    assert.deepEqual(extractorArgs({
      iconClass: 'item',
      paks: '/paks',
      outDir: '/out',
      limit: 2,
      prefix: 'Athena/',
      dryRun: true,
    }), ['--class', 'item', '--paks', '/paks', '--out', '/out', '--limit', '2', '--prefix', 'Athena/', '--dry-run']);
  });

  it('parses a JSON manifest after log lines and rejects a non-listing', () => {
    const parsed = parseExtractorStdout('scanning\n{"icons":[{"slug":"door","source":"World/Door"}]}');
    assert.equal(parsed.ok, true);
    assert.equal(parsed.icons[0].slug, 'door');
    assert.equal(parseExtractorStdout('').ok, true);
    assert.equal(parseExtractorStdout('not json').ok, false);
    assert.equal(parseExtractorStdout('{"files":[]}').ok, false);
  });

  it('refuses a png path that escapes the output directory', () => {
    const root = '/tmp/pak-out';
    assert.equal(pathInside(root, '/tmp/pak-out/button.png'), true);
    assert.equal(pathInside(root, '/tmp/pak-out-evil/button.png'), false);
    assert.equal(pathInside(root, '/etc/passwd'), false);
    assert.equal(pathInside(root, root), false);
  });
});

describe('extract_pak_icons dry_run', () => {
  it('lists keys and planned paths and does not write, upload, or create an output directory', async () => {
    let fetched = false;
    let made = 0;
    const planned = join(tmpdir(), `pak-dry-${Date.now()}-absent`);
    const result = await extractPakIcons({ class: 'character', dry_run: true, limit: 2, prefix: 'Athena/', upload: true }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      outDir: planned,
      spawnImpl: async (spec) => {
        assert.equal(spec.command, '/opt/extractor/AssetExtractor');
        assert.ok(spec.args.includes('--dry-run'));
        assert.ok(spec.args.includes('--class'));
        assert.equal(spec.args[spec.args.indexOf('--class') + 1], 'character');
        assert.equal(spec.env.UEFNMCP_PAK_DRY_RUN, '1');
        assert.equal(spec.env.UEFNMCP_PAK_PREFIX, 'Athena/');
        assert.equal(existsSync(spec.outDir), false);
        return listing([
          { slug: 'ranger', source: 'Athena/Ranger' },
          { slug: 'ninja', source: 'Athena/Ninja' },
          { slug: 'other', source: 'World/Other' },
        ]);
      },
      fetchImpl: () => {
        fetched = true;
        throw new Error('fetch');
      },
      mkdtemp: async () => {
        made += 1;
        return '/should-not-run';
      },
      mkdir: async () => {
        made += 1;
      },
    });
    assert.equal(fetched, false);
    assert.equal(made, 0);
    assert.equal(result.ok, true);
    assert.equal(result.dry_run, true);
    assert.deepEqual(result.uploaded, []);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.extracted, []);
    assert.deepEqual(result.paths, [
      join(planned, 'ranger.png'),
      join(planned, 'ninja.png'),
    ]);
    assert.equal(existsSync(planned), false);
    assert.deepEqual(result.listing, [
      { slug: 'ranger', key: 'pak-extract/character/ranger.png', source: 'Athena/Ranger', path: join(planned, 'ranger.png') },
      { slug: 'ninja', key: 'pak-extract/character/ninja.png', source: 'Athena/Ninja', path: join(planned, 'ninja.png') },
    ]);
    const tool = formatPakExtractToolResult(result);
    assert.equal(tool.isError, false);
    const payload = JSON.parse(tool.content[0].text);
    assert.equal(payload.dry_run, true);
    assert.equal(payload.listing.length, 2);
    assert.equal(payload.paths.length, 2);
    assert.deepEqual(payload.extracted, []);
    assert.deepEqual(payload.uploaded, []);
    assert.equal(JSON.stringify(payload).includes('base64'), false);
  });

  it('accepts an existing output directory when dry_run writes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pak-dry-exist-'));
    writeFileSync(join(dir, 'already.txt'), 'keep');
    const result = await extractPakIcons({ class: 'device', dry_run: true }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      outDir: dir,
      spawnImpl: async () => listing([{ slug: 'button', source: 'Devices/Button' }]),
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.paths[0], join(dir, 'button.png'));
    assert.equal(existsSync(join(dir, 'button.png')), false);
    assert.equal(existsSync(join(dir, 'already.txt')), true);
  });

  it('fails when dry_run creates the output directory', async () => {
    const dir = join(tmpdir(), `pak-dry-wrote-${Date.now()}`);
    const result = await extractPakIcons({ class: 'device', dry_run: true }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      outDir: dir,
      spawnImpl: async (spec) => {
        mkdirSync(spec.outDir);
        return listing([]);
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].code, 'dry_run_wrote');
  });

  it('fails a bad class and a missing extractor without writing', async () => {
    const missing = await extractPakIcons({ class: 'device', dry_run: true }, {
      env: { UEFNMCP_PAK_EXTRACTOR: '/no/such/extractor' },
      existsSync: () => false,
      spawnImpl: async () => {
        throw new Error('spawned');
      },
      mkdtemp: async () => {
        throw new Error('mkdir');
      },
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.errors[0].code, 'extractor_missing');
    assert.equal(missing.dry_run, true);
    const unset = resolvePakExtractor({});
    assert.equal(unset.ok, false);
    assert.equal(unset.code, 'extractor_unset');
    assert.match(unset.message, /docs\/PAK-EXTRACTOR\.md/);
    assert.match(unset.message, /AssetExtractor/);
    assert.doesNotMatch(unset.message, /\b(HYDRA|BRAINZ|EROS)\b/);
  });
});

describe('extract_pak_icons upload', () => {
  it('posts each png and records uploaded, skipped, and errors', async () => {
    const srv = await withServer((_req, ctx, res) => {
      const parts = ctx.url.pathname.split('/').filter(Boolean);
      const slug = parts[3];
      assert.equal(parts[0], 'mcp-api');
      assert.equal(parts[1], 'pak-extract');
      assert.equal(parts[2], 'prop');
      assert.equal(ctx.url.search, '');
      if (slug === 'door') return json(res, 200, { key: 'pak-extract/prop/door.png', skipped: true });
      if (slug === 'bad') return json(res, 500, { error: { code: 'store_failed', message: 'nope' } });
      return json(res, 201, { key: `pak-extract/prop/${slug}.png` });
    });
    const dir = mkdtempSync(join(tmpdir(), 'pak-up-'));
    try {
      const result = await extractPakIcons({ class: 'prop', limit: 10, upload: true }, {
        extractorPath: '/opt/extractor/AssetExtractor',
        paksDir: '/opt/paks',
        url: `http://127.0.0.1:${srv.port}/mcp`,
        key: KEY,
        outDir: dir,
        spawnImpl: async (spec) => {
          assert.equal(spec.args.includes('--dry-run'), false);
          writeFileSync(join(spec.outDir, 'chest.png'), PNG);
          writeFileSync(join(spec.outDir, 'door.png'), PNG);
          writeFileSync(join(spec.outDir, 'bad.png'), PNG);
          writeFileSync(join(spec.outDir, 'note.txt'), Buffer.from('not a png'));
          return listing([
            { slug: 'chest', source: 'Props/Chest', png: join(spec.outDir, 'chest.png') },
            { slug: 'door', source: 'Props/Door', png: join(spec.outDir, 'door.png') },
            { slug: 'bad', source: 'Props/Bad', png: join(spec.outDir, 'bad.png') },
            { slug: 'note', source: 'Props/Note', png: join(spec.outDir, 'note.txt') },
            { png: join(spec.outDir, '..', 'escape.png'), source: 'Props/Escape' },
          ]);
        },
      });
      assert.equal(srv.requests.length, 3);
      const chest = srv.requests.find((req) => req.pathname === '/mcp-api/pak-extract/prop/chest');
      assert.equal(chest.method, 'POST');
      assert.equal(chest.pathname, '/mcp-api/pak-extract/prop/chest');
      assert.equal(chest.params.get('class'), null);
      assert.equal(chest.params.get('slug'), null);
      assert.equal(chest.headers.authorization, `Bearer ${KEY}`);
      assert.equal(chest.headers['content-type'], 'image/png');
      assert.deepEqual(chest.body, PNG);
      assert.deepEqual(result.uploaded, [{ slug: 'chest', key: 'pak-extract/prop/chest.png' }]);
      assert.ok(result.skipped.some((row) => row.slug === 'door' && row.reason === 'exists'));
      assert.ok(result.errors.some((row) => row.slug === 'bad' && row.code === 'store_failed'));
      assert.ok(result.errors.some((row) => row.slug === 'note' && row.code === 'not_png'));
      assert.ok(result.errors.some((row) => row.code === 'outside_out'));
      assert.equal(result.ok, true);
      assert.deepEqual(result.extracted.map((row) => row.slug).sort(), ['bad', 'chest', 'door']);
      assert.equal(existsSync(join(dir, 'chest.png')), true);
      assert.equal(JSON.stringify(result).includes(PNG.toString('base64')), false);
    } finally {
      await srv.close();
    }
  });

  it('keeps the local png after an opt-in upload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pak-keep-'));
    const result = await extractPakIcons({ class: 'item', upload: true }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      url: 'http://127.0.0.1:9/mcp',
      key: KEY,
      outDir: dir,
      fetchImpl: async () => ({
        status: 200,
        async text() {
          return JSON.stringify({ key: 'pak-extract/item/gem.png' });
        },
      }),
      spawnImpl: async (spec) => {
        writeFileSync(join(spec.outDir, 'gem.png'), PNG);
        return listing([{ slug: 'gem', source: 'Items/Gem', png: join(spec.outDir, 'gem.png') }]);
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.uploaded[0].key, 'pak-extract/item/gem.png');
    assert.equal(result.extracted[0].path, join(dir, 'gem.png'));
    assert.equal(existsSync(join(dir, 'gem.png')), true);
  });

  it('rejects a png over 4 MB before upload and posts one at the cap on the path form', async () => {
    const calls = [];
    const dir = mkdtempSync(join(tmpdir(), 'pak-cap-'));
    const atCap = Buffer.alloc(MAX_PNG_BYTES);
    PNG_MAGIC.copy(atCap);
    const over = Buffer.alloc(MAX_PNG_BYTES + 1);
    PNG_MAGIC.copy(over);
    const result = await extractPakIcons({ class: 'item', upload: true }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      url: 'https://uefnmcp.com/mcp',
      key: KEY,
      outDir: dir,
      fetchImpl: async (endpoint) => {
        calls.push(endpoint);
        const slug = new URL(endpoint).pathname.split('/').pop();
        return {
          status: 201,
          async text() {
            return JSON.stringify({ key: `pak-extract/item/${slug}.png` });
          },
        };
      },
      spawnImpl: async (spec) => {
        writeFileSync(join(spec.outDir, 'ok.png'), atCap);
        writeFileSync(join(spec.outDir, 'big.png'), over);
        return listing([
          { slug: 'ok', source: 'Items/Ok', png: join(spec.outDir, 'ok.png') },
          { slug: 'big', source: 'Items/Big', png: join(spec.outDir, 'big.png') },
        ]);
      },
    });
    assert.deepEqual(calls, ['https://uefnmcp.com/mcp-api/pak-extract/item/ok']);
    assert.equal(new URL(calls[0]).search, '');
    assert.deepEqual(result.uploaded, [{ slug: 'ok', key: 'pak-extract/item/ok.png' }]);
    const tooBig = result.errors.find((row) => row.slug === 'big');
    assert.equal(tooBig.code, 'too_large');
    assert.match(tooBig.message, new RegExp(String(MAX_PNG_BYTES)));
    assert.equal(result.extracted.some((row) => row.slug === 'big'), false);
    assert.equal(existsSync(join(dir, 'big.png')), true);
  });
});

describe('extract_pak_icons local extract', () => {
  it('accepts Sidekick and writes an icon locally without uploading', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'pak-sidekick-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const result = await extractPakIcons({ class: 'sidekick' }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      outDir: dir,
      url: 'https://uefnmcp.com/mcp',
      key: KEY,
      spawnImpl: async (spec) => {
        assert.equal(spec.args[spec.args.indexOf('--class') + 1], 'sidekick');
        const file = join(spec.outDir, 'bonesy.png');
        writeFileSync(file, PNG);
        return listing([{ slug: 'bonesy', source: '/Textures/Icons/Pets/Bonesy', png: file }]);
      },
      fetchImpl: () => { assert.fail('local extraction must not contact hosted ingress'); },
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.extracted[0].key, 'pak-extract/sidekick/bonesy.png');
    assert.deepEqual(result.uploaded, []);
    assert.deepEqual(readFileSync(join(dir, 'bonesy.png')), PNG);
  });

  it('writes pngs and does not upload when upload is omitted, even with a key', async () => {
    let fetched = false;
    const dir = mkdtempSync(join(tmpdir(), 'pak-local-'));
    const result = await extractPakIcons({ class: 'device' }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      outDir: dir,
      url: 'https://uefnmcp.com/mcp',
      key: KEY,
      spawnImpl: async (spec) => {
        assert.equal(spec.args.includes('--dry-run'), false);
        writeFileSync(join(spec.outDir, 'button.png'), PNG);
        return listing([{ slug: 'button', source: 'Devices/Button', png: join(spec.outDir, 'button.png') }]);
      },
      fetchImpl: () => {
        fetched = true;
        throw new Error('fetch');
      },
    });
    assert.equal(fetched, false);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.upload, false);
    assert.deepEqual(result.uploaded, []);
    assert.equal(result.upload_skipped, undefined);
    assert.deepEqual(result.paths, [join(dir, 'button.png')]);
    assert.equal(result.extracted[0].key, 'pak-extract/device/button.png');
    assert.equal(existsSync(join(dir, 'button.png')), true);
    const tool = formatPakExtractToolResult(result);
    const payload = JSON.parse(tool.content[0].text);
    assert.equal(payload.extracted.length, 1);
    assert.deepEqual(payload.uploaded, []);
    assert.equal(tool.isError, false);
  });

  it('skips upload without failing when the hosted route or sign-in is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pak-skip-'));
    const spawnImpl = async (spec) => {
      writeFileSync(join(spec.outDir, 'button.png'), PNG);
      return listing([{ slug: 'button', source: 'Devices/Button', png: join(spec.outDir, 'button.png') }]);
    };
    let fetched = 0;
    const fetchImpl = () => {
      fetched += 1;
      throw new Error('fetch');
    };
    const disabled = await extractPakIcons({ class: 'device', upload: true }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      outDir: dir,
      url: '',
      key: '',
      oauth: { storePath: join(dir, 'no-oauth.json') },
      spawnImpl,
      fetchImpl,
    });
    assert.equal(fetched, 0);
    assert.equal(disabled.ok, true, JSON.stringify(disabled.errors));
    assert.equal(disabled.extracted.length, 1);
    assert.deepEqual(disabled.uploaded, []);
    assert.equal(disabled.upload_skipped.code, 'hosted_disabled');
    assert.equal(existsSync(join(dir, 'button.png')), true);

    const unsigned = await extractPakIcons({ class: 'device', upload: true, out: dir }, {
      extractorPath: '/opt/extractor/AssetExtractor',
      paksDir: '/opt/paks',
      url: 'https://uefnmcp.com/mcp',
      key: '',
      oauth: { storePath: join(dir, 'no-oauth.json') },
      env: { UEFNMCP_PAK_OUT: join(dir, 'should-not-win'), UEFN_PROJECT_PATH: join(dir, 'Island.uefnproject') },
      spawnImpl,
      fetchImpl,
    });
    assert.equal(fetched, 0);
    assert.equal(unsigned.ok, true, JSON.stringify(unsigned.errors));
    assert.equal(unsigned.out, dir);
    assert.equal(unsigned.upload_skipped.code, 'no_credentials');
    assert.deepEqual(unsigned.uploaded, []);
    assert.equal(unsigned.extracted[0].path, join(dir, 'button.png'));
    const tool = formatPakExtractToolResult(unsigned);
    assert.equal(tool.isError, false);
    const payload = JSON.parse(tool.content[0].text);
    assert.equal(payload.upload_skipped.code, 'no_credentials');
    assert.equal(payload.upload, true);
  });

  it('resolves out, then UEFNMCP_PAK_OUT, then the island, then a temp directory', () => {
    const island = mkdtempSync(join(tmpdir(), 'pak-island-'));
    const projectFile = join(island, 'Island.uefnproject');
    const env = { UEFNMCP_PAK_OUT: join(island, 'from-env'), UEFN_PROJECT_PATH: projectFile };
    assert.equal(
      resolvePakOutDir({ out: join(island, 'explicit'), env, iconClass: 'device' }),
      resolve(join(island, 'explicit')),
    );
    assert.equal(
      resolvePakOutDir({ env, iconClass: 'device' }),
      resolve(join(island, 'from-env')),
    );
    assert.equal(
      resolvePakOutDir({ env: { UEFN_PROJECT_PATH: projectFile }, iconClass: 'item' }),
      resolve(island, '.uefn-mcp', 'pak-extract', 'item'),
    );
    const tmp = join(island, 'tmp');
    assert.equal(
      resolvePakOutDir({ env: {}, iconClass: 'prop', tmp }),
      resolve(tmp, 'uefn-mcp-pak-extract', 'prop'),
    );
  });
});

describe('extractor discovery without a live pak', () => {
  it('resolves a directory entrypoint and a pak path from the editor install', () => {
    const root = mkdtempSync(join(tmpdir(), 'pak-ex-'));
    writeFileSync(join(root, 'extract_assets.sh'), '#!/bin/sh\n');
    const found = resolvePakExtractor({ UEFNMCP_PAK_EXTRACTOR: root });
    assert.equal(found.ok, true);
    assert.equal(found.path, join(root, 'extract_assets.sh'));
    const install = mkdtempSync(join(tmpdir(), 'fn-install-'));
    mkdirSync(join(install, 'FortniteGame', 'Binaries', 'Win64'), { recursive: true });
    const exe = join(install, 'FortniteGame', 'Binaries', 'Win64', 'UnrealEditorFortnite-Win64-Shipping.exe');
    writeFileSync(exe, '');
    const paks = resolveFortnitePaks({ UEFN_EDITOR_EXE: exe });
    assert.equal(paks, join(install, 'FortniteGame', 'Content', 'Paks'));
    assert.equal(
      resolveFortnitePaks({ UEFNMCP_FORTNITE_PAKS: '/custom/Paks' }),
      '/custom/Paks',
    );
    const nodeSpec = extractorSpawnSpec('/tmp/extract_assets.mjs', ['--class', 'device'], {});
    assert.equal(nodeSpec.command, process.execPath);
    assert.deepEqual(nodeSpec.args, ['/tmp/extract_assets.mjs', '--class', 'device']);
  });

  it('launcher forwards to AssetExtractor and fails with obtain steps when it is missing', async () => {
    const empty = resolveAssetExtractor({ PATH: '', Path: '', UEFNMCP_PAK_EXTRACTOR: '' });
    assert.equal(empty, null);
    assert.match(EXTRACTOR_MISSING_MESSAGE, /UEFNMCP_PAK_EXTRACTOR/);
    assert.match(EXTRACTOR_MISSING_MESSAGE, /AssetExtractor/);
    assert.match(EXTRACTOR_MISSING_MESSAGE, /\.usmap/);
    assert.match(EXTRACTOR_MISSING_MESSAGE, /AES/);
    assert.match(EXTRACTOR_MISSING_MESSAGE, /docs\/PAK-EXTRACTOR\.md/);
    assert.match(EXTRACTOR_MISSING_MESSAGE, /hosted project folder/);
    assert.doesNotMatch(EXTRACTOR_MISSING_MESSAGE, /\b(HYDRA|BRAINZ|EROS)\b/);

    const root = mkdtempSync(join(tmpdir(), 'pak-launch-'));
    const outFile = join(root, 'argv.json');
    const bin = join(root, 'AssetExtractor.cjs');
    writeFileSync(bin, `#!/usr/bin/env node
const { writeFileSync } = require('fs');
writeFileSync(process.env.OUT_FILE, JSON.stringify(process.argv.slice(2)));
`);
    chmodSync(bin, 0o755);
    const found = resolveAssetExtractor({
      PATH: '',
      Path: '',
      UEFNMCP_PAK_EXTRACTOR: bin,
    });
    assert.equal(found, bin);

    const missing = await runLauncher(['--class', 'device', '--dry-run'], {
      PATH: '',
      Path: '',
      UEFNMCP_PAK_EXTRACTOR: join(root, 'missing'),
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Build it from the AssetExtractor project/);
    assert.match(missing.stderr, /does not upload/);
    assert.doesNotMatch(missing.stderr, /\b(HYDRA|BRAINZ|EROS)\b/);

    const forwarded = await runLauncher(['--class', 'device', '--dry-run'], {
      PATH: dirname(process.execPath),
      Path: dirname(process.execPath),
      UEFNMCP_PAK_EXTRACTOR: bin,
      OUT_FILE: outFile,
    });
    assert.equal(forwarded.status, 0, forwarded.stderr);
    assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), ['--class', 'device', '--dry-run']);
  });

  it('runs a local extractor script for dry_run and uploads one png', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pak-script-'));
    const paks = join(root, 'Paks');
    mkdirSync(paks);
    const script = join(root, 'extract_assets.cjs');
    writeFileSync(script, `#!/usr/bin/env node
const { writeFileSync } = require('fs');
const { join } = require('path');
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const dry = args.includes('--dry-run');
const out = flag('--out');
if (dry) {
  process.stdout.write(JSON.stringify({ icons: [{ slug: 'button', source: 'Devices/Button' }] }));
} else {
  const png = join(out, 'button.png');
  writeFileSync(png, Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  process.stdout.write(JSON.stringify({ icons: [{ slug: 'button', source: 'Devices/Button', png }] }));
}
`);
    chmodSync(script, 0o755);
    const env = {
      ...process.env,
      UEFNMCP_PAK_EXTRACTOR: script,
      UEFNMCP_FORTNITE_PAKS: paks,
    };
    const planned = join(root, 'planned');
    const dry = await extractPakIcons({ class: 'device', dry_run: true, out: planned }, {
      env,
      fetchImpl: () => {
        throw new Error('dry_run must not upload');
      },
    });
    assert.equal(dry.ok, true, JSON.stringify(dry.errors));
    assert.equal(existsSync(planned), false);
    assert.deepEqual(dry.listing, [{
      slug: 'button',
      key: 'pak-extract/device/button.png',
      source: 'Devices/Button',
      path: join(planned, 'button.png'),
    }]);
    assert.equal(dry.uploaded.length, 0);

    const localOut = join(root, 'local');
    const local = await extractPakIcons({ class: 'device', out: localOut }, {
      env,
      url: 'https://uefnmcp.com/mcp',
      key: KEY,
      timeoutMs: 15000,
      fetchImpl: () => {
        throw new Error('local extract must not upload');
      },
    });
    assert.equal(local.ok, true, JSON.stringify(local.errors));
    assert.deepEqual(local.uploaded, []);
    assert.equal(existsSync(join(localOut, 'button.png')), true);

    const srv = await withServer((_req, _ctx, res) => {
      json(res, 200, { key: 'pak-extract/device/button.png' });
    });
    try {
      const live = await extractPakIcons({ class: 'device', upload: true, out: localOut }, {
        env,
        url: `http://127.0.0.1:${srv.port}/mcp`,
        key: KEY,
        timeoutMs: 15000,
      });
      assert.equal(live.ok, true, JSON.stringify(live.errors));
      assert.deepEqual(live.uploaded, [{ slug: 'button', key: 'pak-extract/device/button.png' }]);
      assert.equal(live.extracted[0].path, join(localOut, 'button.png'));
      assert.equal(existsSync(join(localOut, 'button.png')), true);
      assert.equal(srv.requests.length, 1);
      assert.equal(srv.requests[0].pathname, '/mcp-api/pak-extract/device/button');
      assert.equal(srv.requests[0].params.toString(), '');
      assert.equal(srv.requests[0].headers['content-type'], 'image/png');
    } finally {
      await srv.close();
    }
  });
});

describe('extract_pak_icons registration', () => {
  it('is listed under the scene toolset and not the always-on core', async () => {
    const scene = TOOLSETS.find((row) => row.id === 'scene');
    assert.ok(scene.tools.includes('extract_pak_icons'));
    assert.equal(CORE_TOOLS.includes('extract_pak_icons'), false);
    const server = createUeFnMcpServer({ toolsets: 'all' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'pak-extract-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const { tools } = await client.listTools();
      const tool = tools.find((row) => row.name === 'extract_pak_icons');
      assert.ok(tool, 'extract_pak_icons missing from tools/list');
      assert.match(tool.description, /CLIENT/);
      assert.match(tool.description, /dry_run/);
      assert.match(tool.description, /\/mcp-api\/pak-extract\/<class>\/<slug>/);
      assert.match(tool.description, /4 MB/);
      assert.match(tool.description, /PAK-EXTRACTOR/);
      assert.match(tool.description, /UEFNMCP_PAK_EXTRACTOR/);
      assert.match(tool.description, /upload/);
      assert.match(tool.description, /local PNG/i);
      assert.match(tool.description, /skeletons/);
      assert.equal(tool.inputSchema.properties.class.enum.includes('device'), true);
      assert.equal(tool.inputSchema.properties.class.enum.includes('sidekick'), true);
      assert.equal(tool.inputSchema.properties.upload.type, 'boolean');
      assert.equal(tool.inputSchema.properties.out.type, 'string');
      assert.equal(tool.inputSchema.required.includes('class'), true);
      assert.equal(tool.inputSchema.required.includes('upload'), false);
      const bad = await client.callTool({ name: 'extract_pak_icons', arguments: { class: 'wildlife' } });
      assert.equal(bad.isError, true);
      const missing = await client.callTool({ name: 'extract_pak_icons', arguments: {} });
      assert.equal(missing.isError, true);
    } finally {
      await client.close();
    }
  });

  it('does not name a studio machine or a private path in the client module', () => {
    const files = [
      'src/pak-extract.js',
      'src/server.js',
      'skills/uefn-scene-building/SKILL.md',
      'skills/uefn-tool-contracts/SKILL.md',
      'docs/PAK-EXTRACTOR.md',
      'client/extract_assets.mjs',
      'client/extract_assets.sh',
      'client/extract_assets.cmd',
    ];
    const banned = [/\bEROS\b/, /\bHYDRA\b/, /\bBRAINZ\b/, /GameDev[\\/]+UEFN/];
    for (const rel of files) {
      const text = readFileSync(join(ROOT, rel), 'utf8');
      for (const pattern of banned) {
        assert.doesNotMatch(text, pattern, `${rel} matches ${pattern}`);
      }
    }
    const source = readFileSync(join(ROOT, 'src/pak-extract.js'), 'utf8');
    assert.doesNotMatch(source, /\\\\[A-Za-z]/);
    assert.doesNotMatch(readFileSync(join(ROOT, 'README.md'), 'utf8'), /\b(EROS|HYDRA|BRAINZ)\b/);
  });
});
