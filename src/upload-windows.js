// Upload dialogs open in the UEFN editor. Upload to Private Version (the private playtest code)
// and Launch Memory Calculation are editor-menu actions with no tool or Python API: an agent does
// them with OS clicks and keys. While moderation_gate blocks, a UI input into one of these dialogs
// is refused (guardUiInput). The window list is read only on that blocked path.
import { spawnSync } from 'node:child_process';
import { guardUpload } from './moderation-gate.js';

// Slate dialog titles seen in UnrealEditorFortnite.log ("LogSlate: Window '<title>' being destroyed").
// "Private version has been created!" is the result notice after the upload: dismissing it is harmless.
export const UPLOAD_WINDOW_RE = /upload to private version|upload private version|launch memory calculation|memory calculation/i;
export const UPLOAD_DONE_RE = /has been created/i;

const PS = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class UefnWin {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static List<string> Titles(HashSet<uint> pids) {
    var o = new List<string>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p);
      if (pids.Contains(p) && IsWindowVisible(h)) { var b = new StringBuilder(512); GetWindowText(h, b, 512); if (b.Length > 0) o.Add(b.ToString()); }
      return true; }, IntPtr.Zero);
    return o;
  }
}
"@
$p = New-Object 'System.Collections.Generic.HashSet[uint32]'
Get-Process -Name 'UnrealEditorFortnite*' -ErrorAction SilentlyContinue | ForEach-Object { [void]$p.Add([uint32]$_.Id) }
ConvertTo-Json -Compress @([UefnWin]::Titles($p))
`;

/** Visible window titles of UnrealEditorFortnite processes, or null when they cannot be read (not Windows, PowerShell failed). */
export function editorWindowTitles({ spawn = spawnSync, platform = process.platform } = {}) {
  if (platform !== 'win32') return null;
  try {
    const r = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
    if (r.status !== 0) return null;
    const v = JSON.parse(String(r.stdout || '').trim() || '[]');
    return (Array.isArray(v) ? v : [v]).map(String);
  } catch { return null; }
}

/** An Esc press cancels a dialog, so it is never refused. */
export function isCancelKey(key) {
  const k = String(key || '').trim().toLowerCase();
  return k === 'esc' || k === 'escape';
}

/** A lone Esc chord (cu_hotkey ["esc"]). A modifier plus Esc is not a cancel. */
export function isCancelChord(keys) {
  return Array.isArray(keys) && keys.length === 1 && isCancelKey(keys[0]);
}

export function uploadDialogs(titles) {
  return (titles || []).filter((t) => UPLOAD_WINDOW_RE.test(t) && !UPLOAD_DONE_RE.test(t));
}

/**
 * Gate one UI input (click, key, typing). PASS when the gate passes; when it blocks, refuse only
 * while an upload dialog is open in the editor. Returns { ok, error?, dialogs?, note? }.
 */
export function guardUiInput({ projectPath, env = process.env, now = new Date(), titles = editorWindowTitles } = {}) {
  const guard = guardUpload({ projectPath, env, now, log: () => {} });
  if (guard.ok) return { ok: true };
  const list = titles();
  if (list === null) return { ok: true, note: 'moderation_gate blocks uploads, and the editor windows could not be read to tell whether an upload dialog is open.' };
  const open = uploadDialogs(list);
  if (!open.length) return { ok: true };
  return {
    ok: false,
    code: 'moderation_gate',
    dialogs: open,
    error: `Input refused: the editor shows an upload dialog (${open.join(', ')}) while moderation_gate blocks uploads. Press Esc to cancel it (an Esc key press is always allowed). ${guard.error}`,
    reasons: guard.reasons,
  };
}
