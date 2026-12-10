// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Install the VB-Audio Virtual Cable on this Windows host when it is missing,
// so a generated line can be played into the game microphone for a voice test.
// The driver pack is fetched from the vendor on this machine. Nothing is bundled.
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { powershellExe, windowsPowerShellEnv } from './epic-update-state.js';
import { listAudioDevices } from './virtual-mic.js';

const runFile = promisify(execFile);

export const PACK_HOST = 'download.vb-audio.com';
export const DEFAULT_PACK_URL = `https://${PACK_HOST}/Download_CABLE/VBCABLE_Driver_Pack46.zip`;
export const SETUP_EXE = 'VBCABLE_Setup_x64.exe';
export const SETUP_ARGS = ['-i', '-h'];
export const MAX_PACK_BYTES = 16 * 1024 * 1024;
export const CABLE_CAPTURE = 'CABLE Output (VB-Audio Virtual Cable)';
// The publisher on VB-Audio's code-signing certificate (driver pack 46, GlobalSign EV).
// A validly signed installer from anyone else is not run.
export const VENDOR_SIGNER_ORGS = ['BUREL VINCENT Entrepreneur individuel'];
const CABLE_PLAYBACK = /\(VB-Audio Virtual Cable\)$/;
const PACK_PATH = /^\/Download_CABLE\/VBCABLE_Driver_Pack\d{2,3}\.zip$/;

export const INSTALL_DESCRIPTION = 'Local Windows playtest setup. When no VB-Audio Virtual Cable is present, download the vendor driver pack from download.vb-audio.com, check that the installer is signed by the VB-Audio publisher, and run the vendor installer elevated (Windows shows one administrator prompt). Returns the cable device names, or reboot_required when Windows has not listed them yet. Does nothing when the cable is already there. Changes no default device, microphone, or game setting. dry_run returns the plan and downloads nothing.';

function fail(code, error, extra = {}) {
  return { ok: false, installed: false, code, error, ...extra };
}

/** The O= value of a certificate subject as Windows prints it ("CN=..., O=..., C=FR"). */
export function subjectOrganization(subject) {
  const m = /(?:^|,\s*)O=("(?:[^"]|"")*"|[^,]*)/.exec(String(subject || ''));
  if (!m) return '';
  const raw = m[1].trim();
  return raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw;
}

export function isVendorSigner(subject, orgs = VENDOR_SIGNER_ORGS) {
  const org = subjectOrganization(subject);
  return Boolean(org) && orgs.includes(org);
}

/** Only the vendor download host and a driver pack path are accepted. */
export function assertPackUrl(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error('pack URL is not a URL'); }
  if (url.protocol !== 'https:' || url.hostname !== PACK_HOST || url.port || url.username || url.password
      || url.search || url.hash || !PACK_PATH.test(url.pathname)) {
    throw new Error(`pack URL must be https://${PACK_HOST}/Download_CABLE/VBCABLE_Driver_Pack<NN>.zip`);
  }
  return url.href;
}

/** The two ends of an installed cable, from a list_audio_devices result. */
/**
 * Cable playback names, best first. Driver pack 46 on Windows 11 lists both
 * "CABLE In 16 Ch" and "Speakers"; a mono or stereo clip did not start on the
 * 16-channel endpoint there, and did on "Speakers".
 */
export const CABLE_PLAYBACK_ORDER = ['CABLE Input (VB-Audio Virtual Cable)', 'Speakers (VB-Audio Virtual Cable)'];

export function findCable(devices) {
  if (!devices?.ok) return null;
  const names = devices.playback || [];
  const playback = CABLE_PLAYBACK_ORDER.find(name => names.includes(name)) || names.find(name => CABLE_PLAYBACK.test(name));
  const capture = (devices.capture || []).find(name => name === CABLE_CAPTURE);
  return playback && capture ? { playback_device: playback, capture_device: capture } : null;
}

async function powershell(script, env, timeout) {
  const { stdout } = await runFile(powershellExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    env: windowsPowerShellEnv(process.env, env), windowsHide: true, timeout, maxBuffer: 1024 * 1024,
  });
  return String(stdout).trim();
}

async function findFile(dir, name, depth = 2) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return join(dir, entry.name);
    if (entry.isDirectory() && depth > 0) {
      const found = await findFile(join(dir, entry.name), name, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

function defaultInstaller() {
  return {
    platform: process.platform,
    arch: process.arch,
    async download(url, zipPath) {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_PACK_BYTES) throw new Error('driver pack size is out of range');
      if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('driver pack is not a zip');
      await writeFile(zipPath, bytes);
      return bytes.length;
    },
    async expand(zipPath, dir) {
      // Paths travel in the environment, never in the script text.
      await powershell('Expand-Archive -LiteralPath $env:UEFN_VBC_ZIP -DestinationPath $env:UEFN_VBC_DIR -Force',
        { UEFN_VBC_ZIP: zipPath, UEFN_VBC_DIR: dir }, 60_000);
      return findFile(dir, SETUP_EXE);
    },
    async signature(exePath) {
      const out = await powershell('$s = Get-AuthenticodeSignature -LiteralPath $env:UEFN_VBC_EXE; @{ status = [string]$s.Status; subject = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress',
        { UEFN_VBC_EXE: exePath }, 30_000);
      const parsed = JSON.parse(out);
      return { status: String(parsed.status || ''), subject: String(parsed.subject || '') };
    },
    async runElevated(exePath, args) {
      try {
        const out = await powershell(
          "$p = Start-Process -FilePath $env:UEFN_VBC_EXE -ArgumentList ($env:UEFN_VBC_ARGS -split ' ') -Verb RunAs -Wait -PassThru; [string]$p.ExitCode",
          { UEFN_VBC_EXE: exePath, UEFN_VBC_ARGS: args.join(' ') }, 180_000);
        return { exit_code: Number.parseInt(out, 10) };
      } catch (err) {
        // A declined administrator prompt surfaces as a cancelled operation.
        if (/cancell?ed by the user|operation was cancell?ed/i.test(`${err?.stderr || ''} ${err?.message || ''}`)) return { declined: true };
        throw err;
      }
    },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  };
}

let installing = false;

export async function installVirtualAudioCable(args = {}, deps = {}) {
  const installer = { ...defaultInstaller(), ...(deps.installer || {}) };
  const list = deps.listDevices || (() => listAudioDevices(deps));
  if (installer.platform !== 'win32') {
    return fail('unsupported_platform', `The virtual cable installer runs on Windows only (this host is ${installer.platform}).`);
  }
  const before = await list();
  if (!before.ok) return fail(before.code || 'device_list_failed', before.error || 'device list failed');
  const present = findCable(before);
  if (present) return { ok: true, installed: true, already_present: true, devices_visible: true, reboot_required: false, ...present };
  if (installer.arch !== 'x64') {
    return fail('unsupported_architecture', `Only the 64-bit installer is run by this tool (this host is ${installer.arch}). Install VB-CABLE from https://vb-audio.com/Cable/ by hand.`);
  }

  let url;
  try { url = assertPackUrl(args.pack_url || deps.packUrl || process.env.UEFN_VBCABLE_PACK_URL || DEFAULT_PACK_URL); }
  catch (err) { return fail('invalid_pack_url', err.message); }
  if (args.dry_run) {
    return { ok: true, installed: false, dry_run: true, pack_url: url, installer: SETUP_EXE, installer_args: SETUP_ARGS, elevation: 'one Windows administrator prompt' };
  }
  if (installing) return fail('install_in_progress', 'A virtual cable install is already running on this host.');
  installing = true;
  let dir;
  try {
    dir = await (deps.makeTempDir || (() => mkdtemp(join(tmpdir(), 'uefn-vbcable-'))))();
    const zipPath = join(dir, 'pack.zip');
    try { await installer.download(url, zipPath); }
    catch (err) { return fail('download_failed', `Could not download the driver pack: ${err?.message || err}`, { pack_url: url }); }
    let exePath;
    try { exePath = await installer.expand(zipPath, join(dir, 'pack')); }
    catch (err) { return fail('extract_failed', `Could not extract the driver pack: ${err?.message || err}`); }
    if (!exePath) return fail('installer_not_found', `${SETUP_EXE} is not in the driver pack.`, { pack_url: url });

    let signature;
    try { signature = await installer.signature(exePath); }
    catch (err) { return fail('signature_check_failed', `Could not read the installer signature: ${err?.message || err}`); }
    if (signature.status !== 'Valid') {
      return fail('signature_invalid', `The installer signature is ${signature.status || 'missing'}. Nothing was run.`, { signer: signature.subject });
    }
    if (!isVendorSigner(signature.subject, deps.vendorSigners)) {
      return fail('signer_unexpected', 'The installer is signed, but not by VB-Audio\'s publisher. Nothing was run. Install VB-CABLE from https://vb-audio.com/Cable/ by hand if this is a new vendor certificate.', { signer: signature.subject });
    }

    let run;
    try { run = await installer.runElevated(exePath, SETUP_ARGS); }
    catch (err) { return fail('installer_failed', `The installer did not run: ${err?.message || err}`, { signer: signature.subject }); }
    if (run.declined) return fail('elevation_declined', 'The Windows administrator prompt was declined. Nothing was installed.', { signer: signature.subject });
    if (run.exit_code !== 0) {
      return fail('installer_failed', `The installer exited with code ${run.exit_code}.`, { exit_code: run.exit_code, signer: signature.subject });
    }

    // Windows can take a few seconds to list a new endpoint, or wait for a restart.
    for (let attempt = 0; attempt < (deps.listAttempts ?? 5); attempt++) {
      const after = findCable(await list());
      if (after) {
        return { ok: true, installed: true, already_present: false, devices_visible: true, reboot_required: false, ...after, signer: signature.subject, pack_url: url, note: 'VB-Audio recommends a restart after installing.' };
      }
      await installer.sleep(deps.listIntervalMs ?? 4000);
    }
    return { ok: true, installed: true, already_present: false, devices_visible: false, reboot_required: true, signer: signature.subject, pack_url: url, note: 'The installer finished but Windows does not list the cable yet. The devices appear after a Windows restart. A restart is for whoever runs this host to do or allow: do not restart it from here. Call list_audio_devices after the restart.' };
  } finally {
    installing = false;
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function registerVirtualCableInstall(server, deps) {
  server.tool(
    'install_virtual_audio_cable',
    INSTALL_DESCRIPTION,
    {
      dry_run: z.boolean().optional().describe('Return the download URL, installer and arguments without downloading or installing'),
      pack_url: z.string().max(200).optional().describe(`Another driver pack on https://${PACK_HOST}/Download_CABLE/ when the vendor has published a newer one`),
    },
    async (args) => {
      const result = await installVirtualAudioCable(args, deps);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !result.ok };
    },
  );
}
