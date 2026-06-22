import { homedir } from 'os';
import { join } from 'path';
import { readdirSync, statSync } from 'fs';

const L = (...p) => join(homedir(), 'AppData', 'Local', ...p);
// Log roots are configurable so uefn-mcp can run on any UEFN machine (e.g. the
// HYDRA build host) with non-default install paths — not just the original box.
const UEFN_LOGS = process.env.UEFN_LOG_DIR || L('UnrealEditorFortnite', 'Saved', 'Logs');
const FN_LOGS = process.env.FORTNITE_LOG_DIR || L('FortniteGame', 'Saved', 'Logs');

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
  projectRoot: process.env.UEFN_PROJECT_ROOT ||
    'C:/GameDev/P4/bizanator_Eros_Dev_2540/UEFN/CityOfBrains/Plugins/CityOfBrains/Content/Verse/',
  watchTimeout: 120_000,
  maxScanLines: 50_000,
  // The running UEFN editor hosts the Verse Workflow Server (build/push) here.
  // Override host/port for remote or non-default setups (e.g. the HYDRA host).
  verseWorkflow: {
    host: process.env.VERSE_WORKFLOW_HOST || '127.0.0.1',
    port: Number(process.env.VERSE_WORKFLOW_PORT) || 1962,
  },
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
