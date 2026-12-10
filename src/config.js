import { homedir, tmpdir } from 'os';
import { join } from 'path';
import { readdirSync, statSync } from 'fs';
import { resolveProjectLayout } from './project-layout.js';

const L = (...p) => join(homedir(), 'AppData', 'Local', ...p);
// Log roots are configurable so uefn-mcp can run on any UEFN machine (e.g. the
// build host) with non-default install paths — not just the original box.
const UEFN_LOGS = process.env.UEFN_LOG_DIR || L('UnrealEditorFortnite', 'Saved', 'Logs');
const FN_LOGS = process.env.FORTNITE_LOG_DIR || L('FortniteGame', 'Saved', 'Logs');

// ── Relay / bridge host:port overrides ─────────────────────────────────────
// UEFN_RELAY_HOST / UEFN_RELAY_PORT  — in-editor Python relay (uefn_pyrelay.py)
// CU_BRIDGE_HOST  / CU_BRIDGE_PORT   — Computer-Use desktop bridge (uefn_cu_bridge.py)
// VERSE_WORKFLOW_HOST / VERSE_WORKFLOW_PORT — native Verse Workflow build server

// All log sources we scan. Each entry: a directory + a filename matcher. UEFN
// rotates logs (UnrealEditorFortnite.log -> _2.log -> backups), so we resolve the
// NEWEST matching file by mtime at read time rather than hardcoding one path —
// this is the bug that made the editor parser go stale.
export const SOURCES = {
  editor:   { label: 'UEFN editor',       dir: UEFN_LOGS, match: /^UnrealEditorFortnite(_\d+)?\.log$/i },
  client:   { label: 'Fortnite client',   dir: FN_LOGS,   match: /^FortniteGame(-backup[^.]*)?\.log$/i },
  // Local dedicated-server log, if any. UEFN Launch Session's DS is Epic cloud —
  // there is usually NO local server file. get_log_tail reports that explicitly.
  server:   { label: 'Fortnite server',   dir: FN_LOGS,   match: /^(Fortnite(Dedicated)?Server|DedicatedServer).*\.log$/i },
  launcher: { label: 'Fortnite launcher', dir: FN_LOGS,   match: /^FortniteLauncher\.log$/i },
  urc:      { label: 'Revision control',  dir: UEFN_LOGS, match: /^UnrealRevisionControl\.log$/i },
  vscode:   { label: 'VSCode/URC plugin', dir: UEFN_LOGS, match: /^urc-vscode-plugin\.log$/i },
};

/** Playtest trio the agent should always pull. */
export const PLAYTEST_LOG_SOURCES = ['editor', 'client', 'server'];

/** A log whose mtime is older than this is treated as stale (not this session). */
export const LOG_STALE_AFTER_MS = 30 * 60 * 1000;

export const CLOUD_SERVER_LOG_NOTE =
  'UEFN Launch Session dedicated server runs in Epic cloud (ConnectToBeacon to 18.x). Those logs never land on this machine. Server-side Verse Print() is supposed to relay into the UEFN editor log as LogVerse. A local FortniteServer*.log only exists for a listen-server / local DS.';

export const PROJECT_LAYOUT = resolveProjectLayout();
export const CONFIG = {
  // Verse source root: error paths that begin with this prefix are shortened to
  // relative paths in the `file` field. Override for non-default UEFN projects.
  // Optional. Purely cosmetic: when an error path starts with this prefix it is
  // shortened in the `file` field. Empty = no shortening, which is correct on any
  // machine. UEFN_PROJECT_ROOT defaults to .../Content/Verse — this product’s
  // Verse-source convention, not an Epic-required layout. Do not treat it as
  // the island or the import root.
  projectRoot: PROJECT_LAYOUT.verseRoot || '',

  // Resolved authored / import root: standard or project-owned plugin Content.
  // Imports outside Content can show in the editor but fail validation.
  // Assets/props/UMG belong under Content, not under Content/Verse.
  contentRoot: PROJECT_LAYOUT.contentRoot || '',

  watchTimeout: 120_000,
  maxScanLines: 50_000,

  // The running UEFN editor hosts the Verse Workflow Server (build/push) here.
  // Override host/port for remote or non-default setups (e.g. a separate build host).
  verseWorkflow: {
    host: process.env.VERSE_WORKFLOW_HOST || '127.0.0.1',
    port: Number(process.env.VERSE_WORKFLOW_PORT) || 1962,
  },

  // In-editor Python relay (uefn_pyrelay.py). Override for remote setups.
  relay: {
    host: process.env.UEFN_RELAY_HOST || '127.0.0.1',
    port: Number(process.env.UEFN_RELAY_PORT) || 8765,
  },

  // Standalone Computer-Use bridge (uefn_cu_bridge.py). Override for remote use.
  cuBridge: {
    host: process.env.CU_BRIDGE_HOST || '127.0.0.1',
    port: Number(process.env.CU_BRIDGE_PORT) || 8766,
  },

  // Directory where viewport screenshots are written (shared between Node and
  // the in-editor Python relay so both sides can see the file). Must be a path
  // accessible from the UEFN editor host. Forward slashes work on Windows too.
  // Single staging root for everything this server writes (screenshots, device
  // panels, icon captures). Set UEFN_PIPELINE_ROOT to a path the UEFN editor host
  // can also see when Node and the editor are on different machines/shares.
  stageRoot: process.env.UEFN_PIPELINE_ROOT || join(tmpdir(), 'uefn-mcp'),

  shotsDir: process.env.UEFN_SHOTS_DIR ||
    join(process.env.UEFN_PIPELINE_ROOT || join(tmpdir(), 'uefn-mcp'), 'shots'),
};

/** Newest matching log for a source: { path, mtimeMs, name } or null. */
export function resolveNewestMeta(sourceKey, io = {}) {
  const src = SOURCES[sourceKey];
  if (!src) return null;
  const readdir = io.readdirSync || readdirSync;
  const stat = io.statSync || statSync;
  let files;
  try {
    files = readdir(src.dir);
  } catch {
    return null;
  }
  const matches = files
    .filter((f) => src.match.test(f))
    .map((f) => {
      const p = join(src.dir, f);
      try {
        return { path: p, name: f, mtimeMs: stat(p).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches.length ? matches[0] : null;
}

/** Resolve the newest existing file for a source key (by mtime), or null. */
export function resolveNewest(sourceKey, io) {
  return resolveNewestMeta(sourceKey, io)?.path || null;
}

/** The active (newest) editor log — what build/runtime parsing reads. */
export function editorLogPath() {
  return resolveNewest('editor') || join(UEFN_LOGS, 'UnrealEditorFortnite.log');
}
