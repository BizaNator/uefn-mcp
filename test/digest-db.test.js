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
});
