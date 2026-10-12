// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// NAS drop-zone helper for the device-art capture tools. The asset pipeline
// ingests PNGs from a scoped SMB share (configured via SMB_SHARE, see below),
// the SAME drop zone the CUE4Parse asset extractor writes to. We reuse the
// extractor's gitignored
// credential file (asset-extractor\extract.env: SMB_SHARE / SMB_USER /
// SMB_PASS / OUT_ROOT) so no secret lives in this repo.
//
// Posture (mirrors the extractor): the render rig writes PNGs to a LOCAL
// staging dir, then this module `net use`s the share and copies the finished
// PNG OUTBOUND to the NAS. `net use` credentials are per-logon-session, and the
// copy happens in THIS Node process, so it authenticates regardless of the
// editor's session.

import { spawnSync } from 'child_process';
import { readFileSync, mkdirSync, copyFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

const DEFAULT_EXTRACT_ENV = join(homedir(), 'asset-extractor', 'extract.env');

/**
 * Optional outbound NAS copy for corpus ingest .
 * This client package writes locally first. NAS is never required — a missing
 * extract.env is a skip, not a tool failure. Hosted ingest lives on Verse Island.
 */
export function nasOptional() {
  const cfg = loadNasConfig();
  if (cfg.error || !cfg.share || !cfg.outRoot) {
    return { enabled: false, reason: cfg.error || 'SMB_SHARE/OUT_ROOT unset — writing locally only' };
  }
  const mapped = ensureNasMapped(cfg);
  if (!mapped.ok) {
    return { enabled: false, reason: mapped.error, cfg };
  }
  return { enabled: true, cfg };
}

/** Parse SMB_* / OUT_ROOT out of the extractor's gitignored extract.env. */
export function loadNasConfig() {
  const cfg = { share: '', user: '', pass: '', outRoot: '' };
  const path = process.env.EXTRACT_ENV || DEFAULT_EXTRACT_ENV;
  let txt;
  try {
    txt = readFileSync(path, 'utf8');
  } catch (e) {
    return { ...cfg, error: `extract.env not readable at ${path} (${e.code || e.message})` };
  }
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^\s*(SMB_SHARE|SMB_USER|SMB_PASS|OUT_ROOT)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const v = m[2];
    if (m[1] === 'SMB_SHARE') cfg.share = v;
    else if (m[1] === 'SMB_USER') cfg.user = v;
    else if (m[1] === 'SMB_PASS') cfg.pass = v;
    else if (m[1] === 'OUT_ROOT') cfg.outRoot = v;
  }
  return cfg;
}

let _mapped = false;

/**
 * Ensure the NAS share is authenticated for this logon session (idempotent).
 * Treats "already connected" (net use 1219 / multiple-connections) as success.
 * The password is passed as a spawn arg (no shell) and never logged.
 */
export function ensureNasMapped(cfg) {
  if (_mapped) return { ok: true, cached: true };
  if (!cfg || !cfg.share) return { ok: false, error: 'SMB_SHARE not set in extract.env' };
  const args = ['use', cfg.share];
  if (cfg.user) args.push(`/user:${cfg.user}`, cfg.pass || '');
  args.push('/persistent:no');
  const r = spawnSync('net', args, { encoding: 'utf8', windowsHide: true });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.status === 0 || /already|1219|multiple connections/i.test(out)) {
    _mapped = true;
    return { ok: true };
  }
  return { ok: false, error: (out.trim() || `net use exit ${r.status}`) };
}

/** Copy a local staged PNG to a NAS directory (creating it), returning the dest path. */
export function copyToNas(localPath, nasDir, fileName) {
  try { mkdirSync(nasDir, { recursive: true }); } catch { /* exists */ }
  const dest = `${nasDir.replace(/[\\/]+$/, '')}\\${fileName}`;
  copyFileSync(localPath, dest);
  return dest;
}
