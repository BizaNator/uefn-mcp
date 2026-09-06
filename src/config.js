import { homedir, tmpdir } from 'os';
import { join } from 'path';
import { readdirSync, statSync } from 'fs';

const L = (...p) => join(homedir(), 'AppData', 'Local', ...p);
// Log roots are configurable so uefn-mcp can run on any UEFN machine (e.g. the
// HYDRA build host) with non-default install paths — not just the original box.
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
  launcher: { label: 'Fortnite launcher', dir: FN_LOGS,   match: /^FortniteLauncher\.log$/i },
  urc:      { label: 'Revision control',  dir: UEFN_LOGS, match: /^UnrealRevisionControl\.log$/i },
  vscode:   { label: 'VSCode/URC plugin', dir: UEFN_LOGS, match: /^urc-vscode-plugin\.log$/i },
};

export const CONFIG = {
  // Verse source root: error paths that begin with this prefix are shortened to
  // relative paths in the `file` field. Override for non-default UEFN projects.
  // Optional. Purely cosmetic: when an error path starts with this prefix it is
  // shortened in the `file` field. Empty = no shortening, which is correct on any
  // machine. UEFN_PROJECT_ROOT defaults to .../Content/Verse — this product’s
  // Verse-source convention, not an Epic-required layout. Do not treat it as
  // the island or the import root.
  projectRoot: process.env.UEFN_PROJECT_ROOT || '',

  // Epic-enforced authored / import root: <island>/Content.
  // Imports outside Content can show in the editor but fail validation.
  // Assets/props/UMG belong under Content, not under Content/Verse.
  contentRoot: process.env.UEFN_CONTENT_ROOT || '',

  watchTimeout: 120_000,
  maxScanLines: 50_000,

  // The running UEFN editor hosts the Verse Workflow Server (build/push) here.
  // Override host/port for remote or non-default setups (e.g. the HYDRA host).
  verseWorkflow: {
    host: process.env.VERSE_WORKFLOW_HOST || '127.0.0.1',
    port: Number(process.env.VERSE_WORKFLOW_PORT) || 1962,
  },

  // In-editor Python relay (uefn_pyrelay.py). Override for remote HYDRA setups.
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

/** Resolve the newest existing file for a source key (by mtime), or null. */
export function resolveNewest(sourceKey) {
  const src = SOURCES[sourceKey];
  if (!src) return null;
  let files;
  try {
    files = readdirSync(src.dir);
  } catch {
    return null;
  }
  const matches = files
    .filter((f) => src.match.test(f))
    .map((f) => {
      const p = join(src.dir, f);
      try {
        return { p, mtime: statSync(p).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);
  return matches.length ? matches[0].p : null;
}

/** The active (newest) editor log — what build/runtime parsing reads. */
export function editorLogPath() {
  return resolveNewest('editor') || join(UEFN_LOGS, 'UnrealEditorFortnite.log');
}
