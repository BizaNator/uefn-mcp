import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  applyPatch,
  revertPatch,
  readKeys,
  splitLines,
  joinLines,
  bufferToBinary,
  sha256,
  IniPatchError,
} from '../src/editor-settings/ini-patch.js';
import { EDITOR_SETTINGS, resolveSetting, parseUefnVersion, pythonNameFor } from '../src/editor-settings/registry.js';
import { buildLiveReadPython, buildLiveSetPython } from '../src/editor-settings/live.js';
import { createEditorSettingsService, projectNameOf } from '../src/editor-settings/service.js';
import { EDITOR_SETTINGS_TOOLS } from '../src/editor-settings/tools.js';
import { TOOLSETS, CORE_TOOLS, DEFAULT_TOOLSETS } from '../src/toolsets.js';

const SAVE = '/Script/UnrealEd.EditorLoadingSavingSettings';
const VALK = '/Script/ValkyrieEditor.ValkyrieEditorConfig';

// Fixture with CRLF, a UTF-8 BOM, comments, odd spacing, non-ASCII bytes, an
// unrelated secret-looking key and no trailing newline.
const FIXTURE = Buffer.concat([
  Buffer.from([0xEF, 0xBB, 0xBF]),
  Buffer.from(
    ';METADATA=(Diff=true, UseCommands=true)\r\n'
    + '[/Script/Other.Thing]\r\n'
    + 'ApiToken=do-not-leak-1234\r\n'
    + '; a comment line\r\n'
    + 'Name=caf\u00e9\r\n'
    + '\r\n'
    + `[${SAVE}]\r\n`
    + 'bAutoSaveEnable = True  \r\n'
    + 'AutoSaveTimeMinutes=10\r\n'
    + '\r\n'
    + '[/Script/Last.Section]\r\n'
    + 'Tail=1',
    'latin1',
  ),
]);

function tmp() {
  return mkdtempSync(join(tmpdir(), 'uefn-es-'));
}

describe('editor settings INI patcher', () => {
  it('splitLines/joinLines round-trips any bytes', () => {
    const bin = bufferToBinary(FIXTURE);
    assert.equal(joinLines(splitLines(bin)), bin);
  });

  it('changes only the value bytes of an existing key (byte preservation)', () => {
    const bin = bufferToBinary(FIXTURE);
    const { text, edits } = applyPatch(bin, [{ section: SAVE, key: 'bAutoSaveEnable', raw: 'False' }]);
    const expected = bin.replace('bAutoSaveEnable = True  \r\n', 'bAutoSaveEnable = False\r\n');
    assert.equal(text, expected);
    assert.equal(edits[0].before.raw, ' True  ');
    assert.ok(text.startsWith('\u00EF\u00BB\u00BF;METADATA'));
    assert.ok(text.includes('Name=caf\u00e9\r\n'));
    assert.ok(text.endsWith('Tail=1'));
  });

  it('inserts a missing key inside its section without touching other lines', () => {
    const bin = bufferToBinary(FIXTURE);
    const { text } = applyPatch(bin, [{ section: '/Script/Other.Thing', key: 'Extra', raw: 'True' }]);
    assert.equal(text, bin.replace('Name=caf\u00e9\r\n', 'Name=caf\u00e9\r\nExtra=True\r\n'));
  });

  it('creates a missing section at the end and keeps the prior bytes as a prefix', () => {
    const bin = bufferToBinary(FIXTURE);
    const { text, edits } = applyPatch(bin, [{ section: VALK, key: 'bAutoSaveOnLaunch', raw: 'False' }]);
    assert.ok(text.startsWith(bin));
    assert.equal(text.slice(bin.length), `\r\n\r\n[${VALK}]\r\nbAutoSaveOnLaunch=False\r\n`);
    assert.equal(edits[0].created_section, true);
    assert.equal(readKeys(text, VALK, ['bAutoSaveOnLaunch']).values.bAutoSaveOnLaunch.raw, 'False');
  });

  it('creates a section in an empty file with CRLF', () => {
    const { text } = applyPatch('', [{ section: VALK, key: 'bAutoSaveOnLaunch', raw: 'True' }]);
    assert.equal(text, `[${VALK}]\r\nbAutoSaveOnLaunch=True\r\n`);
  });

  it('revert restores identical bytes for update, insert and section creation', () => {
    const bin = bufferToBinary(FIXTURE);
    const changes = [
      { section: SAVE, key: 'bAutoSaveEnable', raw: 'False' },
      { section: VALK, key: 'bAutoSaveOnLaunch', raw: 'False' },
      { section: VALK, key: 'bAutomaticallyLaunchClientWhenTesting', raw: 'True' },
      { section: '/Script/Last.Section', key: 'New', raw: 'True' },
    ];
    const { text, edits } = applyPatch(bin, changes);
    assert.notEqual(text, bin);
    assert.equal(revertPatch(text, edits).text, bin);
  });

  it('revert rejects a stale value unless forced', () => {
    const bin = bufferToBinary(FIXTURE);
    const { text, edits } = applyPatch(bin, [{ section: SAVE, key: 'bAutoSaveEnable', raw: 'False' }]);
    const changed = text.replace('bAutoSaveEnable = False', 'bAutoSaveEnable = True');
    assert.throws(() => revertPatch(changed, edits), (e) => e instanceof IniPatchError && e.code === 'stale_preimage');
    assert.ok(revertPatch(changed, edits, { force: true }).text.includes('bAutoSaveEnable = True  '));
  });

  it('refuses duplicate sections, duplicate keys, array syntax and UTF-16', () => {
    const dupSec = `[${SAVE}]\nbAutoSaveEnable=True\n[${SAVE}]\nX=1\n`;
    assert.throws(() => applyPatch(dupSec, [{ section: SAVE, key: 'bAutoSaveEnable', raw: 'False' }]), { code: 'duplicate_section' });
    const dupKey = `[${SAVE}]\nbAutoSaveEnable=True\nbautosaveenable=False\n`;
    assert.throws(() => applyPatch(dupKey, [{ section: SAVE, key: 'bAutoSaveEnable', raw: 'False' }]), { code: 'duplicate_key' });
    const arr = `[${SAVE}]\n+bAutoSaveEnable=True\n`;
    assert.throws(() => applyPatch(arr, [{ section: SAVE, key: 'bAutoSaveEnable', raw: 'False' }]), { code: 'unsupported_ini_syntax' });
    assert.throws(() => bufferToBinary(Buffer.from([0xFF, 0xFE, 0x5B, 0x00])), { code: 'unsupported_encoding' });
  });
});

describe('editor settings registry', () => {
  it('registers exactly the three verified 42.40 settings', () => {
    assert.deepEqual(EDITOR_SETTINGS.map((s) => `${s.section}:${s.property}`).sort(), [
      `${SAVE}:bAutoSaveEnable`,
      `${VALK}:bAutoSaveOnLaunch`,
      `${VALK}:bAutomaticallyLaunchClientWhenTesting`,
    ].sort());
    for (const s of EDITOR_SETTINGS) assert.deepEqual([...s.verified_versions], ['42.40']);
    const valk = EDITOR_SETTINGS.filter((s) => s.section === VALK);
    for (const s of valk) assert.equal(s.live_apply, 'experimental');
    assert.equal(EDITOR_SETTINGS.find((s) => s.property === 'bAutoSaveEnable').live_apply, 'verified');
    const sol = EDITOR_SETTINGS.find((s) => s.property === 'bAutoSaveOnLaunch');
    assert.match(sol.description, /untested/i);
  });

  it('resolves ids, property names and section:property; rejects unknown', () => {
    assert.equal(resolveSetting('autosave.periodic').entry.property, 'bAutoSaveEnable');
    assert.equal(resolveSetting('bautosaveonlaunch').entry.id, 'testing.save_on_launch');
    assert.equal(resolveSetting(`${VALK}:bAutomaticallyLaunchClientWhenTesting`).entry.id, 'testing.auto_launch_client');
    assert.equal(resolveSetting('bSomethingElse').code, 'unknown_setting');
  });

  it('parses UEFN versions and python names', () => {
    assert.equal(parseUefnVersion('5.7.0-123+++Fortnite+Release-42.40-CL-1'), '42.40');
    assert.equal(parseUefnVersion('42.4'), '42.40');
    assert.equal(parseUefnVersion('nonsense'), '');
    assert.equal(pythonNameFor('bAutoSaveEnable'), 'auto_save_enable');
    assert.equal(pythonNameFor('bAutomaticallyLaunchClientWhenTesting'), 'automatically_launch_client_when_testing');
    assert.equal(projectNameOf('C:\\Islands\\MyGame\\MyGame.uefnproject'), 'MyGame');
    assert.equal(projectNameOf('C:/Islands/MyGame/'), 'MyGame');
  });

  it('live Python uses the default object path and never saves', () => {
    const read = buildLiveReadPython(EDITOR_SETTINGS, [SAVE]);
    const set = buildLiveSetPython([{ class_path: SAVE, property: 'bAutoSaveEnable', value: false, expected: true }]);
    for (const code of [read, set]) {
      assert.match(code, /unreal\.get_default_object\(cls\)/);
      assert.match(code, /unreal\.load_class\(None, path\)/);
      assert.doesNotMatch(code, /save_|SaveConfig|save_config|save_dirty|save_all|save_package|save_asset/i);
    }
    assert.match(set, /stale_preimage/);
  });
});

function fixtureService(opts = {}) {
  const dir = tmp();
  const iniPath = join(dir, 'EditorPerProjectUserSettings.ini');
  if (opts.ini !== null) writeFileSync(iniPath, opts.ini ?? FIXTURE);
  const svc = createEditorSettingsService({
    env: { LOCALAPPDATA: dir },
    stateDir: join(dir, 'state'),
    runEditor: opts.runEditor || (async () => { throw new Error('relay offline'); }),
    detectRunning: async () => ({ running: opts.running ?? false, signals: {} }),
  });
  return { svc, iniPath, dir };
}

describe('editor settings service', () => {
  it('list returns three-value rows and never leaks unrelated INI lines', async () => {
    const { svc, iniPath } = fixtureService();
    const out = await svc.list({ ini_path: iniPath });
    assert.equal(out.ok, true);
    assert.equal(out.settings.length, 3);
    const auto = out.settings.find((s) => s.id === 'autosave.periodic');
    assert.equal(auto.values.persisted.status, 'set');
    assert.equal(auto.values.persisted.value, true);
    assert.equal(auto.values.engine_default, true);
    assert.equal(auto.values.effective_live.status, 'unavailable');
    const sol = out.settings.find((s) => s.id === 'testing.save_on_launch');
    assert.equal(sol.values.persisted.status, 'not_set');
    const text = JSON.stringify(out);
    assert.doesNotMatch(text, /do-not-leak|ApiToken|AutoSaveTimeMinutes|Tail=/);
    const filtered = await svc.list({ ini_path: iniPath, category: 'testing' });
    assert.equal(filtered.settings.length, 2);
    const searched = await svc.list({ ini_path: iniPath, query: 'launch client' });
    assert.deepEqual(searched.settings.map((s) => s.id), ['testing.auto_launch_client']);
  });

  it('get reports live vs persisted drift from the relay', async () => {
    const { svc, iniPath } = fixtureService({
      runEditor: async () => ({ ok: true, result: { values: [{ class_path: SAVE, property: 'bAutoSaveEnable', ok: true, value: false, python_type: 'bool' }], info: { engine_version: '+Release-42.40', project_name: 'MyGame' }, discovered: [] } }),
    });
    const out = await svc.get({ setting: 'bAutoSaveEnable', ini_path: iniPath });
    assert.equal(out.setting.values.effective_live.value, false);
    assert.equal(out.setting.values.persisted.value, true);
    assert.match(out.setting.drift, /differs/);
    const bad = await svc.get({ setting: 'bNotRegistered', ini_path: iniPath });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'unknown_setting');
  });

  it('rejects unknown properties and wrong types on preview/apply', async () => {
    const { svc, iniPath } = fixtureService();
    await assert.rejects(svc.preview({ project: 'MyGame', ini_path: iniPath, uefn_version: '42.40', patches: [{ setting: 'bAutoSaveTimeMinutes', value: true }] }), { code: 'unknown_setting' });
    await assert.rejects(svc.apply({ project: 'MyGame', ini_path: iniPath, uefn_version: '42.40', patches: [{ setting: 'autosave.periodic', value: 'false' }] }), { code: 'type_mismatch' });
    await assert.rejects(svc.apply({ ini_path: iniPath, uefn_version: '42.40', patches: [{ setting: 'autosave.periodic', value: false }] }), { code: 'project_required' });
  });

  it('preview -> apply -> restore round-trips the INI byte-for-byte with a receipt and backup', async () => {
    const { svc, iniPath } = fixtureService();
    const original = readFileSync(iniPath);
    const prev = await svc.preview({
      project: 'MyGame', ini_path: iniPath, uefn_version: '42.40',
      patches: [{ setting: 'autosave.periodic', value: false }, { setting: 'testing.save_on_launch', value: true }],
    });
    assert.equal(prev.would_apply, true);
    assert.deepEqual(readFileSync(iniPath), original, 'preview must not write');
    assert.equal(prev.next.args.expected_ini_sha256, sha256(bufferToBinary(original)));
    const applied = await svc.apply(prev.next.args);
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.saved_assets, false);
    assert.ok(applied.readback.every((r) => r.verified));
    assert.ok(existsSync(applied.backup_path));
    assert.deepEqual(readFileSync(applied.backup_path), original);
    const after = readFileSync(iniPath, 'latin1');
    assert.ok(after.includes('bAutoSaveEnable = False\r\n'));
    assert.ok(after.includes(`[${VALK}]\r\nbAutoSaveOnLaunch=True\r\n`));
    assert.ok(after.includes('ApiToken=do-not-leak-1234\r\n'));
    const receipt = JSON.parse(readFileSync(applied.receipt_path, 'utf8'));
    assert.equal(receipt.status, 'applied');
    assert.doesNotMatch(JSON.stringify(receipt), /do-not-leak/);

    const wrongProject = await svc.restore({ receipt_id: applied.receipt_id, project: 'OtherGame' });
    assert.equal(wrongProject.code, 'project_mismatch');
    const restored = await svc.restore({ receipt_id: applied.receipt_id, project: 'MyGame' });
    assert.equal(restored.ok, true, JSON.stringify(restored));
    assert.equal(restored.byte_identical_to_preimage, true);
    assert.deepEqual(readFileSync(iniPath), original);
    const again = await svc.restore({ receipt_id: applied.receipt_id, project: 'MyGame' });
    assert.equal(again.code, 'already_restored');
  });

  it('full-file backup restore works only when the INI is unchanged since apply', async () => {
    const { svc, iniPath } = fixtureService();
    const original = readFileSync(iniPath);
    const prev = await svc.preview({ project: 'MyGame', ini_path: iniPath, uefn_version: '42.40', patches: [{ setting: 'autosave.periodic', value: false }] });
    const applied = await svc.apply(prev.next.args);
    writeFileSync(iniPath, Buffer.concat([readFileSync(iniPath), Buffer.from('\r\n[/Script/New.One]\r\nA=1\r\n')]));
    const refused = await svc.restore({ receipt_id: applied.receipt_id, project: 'MyGame', use_full_backup: true });
    assert.equal(refused.code, 'stale_preimage');
    // Scoped restore still works and keeps the later unrelated change.
    const scoped = await svc.restore({ receipt_id: applied.receipt_id, project: 'MyGame' });
    assert.equal(scoped.ok, true);
    assert.equal(scoped.byte_identical_to_preimage, false);
    const now = readFileSync(iniPath, 'latin1');
    assert.ok(now.startsWith(original.toString('latin1')));
    assert.ok(now.includes('[/Script/New.One]'));
  });

  it('rejects a stale preimage (file changed after preview)', async () => {
    const { svc, iniPath } = fixtureService();
    const prev = await svc.preview({ project: 'MyGame', ini_path: iniPath, uefn_version: '42.40', patches: [{ setting: 'autosave.periodic', value: false }] });
    writeFileSync(iniPath, Buffer.concat([readFileSync(iniPath), Buffer.from('\r\n')]));
    const before = readFileSync(iniPath);
    const out = await svc.apply(prev.next.args);
    assert.equal(out.ok, false);
    assert.equal(out.code, 'stale_preimage');
    assert.deepEqual(readFileSync(iniPath), before);
    const noSha = await svc.apply({ ...prev.next.args, expected_ini_sha256: undefined });
    assert.equal(noSha.code, 'preimage_required');
    const wrongExpected = await svc.apply({ ...prev.next.args, expected_ini_sha256: sha256(bufferToBinary(before)), patches: [{ setting: 'autosave.periodic', value: false, expected: false }] });
    assert.equal(wrongExpected.code, 'stale_preimage');
  });

  it('version mismatch and unknown version block apply unless explicitly allowed', async () => {
    const { svc, iniPath } = fixtureService();
    const base = { project: 'MyGame', ini_path: iniPath, patches: [{ setting: 'autosave.periodic', value: false }] };
    const mismatch = await svc.preview({ ...base, uefn_version: '43.00' });
    assert.equal(mismatch.would_apply, false);
    assert.ok(mismatch.guards.some((g) => g.code === 'version_mismatch'));
    const sha = mismatch.ini.sha256;
    const blocked = await svc.apply({ ...base, uefn_version: '43.00', expected_ini_sha256: sha });
    assert.equal(blocked.code, 'version_mismatch');
    const unknown = await svc.apply({ ...base, expected_ini_sha256: sha });
    assert.equal(unknown.code, 'version_unknown');
    assert.deepEqual(readFileSync(iniPath), FIXTURE);
    const allowed = await svc.apply({ ...base, uefn_version: '43.00', expected_ini_sha256: sha, allow_unverified_version: true });
    assert.equal(allowed.ok, true);
    assert.ok(allowed.warnings.some((w) => /verified on 42.40/.test(w)));
  });

  it('refuses an INI patch while an editor is running', async () => {
    const { svc, iniPath } = fixtureService({ running: true });
    const base = { project: 'MyGame', ini_path: iniPath, uefn_version: '42.40', patches: [{ setting: 'autosave.periodic', value: false }] };
    const prev = await svc.preview(base);
    assert.equal(prev.would_apply, false);
    const out = await svc.apply({ ...base, expected_ini_sha256: prev.ini.sha256 });
    assert.equal(out.code, 'editor_running');
    assert.deepEqual(readFileSync(iniPath), FIXTURE);
  });

  it('live apply checks project, preimage and experimental flag, and does not touch the INI', async () => {
    const calls = [];
    let live = { [`${VALK}|bAutoSaveOnLaunch`]: true, [`${SAVE}|bAutoSaveEnable`]: true };
    const runEditor = async (code) => {
      calls.push(code);
      const info = { engine_version: '5.x+Fortnite+Release-42.40', project_name: 'MyGame' };
      if (code.includes('_ITEMS')) {
        const items = JSON.parse(JSON.parse(/_ITEMS = json\.loads\((".*")\)/.exec(code)[1]));
        const stale = items.filter((i) => live[`${i.class_path}|${i.property}`] !== i.expected);
        if (stale.length) return { ok: true, result: { ok: false, code: 'stale_preimage', stale } };
        const results = items.map((i) => { const before = live[`${i.class_path}|${i.property}`]; live[`${i.class_path}|${i.property}`] = i.value; return { class_path: i.class_path, property: i.property, before, requested: i.value, readback: i.value, verified: true }; });
        return { ok: true, result: { ok: true, results, info } };
      }
      const specs = JSON.parse(JSON.parse(/_SPECS = json\.loads\((".*")\)/.exec(code)[1]));
      return { ok: true, result: { values: specs.map((s) => ({ ...s, ok: true, value: live[`${s.class_path}|${s.property}`], python_type: 'bool' })), info, discovered: [] } };
    };
    const { svc, iniPath } = fixtureService({ runEditor, running: true });
    const base = { project: 'MyGame', mode: 'live', ini_path: iniPath, patches: [{ setting: 'testing.save_on_launch', value: false }] };
    const exp = await svc.preview(base);
    assert.ok(exp.guards.some((g) => g.code === 'experimental_live'));
    const wrong = await svc.preview({ ...base, project: 'OtherGame', allow_experimental_live: true });
    assert.ok(wrong.guards.some((g) => g.code === 'project_mismatch'));
    const prev = await svc.preview({ ...base, allow_experimental_live: true });
    assert.equal(prev.would_apply, true);
    assert.equal(prev.next.args.patches[0].expected, true);
    const out = await svc.apply({ ...prev.next.args, allow_experimental_live: true });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.results[0].experimental, true);
    assert.match(out.persisted, /not persisted/);
    assert.deepEqual(readFileSync(iniPath), FIXTURE);
    const stale = await svc.apply({ ...prev.next.args, allow_experimental_live: true });
    assert.equal(stale.code, 'stale_preimage');
    const back = await svc.restore({ receipt_id: out.receipt_id, project: 'MyGame' });
    assert.equal(back.ok, true);
    assert.equal(live[`${VALK}|bAutoSaveOnLaunch`], true);
    for (const code of calls) assert.doesNotMatch(code, /save_config|SaveConfig|save_package|save_dirty/);
  });

  it('discovery marks unregistered properties read-only and withholds non-numeric values', async () => {
    const runEditor = async () => ({ ok: true, result: { values: [], info: {}, discovered: [{ class_path: SAVE, properties: [
      { python_name: 'auto_save_enable', python_type: 'bool', value: true },
      { python_name: 'auto_save_time_minutes', python_type: 'int', value: 10 },
      { python_name: 'some_path', python_type: 'str', value: null },
    ] }] } });
    const { svc, iniPath } = fixtureService({ runEditor });
    const out = await svc.list({ ini_path: iniPath, discover: true });
    const props = out.discovered[0].properties;
    assert.equal(props.find((p) => p.python_name === 'auto_save_enable').writable, true);
    assert.equal(props.find((p) => p.python_name === 'auto_save_time_minutes').writable, false);
    assert.equal(props.find((p) => p.python_name === 'some_path').value, null);
    const bad = await svc.list({ ini_path: iniPath, discover: true, classes: ['not a class'] });
    assert.equal(bad.code, 'invalid_class');
  });
});

describe('editor-settings toolset', () => {
  it('is a separate, off-by-default toolset with the five tools', () => {
    const ts = TOOLSETS.find((t) => t.id === 'editor-settings');
    assert.ok(ts);
    assert.deepEqual([...ts.tools], [...EDITOR_SETTINGS_TOOLS]);
    assert.equal(ts.always_on, false);
    assert.ok(!DEFAULT_TOOLSETS.includes('editor-settings'));
    for (const name of EDITOR_SETTINGS_TOOLS) assert.ok(!CORE_TOOLS.includes(name));
  });
});
