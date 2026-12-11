import assert from 'node:assert/strict';
import test from 'node:test';
import { createUeFnMcpServer } from '../src/server.js';
import {
  assertPackUrl, CABLE_CAPTURE, DEFAULT_PACK_URL, findCable, installVirtualAudioCable, isVendorSigner, SETUP_ARGS, subjectOrganization,
} from '../src/virtual-cable-install.js';

const playback = 'CABLE Input (VB-Audio Virtual Cable)';
const absent = { ok: true, playback: ['Speakers (Realtek Audio)'], capture: ['Microphone (USB)'] };
const present = { ok: true, playback: [...absent.playback, playback], capture: [...absent.capture, CABLE_CAPTURE] };
// The signer subject of VBCABLE_Setup_x64.exe in driver pack 46, in the order Windows prints it.
const VENDOR_SUBJECT = 'CN=BUREL VINCENT Entrepreneur individuel, O=BUREL VINCENT Entrepreneur individuel, STREET=21 avenue des Marguerites, L=Eymet, S=Dordogne, C=FR, OID.1.3.6.1.4.1.311.60.2.1.3=FR, SERIALNUMBER=423 734 177, OID.2.5.4.15=Private Organization';

function host(overrides = {}) {
  const calls = [];
  const installer = {
    platform: 'win32',
    arch: 'x64',
    download: async (url) => { calls.push(['download', url]); return 1024; },
    expand: async () => { calls.push(['expand']); return 'C:/tmp/pack/VBCABLE_Setup_x64.exe'; },
    signature: async () => { calls.push(['signature']); return { status: 'Valid', subject: VENDOR_SUBJECT }; },
    runElevated: async (exe, args) => { calls.push(['run', args]); return { exit_code: 0 }; },
    sleep: async () => {},
    ...overrides,
  };
  return { calls, installer };
}

function deps(installer, lists) {
  let index = 0;
  return {
    installer,
    listDevices: async () => lists[Math.min(index++, lists.length - 1)],
    listAttempts: 2,
    listIntervalMs: 0,
  };
}

test('only a vendor driver pack URL is accepted', () => {
  assert.equal(assertPackUrl(DEFAULT_PACK_URL), DEFAULT_PACK_URL);
  for (const bad of [
    'http://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip',
    'https://download.vb-audio.com.evil.test/Download_CABLE/VBCABLE_Driver_Pack46.zip',
    'https://user:pw@download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip',
    'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip?x=1',
    'https://download.vb-audio.com/Download_CABLE/../other.zip',
    'https://download.vb-audio.com/Download_CABLE/setup.exe',
    'not a url',
  ]) assert.throws(() => assertPackUrl(bad), bad);
});

test('a cable needs both a playback end and the named capture end', () => {
  assert.deepEqual(findCable(present), { playback_device: playback, capture_device: CABLE_CAPTURE });
  assert.equal(findCable(absent), null);
  assert.equal(findCable({ ok: true, playback: [playback], capture: [] }), null);
  assert.equal(findCable({ ok: true, playback: ['Speakers'], capture: [CABLE_CAPTURE] }), null);
  assert.equal(findCable({ ok: false }), null);
});

test('an installed cable is reported and nothing is downloaded or run', async () => {
  const { calls, installer } = host();
  const result = await installVirtualAudioCable({}, deps(installer, [present]));
  assert.equal(result.ok, true);
  assert.equal(result.already_present, true);
  assert.equal(result.playback_device, playback);
  assert.deepEqual(calls, []);
});

test('other platforms and architectures are refused before any download', async () => {
  const mac = host({ platform: 'darwin' });
  assert.equal((await installVirtualAudioCable({}, deps(mac.installer, [absent]))).code, 'unsupported_platform');
  const arm = host({ arch: 'arm64' });
  assert.equal((await installVirtualAudioCable({}, deps(arm.installer, [absent]))).code, 'unsupported_architecture');
  assert.deepEqual([...mac.calls, ...arm.calls], []);
});

test('dry_run returns the plan and touches nothing', async () => {
  const { calls, installer } = host();
  const result = await installVirtualAudioCable({ dry_run: true }, deps(installer, [absent]));
  assert.equal(result.dry_run, true);
  assert.equal(result.installed, false);
  assert.equal(result.pack_url, DEFAULT_PACK_URL);
  assert.deepEqual(result.installer_args, SETUP_ARGS);
  assert.deepEqual(calls, []);
  const refused = await installVirtualAudioCable({ dry_run: true, pack_url: 'https://example.com/pack.zip' }, deps(installer, [absent]));
  assert.equal(refused.code, 'invalid_pack_url');
});

test('a clean install returns the device names once Windows lists them', async () => {
  const { calls, installer } = host();
  const result = await installVirtualAudioCable({}, deps(installer, [absent, absent, present]));
  assert.equal(result.ok, true);
  assert.equal(result.installed, true);
  assert.equal(result.devices_visible, true);
  assert.equal(result.reboot_required, false);
  assert.equal(result.playback_device, playback);
  assert.equal(result.capture_device, CABLE_CAPTURE);
  assert.deepEqual(calls.map(call => call[0]), ['download', 'expand', 'signature', 'run']);
  assert.deepEqual(calls[3][1], SETUP_ARGS);
});

test('an install Windows has not listed yet asks for a restart', async () => {
  const { installer } = host();
  const result = await installVirtualAudioCable({}, deps(installer, [absent]));
  assert.equal(result.ok, true);
  assert.equal(result.installed, true);
  assert.equal(result.devices_visible, false);
  assert.equal(result.reboot_required, true);
  assert.equal(result.playback_device, undefined);
});

test('an unsigned or tampered installer is never run', async () => {
  for (const status of ['NotSigned', 'HashMismatch', '']) {
    const { calls, installer } = host({ signature: async () => ({ status, subject: '' }) });
    const result = await installVirtualAudioCable({}, deps(installer, [absent]));
    assert.equal(result.code, 'signature_invalid');
    assert.equal(result.installed, false);
    assert.equal(calls.some(call => call[0] === 'run'), false);
  }
});

test('a validly signed installer from another publisher is never run', async () => {
  assert.equal(subjectOrganization(VENDOR_SUBJECT), 'BUREL VINCENT Entrepreneur individuel');
  assert.equal(subjectOrganization('CN=x, O="Comma, Inc.", C=US'), 'Comma, Inc.');
  assert.equal(isVendorSigner(VENDOR_SUBJECT), true);
  for (const subject of ['CN=BUREL VINCENT Entrepreneur individuel, O=Someone Else, C=US', 'CN=Example Publisher', 'OU=BUREL VINCENT Entrepreneur individuel', '']) {
    assert.equal(isVendorSigner(subject), false, subject);
    const { calls, installer } = host({ signature: async () => ({ status: 'Valid', subject }) });
    const result = await installVirtualAudioCable({}, deps(installer, [absent]));
    assert.equal(result.code, 'signer_unexpected');
    assert.equal(result.installed, false);
    assert.equal(calls.some(call => call[0] === 'run'), false);
  }
});

test('each failed step has its own code and reports not installed', async () => {
  const cases = [
    [{ download: async () => { throw new Error('HTTP 404'); } }, 'download_failed'],
    [{ expand: async () => { throw new Error('bad zip'); } }, 'extract_failed'],
    [{ expand: async () => null }, 'installer_not_found'],
    [{ signature: async () => { throw new Error('no powershell'); } }, 'signature_check_failed'],
    [{ runElevated: async () => ({ declined: true }) }, 'elevation_declined'],
    [{ runElevated: async () => ({ exit_code: 3 }) }, 'installer_failed'],
    [{ runElevated: async () => { throw new Error('spawn failed'); } }, 'installer_failed'],
  ];
  for (const [override, code] of cases) {
    const { installer } = host(override);
    const result = await installVirtualAudioCable({}, deps(installer, [absent]));
    assert.equal(result.ok, false, code);
    assert.equal(result.installed, false, code);
    assert.equal(result.code, code);
  }
});

test('a failed device list stops before the installer', async () => {
  const { calls, installer } = host();
  const result = await installVirtualAudioCable({}, deps(installer, [{ ok: false, code: 'device_list_failed', error: 'x' }]));
  assert.equal(result.code, 'device_list_failed');
  assert.deepEqual(calls, []);
});

test('two installs cannot run at once', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const slow = host({ download: async () => { await gate; return 1; } });
  const first = installVirtualAudioCable({}, deps(slow.installer, [absent, present]));
  await new Promise(resolve => setImmediate(resolve));
  const second = await installVirtualAudioCable({}, deps(host().installer, [absent]));
  assert.equal(second.code, 'install_in_progress');
  release();
  assert.equal((await first).installed, true);
});

test('only local stdio clients register the opt-in installer', () => {
  const local = createUeFnMcpServer({ localClipInspection: true });
  assert.equal(local._registeredTools.install_virtual_audio_cable.enabled, false);
  assert.equal(createUeFnMcpServer({ toolsets: 'all' })._registeredTools.install_virtual_audio_cable, undefined);
});

test('Windows PowerShell children never inherit a PowerShell 7 module path', async () => {
  const { windowsPowerShellEnv } = await import('../src/epic-update-state.js');
  const base = { Path: 'C:/Windows', PSModulePath: 'C:/Program Files/PowerShell/7/Modules', psmodulepath: 'x', KEEP: '1' };
  const env = windowsPowerShellEnv(base, { UEFN_VBC_EXE: 'C:/tmp/setup.exe', PSMODULEPATH: 'y' });
  assert.equal(Object.keys(env).some((key) => key.toLowerCase() === 'psmodulepath'), false);
  assert.equal(env.UEFN_VBC_EXE, 'C:/tmp/setup.exe');
  assert.equal(env.KEEP, '1');
  assert.equal(env.Path, 'C:/Windows');
  assert.equal(base.PSModulePath, 'C:/Program Files/PowerShell/7/Modules', 'the caller environment is not changed');
});

test('the cable report names the stereo playback endpoint before the 16-channel one', () => {
  const lists = { ok: true, playback: ['CABLE In 16 Ch (VB-Audio Virtual Cable)', 'Speakers (VB-Audio Virtual Cable)'], capture: [CABLE_CAPTURE] };
  assert.equal(findCable(lists).playback_device, 'Speakers (VB-Audio Virtual Cable)');
  assert.equal(findCable({ ...lists, playback: ['CABLE In 16 Ch (VB-Audio Virtual Cable)'] }).playback_device, 'CABLE In 16 Ch (VB-Audio Virtual Cable)');
  assert.equal(findCable({ ...lists, playback: [...lists.playback, 'CABLE Input (VB-Audio Virtual Cable)'] }).playback_device, 'CABLE Input (VB-Audio Virtual Cable)');
});
