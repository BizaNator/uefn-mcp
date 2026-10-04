import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const python = process.platform === 'win32' ? 'python' : 'python3';
const script = fileURLToPath(new URL(
  '../skills/uefn-ui-native-authoring/scripts/audit_ui_receipts.py', import.meta.url));

// Native R33 counterexample: wrapper text for Wallet and SettingsListTitle
// collided, while exported Guid identities and semantic paths were distinct.
const contract = [
  ['377FC1E9431E8B8C42A34EAC3B7EA052', 'WalletText', 'CityWallet', 'Text'],
  ['90EDA915405A36B2875CE6A932478489', 'ControllerFooterText', 'CityFooter', 'Text'],
  ['30316EA04EF4E59C003EE4AA8A339002', 'SettingsContentOpacity', 'SettingsListTitle', 'RenderOpacity'],
  ['F604E2D64A84E089177267A495462552', 'SettingsContentOpacity', 'SettingsInfoTitle', 'RenderOpacity'],
  ['780DF6CF468983B1B96169A15419664A', 'SettingsContentOpacity', 'SettingsInfo', 'RenderOpacity'],
  ['D1210EC346DF039216BA669983E246FE', 'SettingsScreenTitle', 'CityTitle', 'Text'],
];
const wrapper = "<Struct 'Guid' (0x000001899FF14CC8) {}>";
const rows = contract.map(([id, field, widget, property]) => ({
  idText: wrapper,
  idExport: id,
  binding: '(SourcePath=(Paths=((BindingReference=(MemberName="' + field
    + '",bSelfContext=True),BindingKind=Property)),WidgetName="",Source=SelfContext),'
    + 'DestinationPath=(Paths=((BindingReference=(MemberName="' + property
    + '"),BindingKind=Property)),WidgetName="' + widget + '",Source=Widget),'
    + 'BindingType=OneWayToDestination,Conversion=(DestinationToSourceConversion=None,'
    + 'SourceToDestinationConversion=None),BindingId=' + id + ',bEnabled=True,bCompile=True)',
}));

function audit(...documents) {
  const directory = mkdtempSync(join(tmpdir(), 'uefn-ui-receipt-'));
  const paths = documents.map((document, index) => {
    const path = join(directory, 'receipt-' + index + '.json');
    writeFileSync(path, JSON.stringify(document));
    return path;
  });
  const preimages = paths.map((path) => readFileSync(path));
  try {
    const run = spawnSync(python, ['-B', script, ...paths], {
      encoding: 'utf8', timeout: 10_000,
    });
    assert.ifError(run.error);
    assert.equal(run.signal, null);
    assert.equal(run.stderr, '');
    paths.forEach((path, index) => assert.deepEqual(readFileSync(path), preimages[index]));
    return { code: run.status, output: JSON.parse(run.stdout) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('offline native UI receipt identity and partial evidence', () => {
  it('keeps distinct exported IDs when Guid wrapper strings collide', () => {
    assert.equal(new Set(rows.map((row) => row.idText)).size, 1);
    const { code, output } = audit({ asset: '/Example/Settings', bindings: rows });
    assert.equal(code, 0);
    assert.equal(output.readOnly, true);
    const report = output.reports[0];
    assert.deepEqual(report.bindings.map((binding) => binding.id), contract.map(([id]) => id));
    assert.equal(new Set(report.bindings.map((binding) => binding.id)).size, 6);
    assert.deepEqual(report.bindings.map((binding) => binding.destination.widget),
      contract.map(([, , widget]) => widget));
    assert.deepEqual(report.issues, []);
  });

  it('recognizes retained bindings across changed wrapper addresses', () => {
    const before = { bindings: rows.slice(0, 2) };
    const after = { bindings: rows.map((row, index) => ({
      ...row, idText: "<Struct 'Guid' (0x" + (index + 8192).toString(16) + ') {}>',
    })) };
    const { code, output } = audit(before, after);
    assert.equal(code, 0);
    const prior = new Set(output.reports[0].bindings.map((binding) => binding.id));
    const current = new Set(output.reports[1].bindings.map((binding) => binding.id));
    assert.ok([...prior].every((id) => current.has(id)));
    assert.equal([...current].filter((id) => !prior.has(id)).length, 4);
  });

  it('keeps partial binding evidence when a post-mutation assertion failed', () => {
    const { code, output } = audit({
      stage: 'bindings_read_back', compiled: false, saved: false,
      runtime_verified: false, bindings: rows,
      error: 'Expected exactly four additive bindings with all prior bindings retained',
    });
    assert.equal(code, 1);
    assert.deepEqual(output.inputErrors, []);
    const report = output.reports[0];
    assert.equal(report.bindings.length, 6);
    assert.deepEqual(report.bindings[5].source.members, ['SettingsScreenTitle']);
    assert.deepEqual(report.bindings[5].destination.members, ['Text']);
    assert.equal(report.issues[0].code, 'recipe_error');
    assert.equal(report.issues[0].severity, 'error');
    assert.match(report.evidenceScope, /runtime unverified/);
    assert.equal(report.nativeCompilation, undefined);
  });
});
