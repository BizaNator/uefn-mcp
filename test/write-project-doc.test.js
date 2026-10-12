import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import {
  inferSlugFromFiles,
  normalizePackFiles,
  resolveContentRoot,
  safeDocRelPath,
  sanitizeDocSlug,
  unwrapDesignDocPack,
  writeProjectDoc,
} from '../src/write-project-doc.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function hostedPack(overrides = {}) {
  const slug = overrides.slug || 'neon-box';
  return {
    title: 'Neon Box',
    slug,
    suggested_root: 'Content/Docs',
    count: 2,
    files: [
      {
        path: `Content/Docs/${slug}/GDD.md`,
        kind: 'gdd',
        title: 'Game design document',
        markdown: '# Neon Box — GDD\n\nOne loop.\n',
      },
      {
        path: `Content/Docs/${slug}/THEME.md`,
        kind: 'theme',
        title: 'Theme + continuity',
        markdown: '# Neon Box — theme\n',
      },
    ],
    client_follow_up: 'Hosted MCP does not write the island. Client follow-up: write_project_doc',
    ...overrides,
  };
}

function islandTree() {
  const root = mkdtempSync(join(tmpdir(), 'uefn-docs-'));
  const content = join(root, 'Content');
  mkdirSync(content, { recursive: true });
  return { island: root, content };
}

describe('write_project_doc pack unwrap (VISL-453)', () => {
  it('accepts the hosted write_design_doc shape and call_hosted_mcp envelopes', () => {
    const pack = hostedPack();
    assert.equal(unwrapDesignDocPack(pack).slug, 'neon-box');
    assert.equal(unwrapDesignDocPack(JSON.stringify(pack)).slug, 'neon-box');
    assert.equal(
      unwrapDesignDocPack({
        ok: true,
        remote: true,
        result: { content: [{ type: 'text', text: JSON.stringify(pack) }] },
      }).slug,
      'neon-box',
    );
    assert.equal(normalizePackFiles(pack).length, 2);
    assert.equal(inferSlugFromFiles(pack.files), 'neon-box');
  });

  it('rejects unsafe slugs and only maps .md under Content/Docs/<slug>/', () => {
    assert.equal(sanitizeDocSlug('neon-box'), 'neon-box');
    assert.equal(sanitizeDocSlug('../evil'), '');
    assert.equal(sanitizeDocSlug('foo/bar'), '');
    assert.equal(safeDocRelPath('Content/Docs/neon-box/GDD.md', 'neon-box').rel, 'GDD.md');
    assert.equal(safeDocRelPath('GDD.md', 'neon-box').ok, true);
    assert.equal(safeDocRelPath('../GDD.md', 'neon-box').ok, false);
    assert.equal(safeDocRelPath('C:/Windows/GDD.md', 'neon-box').ok, false);
    assert.equal(safeDocRelPath('/etc/passwd.md', 'neon-box').ok, false);
    assert.equal(safeDocRelPath('Content/Docs/neon-box/../../../Windows/evil.md', 'neon-box').ok, false);
    assert.equal(safeDocRelPath('notes.txt', 'neon-box').error, 'only .md files are written');
  });

  it('resolves UEFN_CONTENT_ROOT then island Content/', () => {
    assert.equal(
      resolveContentRoot({ contentRoot: '/tmp/island/Content', env: {} }),
      resolve('/tmp/island/Content'),
    );
    const env = { UEFN_PROJECT_PATH: '/tmp/MyIsland' };
    assert.match(resolveContentRoot({ env }), /MyIsland[/\\]Content$/);
    assert.equal(resolveContentRoot({ env: {} }), '');
  });
});

describe('write_project_doc island writes', () => {
  it('dry-run reports planned GDD.md / THEME.md without creating files', () => {
    const { content } = islandTree();
    const result = writeProjectDoc({
      pack: hostedPack(),
      contentRoot: content,
      dryRun: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.dry_run, true);
    assert.equal(result.slug, 'neon-box');
    assert.equal(result.written.length, 2);
    assert.ok(result.written.every((f) => f.action === 'would_write'));
    assert.equal(existsSync(join(content, 'Docs', 'neon-box', 'GDD.md')), false);
  });

  it('writes only .md under Content/Docs/<slug>/ and skips escapes', () => {
    const { island, content } = islandTree();
    const pack = hostedPack({
      files: [
        ...hostedPack().files,
        { path: '../SECRET.md', markdown: 'nope' },
        { path: 'Content/Docs/neon-box/readme.txt', markdown: 'not md' },
        { path: 'Content/Docs/neon-box/notes/PLAY_LOOP.md', markdown: '# loop\n' },
      ],
    });
    const result = writeProjectDoc({
      pack,
      projectPath: island,
      env: {},
      dryRun: false,
    });
    assert.equal(result.ok, true);
    assert.equal(result.dry_run, false);
    assert.equal(result.content_root, content);
    const gdd = join(content, 'Docs', 'neon-box', 'GDD.md');
    const theme = join(content, 'Docs', 'neon-box', 'THEME.md');
    const loop = join(content, 'Docs', 'neon-box', 'notes', 'PLAY_LOOP.md');
    assert.equal(readFileSync(gdd, 'utf8'), '# Neon Box — GDD\n\nOne loop.\n');
    assert.equal(readFileSync(theme, 'utf8'), '# Neon Box — theme\n');
    assert.equal(readFileSync(loop, 'utf8'), '# loop\n');
    assert.ok(result.skipped.some((s) => /escape|absolute/.test(s.reason) || s.path.includes('SECRET')));
    assert.ok(result.skipped.some((s) => s.path.includes('readme.txt')));
    assert.equal(existsSync(join(content, 'SECRET.md')), false);
    assert.equal(existsSync(join(island, 'SECRET.md')), false);
  });

  it('uses UEFN_CONTENT_ROOT and refuses to write without an authored root', () => {
    const { content } = islandTree();
    const env = { UEFN_CONTENT_ROOT: content };
    const wrote = writeProjectDoc({ pack: hostedPack(), env, dryRun: false });
    assert.equal(wrote.ok, true);
    assert.equal(existsSync(join(content, 'Docs', 'neon-box', 'GDD.md')), true);

    const missing = writeProjectDoc({ pack: hostedPack(), env: {}, dryRun: false });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /UEFN_CONTENT_ROOT/);
  });

  it('is registered as a CLIENT tool', () => {
    const server = readFileSync(join(ROOT, 'src', 'server.js'), 'utf8');
    const smoke = readFileSync(join(ROOT, 'scripts', 'smoke.js'), 'utf8');
    assert.match(server, /server\.tool\(\s*'write_project_doc'/);
    assert.match(server, /write_design_doc/);
    assert.match(smoke, /'write_project_doc'/);
  });
});
