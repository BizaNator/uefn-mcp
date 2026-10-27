import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PY = join(ROOT, 'client', 'local_digest_db.py');
const FIX = join(ROOT, 'test', 'fixtures');
const DIGEST_DIR = join(FIX, 'digests');
const VERSE_PROJ = join(FIX, 'verse-project');
const py = process.platform === 'win32' ? 'python' : 'python3';

function run(args, extra = {}) {
  const db = extra.db || join(mkdtempSync(join(tmpdir(), 'uefn-digest-')), 'digest.sqlite');
  const all = [
    PY, '--db', db, '--digest-dir', extra.digestDir || DIGEST_DIR,
    '--verse-project-dir', extra.verseProjectDir || VERSE_PROJ,
    '--no-settle',
    ...(extra.project ? ['--project', extra.project] : []),
    ...args,
  ];
  const r = spawnSync(py, all, { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`digest-db ${args[0]} failed: ${r.stderr || r.stdout}`);
  }
  return { db, json: JSON.parse(r.stdout) };
}

function pyEval(code) {
  const r = spawnSync(py, ['-c', code], { encoding: 'utf8', cwd: ROOT });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return r.stdout;
}

describe('local digest SQLite (VISL-277)', () => {
  let db;

  before(() => {
    const indexed = run(['index'], { project: 'ProjA' });
    db = indexed.db;
    assert.equal(indexed.json.ok, true);
    assert.equal(indexed.json.index.platform.Fortnite.ok, true);
    assert.ok(indexed.json.index.platform.Fortnite.member_count > 0);
    assert.equal(indexed.json.index.assets.ok, true);
    assert.ok(indexed.json.index.assets.member_count > 0);
  });

  it('search_digest finds button_device and carries the canon caveat + build label', () => {
    const { json } = run(['search', 'button_device', '--limit', '10'], { db, project: 'ProjA' });
    assert.ok(json.canon.includes('COMPILER'));
    assert.ok(json.count >= 1);
    assert.ok(json.results.some((r) => r.name === 'button_device'));
    assert.ok(json.sources.some((s) => /41\.30/.test(s.build_label)));
  });

  it('get_symbol returns the exact class and its digest source', () => {
    const { json } = run(['get', 'button_device'], { db, project: 'ProjA' });
    assert.ok(json.symbols.some((s) => s.kind === 'class' && s.fqn.includes('button_device')));
    assert.match(json.symbols[0].source_path, /Fortnite\.digest\.verse/);
  });

  it('list_members returns Interact on button_device', () => {
    const { json } = run(['members', 'button_device'], { db, project: 'ProjA' });
    assert.ok(json.members.some((m) => m.name === 'Interact'));
  });

  it('list_modules lists Devices and AI', () => {
    const { json } = run(['modules', '--digest', 'Fortnite'], { db });
    const names = json.modules.map((m) => m.name);
    assert.ok(names.includes('Devices'));
    assert.ok(names.includes('AI'));
  });

  it('validate_symbol exists=true for trigger_device and miss note for NoSuchThing', () => {
    const ok = run(['validate', 'trigger_device'], { db }).json;
    assert.equal(ok.exists, true);
    const miss = run(['validate', 'NoSuchThing_XYZ'], { db }).json;
    assert.equal(miss.exists, false);
    assert.match(miss.miss, /not proof of absence/);
  });

  it('sql SELECT hits the same members table as search_digest', () => {
    const { json } = run([
      'sql',
      "SELECT name, kind FROM members WHERE name='button_device' LIMIT 5",
    ], { db, project: 'ProjA' });
    assert.equal(json.vector, false);
    assert.ok(json.count >= 1);
    assert.ok(json.rows.some((r) => r.name === 'button_device'));
    assert.match(json.note, /No embeddings/);
  });

  it('sql refuses writes', () => {
    const r = spawnSync(py, [
      PY, '--db', db, '--no-settle', 'sql', 'DELETE FROM members',
    ], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const json = JSON.parse(r.stdout);
    assert.equal(json.ok, false);
    assert.match(json.error, /read-only|SELECT/i);
  });

  it('list_devices returns Fortnite devices', () => {
    const { json } = run(['devices'], { db, project: 'ProjA' });
    const names = json.devices.map((d) => d.name);
    assert.ok(names.includes('button_device'));
    assert.ok(names.includes('trigger_device'));
  });

  it('Assets are per-project: ProjA sees Roughness, ProjB sees Tint, never the other', () => {
    const a = run(['get', 'Roughness'], { project: 'ProjA' }).json;
    assert.ok(a.symbols.some((s) => s.name === 'Roughness'));
    assert.equal(run(['get', 'Tint'], { project: 'ProjA' }).json.count, 0);

    const b = run(['get', 'Tint'], { project: 'ProjB' }).json;
    assert.ok(b.symbols.some((s) => s.name === 'Tint'));
    assert.equal(run(['get', 'Roughness'], { project: 'ProjB' }).json.count, 0);
  });

  it('refuses Published-Assets paths', () => {
    const out = pyEval(`
from client.local_digest_db import refuse_published_assets
try:
    refuse_published_assets(r'C:/x/ProjA-Published-Assets/Assets.digest.verse')
    print('FAIL')
except ValueError as e:
    print('OK' if 'Published-Assets' in str(e) else 'FAIL')
`);
    assert.match(out, /OK/);
  });

  it('truncated digest parses without raising (hash-settle is the guard)', () => {
    const dest = join(DIGEST_DIR, 'FortniteGame', 'Fortnite', 'Fortnite.digest.verse');
    const out = pyEval(`
from client.local_digest_db import parse_digest_text
from pathlib import Path
text = Path(${JSON.stringify(dest)}).read_text()
full = parse_digest_text(text, 'Fortnite')
cut = parse_digest_text(text[: max(40, len(text)//4)], 'Fortnite')
assert len(full) > len(cut)
print('OK')
`);
    assert.match(out, /OK/);
  });

  it('hash-settle rejects a file that changes between samples', () => {
    const dir = mkdtempSync(join(tmpdir(), 'settle-'));
    const f = join(dir, 'Assets.digest.verse');
    writeFileSync(f, 'one');
    const out = pyEval(`
import time, threading
from pathlib import Path
from client.local_digest_db import hash_settle
p = Path(${JSON.stringify(f)})
def mutate():
    time.sleep(0.05)
    p.write_text('two-different')
t = threading.Thread(target=mutate)
t.start()
h = hash_settle(p, gap=0.15)
t.join()
print('NONE' if h is None else 'HASH')
`);
    assert.match(out, /NONE/);
  });

  it('legitimate shrink is accepted (do not freeze the index)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'shrink-'));
    const digestDir = join(dir, 'd');
    mkdirSync(join(digestDir, 'FortniteGame', 'Fortnite'), { recursive: true });
    mkdirSync(join(digestDir, 'FortniteGame', 'Verse'), { recursive: true });
    mkdirSync(join(digestDir, 'FortniteGame', 'UnrealEngine'), { recursive: true });
    const dest = join(digestDir, 'FortniteGame', 'Fortnite', 'Fortnite.digest.verse');
    writeFileSync(dest, readFileSync(join(DIGEST_DIR, 'FortniteGame', 'Fortnite', 'Fortnite.digest.verse'), 'utf8'));
    writeFileSync(join(digestDir, 'FortniteGame', 'Verse', 'Verse.digest.verse'), '# Generated from build: x\n');
    writeFileSync(join(digestDir, 'FortniteGame', 'UnrealEngine', 'UnrealEngine.digest.verse'), '# Generated from build: x\n');
    const first = run(['index'], { digestDir });
    const n1 = first.json.index.platform.Fortnite.member_count;
    writeFileSync(dest, `# Generated from build: ++Fortnite+Release-41.30-CL-55979764
Devices<public> := module {
  only_device<native><public> := class {}
}
`);
    const second = run(['index'], { db: first.db, digestDir });
    const n2 = second.json.index.platform.Fortnite.member_count;
    assert.ok(n2 < n1, `expected shrink ${n1} -> ${n2}`);
    assert.equal(second.json.index.platform.Fortnite.ok, true);
  });

  it('diagnostic <#> block does not hide following decls', () => {
    const { json } = run(['get', 'MakeColorFromHex'], { db });
    assert.ok(json.symbols.some((s) => s.name === 'MakeColorFromHex'));
  });

  it('derive_project_name uses PATH basename and walks Content/Verse', () => {
    const out = pyEval(`
from client.local_digest_db import derive_project_name
assert derive_project_name(env={"UEFN_PROJECT_NAME": "NamedIsle"}) == "NamedIsle"
assert derive_project_name(env={"UEFN_PROJECT_PATH": "C:/GameDev/UEFN/Template_CharacterCamerasAndNPCs"}) == "Template_CharacterCamerasAndNPCs"
assert derive_project_name(env={"UEFN_PROJECT_ROOT": "C:/Projects/UEFN/ExampleIsland/Plugins/ExampleIsland/Content/Verse"}) == "ExampleIsland"
assert derive_project_name(env={"UEFN_PROJECT_PATH": "C:/GameDev/UEFN/MyIsland/Content/Verse"}) == "MyIsland"
print("OK")
`);
    assert.match(out, /OK/);
  });

  it('prefers VerseProject/<project> over the first sibling when UEFN_PROJECT_PATH is set', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-digest-pref-'));
    const local = join(tmp, 'AppData', 'Local');
    const vpd = join(local, 'UnrealEditorFortnite', 'Saved', 'VerseProject');
    const first = join(vpd, 'Animations_RinBear_Pack');
    const ours = 'Template_CharacterCamerasAndNPCs';
    const pinned = join(vpd, ours);
    const island = join(tmp, 'UEFN', ours);
    mkdirSync(join(first, 'Fortnite'), { recursive: true });
    mkdirSync(join(first, 'Verse'), { recursive: true });
    mkdirSync(join(first, 'UnrealEngine'), { recursive: true });
    mkdirSync(join(pinned, 'Fortnite'), { recursive: true });
    mkdirSync(join(pinned, 'Verse'), { recursive: true });
    mkdirSync(join(pinned, 'UnrealEngine'), { recursive: true });
    mkdirSync(join(pinned, `${ours}-Assets`), { recursive: true });
    mkdirSync(island, { recursive: true });
    writeFileSync(join(first, 'Fortnite', 'Fortnite.digest.verse'), '# Generated from build: ++Fortnite+Release-41.20-CL-1\nWrongPack<public> := module {}\n');
    writeFileSync(join(first, 'Verse', 'Verse.digest.verse'), '# Generated from build: old\n');
    writeFileSync(join(first, 'UnrealEngine', 'UnrealEngine.digest.verse'), '# Generated from build: old\n');
    writeFileSync(join(pinned, 'Fortnite', 'Fortnite.digest.verse'), '# Generated from build: ++Fortnite+Release-41.30-CL-2\nRightIsle<public> := module {}\n');
    writeFileSync(join(pinned, 'Verse', 'Verse.digest.verse'), '# Generated from build: new\n');
    writeFileSync(join(pinned, 'UnrealEngine', 'UnrealEngine.digest.verse'), '# Generated from build: new\n');
    writeFileSync(join(pinned, `${ours}-Assets`, 'Assets.digest.verse'), '# Generated from build: new\nIsleAssets<public> := module {}\n');

    const env = {
      ...process.env,
      LOCALAPPDATA: local,
      UEFN_PROJECT_PATH: island,
    };
    delete env.UEFN_DIGEST_DIR;
    delete env.UEFN_PROJECT_NAME;
    delete env.UEFN_VERSE_PROJECT_DIR;
    delete env.UEFN_PROJECT;

    const r = spawnSync(py, [PY, 'discover'], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const json = JSON.parse(r.stdout);
    assert.match(json.platform.Fortnite, /Template_CharacterCamerasAndNPCs/);
    assert.doesNotMatch(json.platform.Fortnite, /Animations_RinBear_Pack/);
    assert.match(json.assets, /Template_CharacterCamerasAndNPCs-Assets/);

    const prefer = pyEval(`
from pathlib import Path
from client.local_digest_db import discover_platform_digests, _prefer_project_roots
vpd = Path(${JSON.stringify(vpd)})
ordered = _prefer_project_roots([vpd], "Template_CharacterCamerasAndNPCs")
assert ordered[0] == vpd / "Template_CharacterCamerasAndNPCs"
found = discover_platform_digests([vpd], prefer_project="Template_CharacterCamerasAndNPCs")
assert "Template_CharacterCamerasAndNPCs" in str(found["Fortnite"])
assert "Animations_RinBear_Pack" not in str(found["Fortnite"])
print("OK")
`);
    assert.match(prefer, /OK/);
  });

  it('prefers Digests/BuiltIn over the legacy <Digest> sibling (VISL-443)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-digest-builtin-'));
    const project = 'IsleBuiltIn';
    const root = join(tmp, project);
    for (const name of ['Fortnite', 'Verse', 'UnrealEngine']) {
      mkdirSync(join(root, name), { recursive: true });
      mkdirSync(join(root, 'Digests', 'BuiltIn', name), { recursive: true });
    }
    mkdirSync(join(root, `${project}-Assets`), { recursive: true });
    writeFileSync(join(root, 'Fortnite', 'Fortnite.digest.verse'),
      '# Generated from build: ++Fortnite+Release-41.30-CL-1\nStalePack<public> := module {}\n');
    writeFileSync(join(root, 'Verse', 'Verse.digest.verse'), '# Generated from build: stale\n');
    writeFileSync(join(root, 'UnrealEngine', 'UnrealEngine.digest.verse'), '# Generated from build: stale\n');
    writeFileSync(join(root, 'Digests', 'BuiltIn', 'Fortnite', 'Fortnite.digest.verse'),
      '# Generated from build: ++Fortnite+Release-42.10-CL-2\nFreshPack<public> := module {}\n');
    writeFileSync(join(root, 'Digests', 'BuiltIn', 'Verse', 'Verse.digest.verse'), '# Generated from build: fresh\n');
    writeFileSync(join(root, 'Digests', 'BuiltIn', 'UnrealEngine', 'UnrealEngine.digest.verse'), '# Generated from build: fresh\n');
    writeFileSync(join(root, `${project}-Assets`, 'Assets.digest.verse'),
      '# Generated from build: ++Fortnite+Release-41.30-CL-1\nIsleAssets<public> := module {}\n');

    const discovered = run(['discover'], { digestDir: root, verseProjectDir: tmp, project }).json;
    assert.match(discovered.platform.Fortnite, /Digests[\\/]+BuiltIn[\\/]+Fortnite/);
    assert.doesNotMatch(discovered.platform.Fortnite, /[\\/]IsleBuiltIn[\\/]Fortnite[\\/]Fortnite/);
    assert.equal(discovered.platform_layout.Fortnite, 'builtin');
    assert.equal(discovered.platform_layout.Verse, 'builtin');
    assert.equal(discovered.platform_layout.UnrealEngine, 'builtin');
    assert.equal(discovered.assets_refresh.rewritten_by_verse_compile, false);
    assert.match(discovered.assets_refresh.note, /Verse-only compile/);

    const indexed = run(['index'], { digestDir: root, verseProjectDir: tmp, project });
    assert.equal(indexed.json.ok, true);
    assert.equal(indexed.json.platform_layout.Fortnite, 'builtin');
    assert.match(indexed.json.index.platform.Fortnite.source_path, /Digests[\\/]+BuiltIn/);
    assert.match(indexed.json.index.platform.Fortnite.build_label, /42\.10/);
    assert.equal(indexed.json.assets_refresh.rewritten_by_verse_compile, false);

    const got = run(['get', 'FreshPack'], { db: indexed.db, digestDir: root, verseProjectDir: tmp, project }).json;
    assert.ok(got.symbols.some((s) => s.name === 'FreshPack'));
    assert.equal(run(['get', 'StalePack'], { db: indexed.db, digestDir: root, verseProjectDir: tmp, project }).json.count, 0);
  });

  it('still finds the legacy <Digest> layout when BuiltIn is absent', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-digest-legacy-'));
    const project = 'IsleLegacy';
    const root = join(tmp, project);
    mkdirSync(join(root, 'Fortnite'), { recursive: true });
    mkdirSync(join(root, 'Verse'), { recursive: true });
    mkdirSync(join(root, 'UnrealEngine'), { recursive: true });
    writeFileSync(join(root, 'Fortnite', 'Fortnite.digest.verse'),
      '# Generated from build: ++Fortnite+Release-41.30-CL-1\nLegacyOnly<public> := module {}\n');
    writeFileSync(join(root, 'Verse', 'Verse.digest.verse'), '# Generated from build: legacy\n');
    writeFileSync(join(root, 'UnrealEngine', 'UnrealEngine.digest.verse'), '# Generated from build: legacy\n');

    const discovered = run(['discover'], { digestDir: root, project }).json;
    assert.match(discovered.platform.Fortnite, /IsleLegacy[\\/]+Fortnite[\\/]+Fortnite\.digest\.verse/);
    assert.equal(discovered.platform_layout.Fortnite, 'legacy');

    const indexed = run(['index'], { digestDir: root, project });
    assert.equal(indexed.json.platform_layout.Fortnite, 'legacy');
    assert.match(indexed.json.index.platform.Fortnite.source_path, /IsleLegacy[\\/]+Fortnite/);
    const got = run(['get', 'LegacyOnly'], { db: indexed.db, digestDir: root, project }).json;
    assert.ok(got.symbols.some((s) => s.name === 'LegacyOnly'));
  });

  it('reconciles source_path from legacy to BuiltIn when content_hash is unchanged', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-digest-reconcile-'));
    const project = 'IsleMove';
    const root = join(tmp, project);
    mkdirSync(join(root, 'Fortnite'), { recursive: true });
    mkdirSync(join(root, 'Verse'), { recursive: true });
    mkdirSync(join(root, 'UnrealEngine'), { recursive: true });
    const body = '# Generated from build: ++Fortnite+Release-42.10-CL-9\nMovedPack<public> := module {}\n';
    writeFileSync(join(root, 'Fortnite', 'Fortnite.digest.verse'), body);
    writeFileSync(join(root, 'Verse', 'Verse.digest.verse'), '# Generated from build: x\n');
    writeFileSync(join(root, 'UnrealEngine', 'UnrealEngine.digest.verse'), '# Generated from build: x\n');

    const first = run(['index'], { digestDir: root, project });
    assert.equal(first.json.platform_layout.Fortnite, 'legacy');

    mkdirSync(join(root, 'Digests', 'BuiltIn', 'Fortnite'), { recursive: true });
    mkdirSync(join(root, 'Digests', 'BuiltIn', 'Verse'), { recursive: true });
    mkdirSync(join(root, 'Digests', 'BuiltIn', 'UnrealEngine'), { recursive: true });
    writeFileSync(join(root, 'Digests', 'BuiltIn', 'Fortnite', 'Fortnite.digest.verse'), body);
    writeFileSync(join(root, 'Digests', 'BuiltIn', 'Verse', 'Verse.digest.verse'), '# Generated from build: x\n');
    writeFileSync(join(root, 'Digests', 'BuiltIn', 'UnrealEngine', 'UnrealEngine.digest.verse'), '# Generated from build: x\n');

    const second = run(['index'], { db: first.db, digestDir: root, project });
    assert.equal(second.json.index.platform.Fortnite.unchanged, true);
    assert.equal(second.json.index.platform.Fortnite.path_reconciled, true);
    assert.match(second.json.index.platform.Fortnite.source_path, /Digests[\\/]+BuiltIn/);
    assert.equal(second.json.platform_layout.Fortnite, 'builtin');
  });
});

describe('digest-db Node wrapper (VISL-443)', { concurrency: false }, () => {
  it('reindexDigests hits the same index path and is a hash no-op on the second call', async () => {
    const { reindexDigests, reindexDigestsAfterCompile } = await import('../src/digest-db.js');
    const db = join(mkdtempSync(join(tmpdir(), 'uefn-digest-js-')), 'digest.sqlite');
    const opts = {
      db,
      digestDir: DIGEST_DIR,
      verseProjectDir: VERSE_PROJ,
      project: 'ProjA',
      noSettle: true,
    };
    const first = await reindexDigests(opts);
    assert.equal(first.ok, true);
    assert.ok(first.index.platform.Fortnite.member_count > 0);
    assert.equal(first.assets_refresh.rewritten_by_verse_compile, false);

    const second = await reindexDigestsAfterCompile(opts);
    assert.equal(second.ok, true);
    assert.equal(second.index.platform.Fortnite.unchanged, true);
  });

  it('reindexDigestsAfterCompile returns ok:false instead of throwing', async () => {
    const { reindexDigestsAfterCompile } = await import('../src/digest-db.js');
    const prev = process.env.UEFN_DIGEST_PYTHON;
    process.env.UEFN_DIGEST_PYTHON = 'not-a-real-python-visl443';
    try {
      const out = await reindexDigestsAfterCompile({ timeoutMs: 4000 });
      assert.equal(out.ok, false);
      assert.ok(out.error);
    } finally {
      if (prev === undefined) delete process.env.UEFN_DIGEST_PYTHON;
      else process.env.UEFN_DIGEST_PYTHON = prev;
    }
  });
});
