// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// session_control — drive the UEFN session/playtest lifecycle with EDITOR
// HOTKEYS via the Computer-Use bridge, instead of coordinate-fragile toolbar
// clicks (toolbar buttons shift position with session state, which made
// click-driving unreliable; see docs/SESSION-HOTKEYS.md).
//
// Refresh has no safe assumed chord: F5 can be MainFrame.SyncContent and reload
// every project package. Verify the command in this editor before an override.
// The other actions must also match the current editor's bindings:
//   UEFN → Edit → Editor Preferences → Keyboard Shortcuts → search the command
// and assign the chord listed in DEFAULT_CHORDS (or override via env
// UEFN_SESSION_HOTKEYS as JSON, e.g. {"start_game":["ctrl","alt","f11"]}).
//
// init_unreal.py and the MCP tool ensure_editor_keybinds write those chords
// into EditorKeyBindings.ini (idempotent). Bindings load at editor START.
// The file lives under the ENGINE user dir (UnrealEngine/<M.m>/Saved/Config),
// not the project one - see keybindsIniPath().
//
// full_recook is deliberately NOT exposed: it pops a confirmation dialog (and
// per the owner, killing the playtest + reloading is the better cycle anyway).
//
// The UEFN editor window must have keyboard FOCUS for the chord to land —
// callers should cu_click the editor viewport (or title bar) first if another
// window may hold focus. The GeForce overlay is known to eat Alt-based combos
// (an Alt+P was stolen on CCA, 2026-07-22), hence Ctrl+Alt+F* defaults.

import { callBridge } from './cu-bridge-client.js';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, readdirSync } from 'node:fs';

const DEFAULT_CHORDS = {
  // No default: F5 was observed bound to MainFrame.SyncContent in 42.30.
  refresh_session: null,
  push_verse_only: ['f6'],
  // bind these once in Editor Preferences → Keyboard Shortcuts
  // (init_unreal.py / ensure_editor_keybinds writes them into EditorKeyBindings.ini)
  push_changes: ['ctrl', 'alt', 'f7'],
  teleport_player_to_viewport: ['ctrl', 'alt', 'f8'],
  launch_session: ['ctrl', 'alt', 'f9'],
  exit_session: ['ctrl', 'alt', 'f10'],
  start_game: ['ctrl', 'alt', 'f11'],
  stop_game: ['ctrl', 'alt', 'f12'],
};

// Mirrors client/init_unreal.py _ensure_session_keybinds. Session commands stay
// on MainFrame (the context the editor already uses for them). Display
// "Teleport Player To Viewport" → ValkyrieTeleportPlayerViewport under
// ValkyrieFortniteEditor — the BindingContext the Keyboard Shortcuts UI writes
// (not ValkyrieFortniteEditorToolbar, and not a MainFrame fallback).
export const KEYBIND_INSTALL = [
  { ctx: 'MainFrame', cmd: 'PushChanges', key: 'F7' },
  { ctx: 'MainFrame', cmd: 'LaunchSession', key: 'F9' },
  { ctx: 'MainFrame', cmd: 'ExitSession', key: 'F10' },
  { ctx: 'MainFrame', cmd: 'StartGame', key: 'F11' },
  { ctx: 'MainFrame', cmd: 'EndGame', key: 'F12' },
  { ctx: 'ValkyrieFortniteEditor', cmd: 'ValkyrieTeleportPlayerViewport', key: 'F8' },
];

function chords() {
  const merged = { ...DEFAULT_CHORDS };
  const raw = process.env.UEFN_SESSION_HOTKEYS;
  if (raw) {
    try {
      const overrides = JSON.parse(raw);
      for (const [k, v] of Object.entries(overrides)) {
        if (Object.hasOwn(merged, k) && Array.isArray(v) && v.length && v.every((s) => typeof s === 'string' && s.trim())) merged[k] = v;
      }
    } catch {
      // bad JSON in the env var: keep defaults, callers still work
    }
  }
  return merged;
}

export const SESSION_ACTIONS = Object.keys(DEFAULT_CHORDS);

const DEFAULT_EDITOR_EXE =
  'C:\\Program Files\\Epic Games\\Fortnite\\FortniteGame\\Binaries\\Win64\\UnrealEditorFortnite-Win64-Shipping.exe';
const INI_TAIL = ['Saved', 'Config', 'WindowsEditor', 'EditorKeyBindings.ini'];
// Rows only a Fortnite/UEFN editor would have written. Used to pick the right
// UnrealEngine/<M.m>/ folder when several engine versions have run on the box.
const UEFN_MARKERS = ['FortniteEditorCommands', 'Valkyrie', 'SyncContent', 'LaunchSession'];

/**
 * "<Major>.<Minor>" of the installed UEFN editor, from Engine/Build/Build.version
 * next to the editor exe. null when the install (or the file) is not there.
 */
export function engineVersionFromInstall(editorExe = DEFAULT_EDITOR_EXE) {
  try {
    // <Fortnite>/FortniteGame/Binaries/Win64/<exe> -> <Fortnite>/Engine/Build/Build.version
    const install = dirname(dirname(dirname(dirname(editorExe))));
    const bv = join(install, 'Engine', 'Build', 'Build.version');
    if (!existsSync(bv)) return null;
    const j = JSON.parse(readFileSync(bv, 'utf8'));
    if (Number.isInteger(j.MajorVersion) && Number.isInteger(j.MinorVersion)) {
      return `${j.MajorVersion}.${j.MinorVersion}`;
    }
  } catch {
    // unreadable install: fall through to the on-disk scan
  }
  return null;
}

/**
 * Where UEFN actually reads user keybinds from.
 *
 * NOT %LOCALAPPDATA%\UnrealEditorFortnite\Saved\Config\... (the project's
 * generated-config dir, where EditorPerProjectUserSettings.ini lives). Editor-wide
 * keybinds go to the ENGINE user dir: %LOCALAPPDATA%\UnrealEngine\<Major.Minor>\
 * Saved\Config\WindowsEditor\EditorKeyBindings.ini. Measured 2026-09-12 on a
 * 42.10 (UE 6.0) editor: unreal.Paths.engine_saved_dir() = .../UnrealEngine/6.0/Saved/,
 * the file there carried the chords the Keyboard Shortcuts UI had just written, and
 * the UnrealEditorFortnite path did not exist at all - so the old writer created a
 * file nothing ever read.
 *
 * Resolution order:
 *   1. UEFN_KEYBINDINGS_INI (explicit override)
 *   2. UnrealEngine/<M.m> from the installed editor's Build.version
 *   3. scan UnrealEngine/<M.m>/ folders: prefer one whose ini already has UEFN rows,
 *      else the highest version present
 *   4. legacy UnrealEditorFortnite path (kept so an old file is still found)
 */
export function keybindsIniPath({ localAppData, editorExe, env = process.env } = {}) {
  if (env.UEFN_KEYBINDINGS_INI) return env.UEFN_KEYBINDINGS_INI;
  const local = localAppData || env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const ver = engineVersionFromInstall(editorExe || env.UEFN_EDITOR_EXE || DEFAULT_EDITOR_EXE);
  if (ver) return join(local, 'UnrealEngine', ver, ...INI_TAIL);
  const root = join(local, 'UnrealEngine');
  let versions = [];
  try {
    versions = readdirSync(root).filter((d) => /^\d+\.\d+$/.test(d));
  } catch {
    versions = [];
  }
  const numeric = (v) => v.split('.').map(Number);
  versions.sort((a, b) => {
    const [am, an] = numeric(a);
    const [bm, bn] = numeric(b);
    return bm - am || bn - an;
  });
  for (const v of versions) {
    const ini = join(root, v, ...INI_TAIL);
    if (!existsSync(ini)) continue;
    const text = readFileSync(ini, 'utf8');
    if (UEFN_MARKERS.some((m) => text.includes(m))) return ini;
  }
  if (versions.length) return join(root, versions[0], ...INI_TAIL);
  return join(local, 'UnrealEditorFortnite', ...INI_TAIL);
}

/** Reject the known destructive-for-playtesting Sync Content chord. This reads
 * configuration, not the running editor's command table or readiness state. */
export function validateSessionChord(keys, iniText) {
  const aliases = { control: 'ctrl', control_l: 'ctrl', alt_l: 'alt', shift_l: 'shift', command: 'cmd' };
  const normalize = (parts) => parts.map((p) => aliases[p.toLowerCase()] || p.toLowerCase()).sort().join('+');
  const requested = normalize(keys);
  for (const line of iniText.split(/\r?\n/)) {
    if (!/^\s*\+?UserDefinedChords\s*=/.test(line)) continue;
    const raw = line.slice(line.indexOf('=') + 1).trim()
      .replaceAll('~OpenBracket~', '{').replaceAll('~CloseBracket~', '}').replaceAll('~Quote~', '"');
    let row;
    try { row = JSON.parse(raw); } catch { continue; }
    if (row.BindingContext !== 'MainFrame' || row.CommandName !== 'SyncContent' || !row.Key || row.Key === 'None') continue;
    const bound = [row.Key];
    if (row.Control) bound.push('ctrl');
    if (row.Alt) bound.push('alt');
    if (row.Shift) bound.push('shift');
    if (row.Command) bound.push('cmd');
    if (normalize(bound) === requested) {
      return { ok: false, command: 'MainFrame.SyncContent', error: 'Refusing a chord configured for Sync Content; it can start a Perforce sync and reload project packages. No input sent.' };
    }
  }
  return { ok: true };
}

function chordLine(ctx, cmd, idx, ctrl, alt, key) {
  const Q = '~Quote~';
  const b = (v) => (v ? 'true' : 'false');
  return (
    'UserDefinedChords=~OpenBracket~' +
    Q + 'BindingContext' + Q + ':' + Q + ctx + Q + ',' +
    Q + 'CommandName' + Q + ':' + Q + cmd + Q + ',' +
    Q + 'ChordIndex' + Q + ':' + String(idx) + ',' +
    Q + 'Control' + Q + ':' + b(ctrl) + ',' +
    Q + 'Alt' + Q + ':' + b(alt) + ',' +
    Q + 'Shift' + Q + ':false,' +
    Q + 'Command' + Q + ':false,' +
    Q + 'Key' + Q + ':' + Q + key + Q + '~CloseBracket~'
  );
}

/**
 * Merge default session/teleport chords into EditorKeyBindings.ini. Idempotent:
 * an existing BindingContext+CommandName row is left alone (match that pair,
 * not the chord). A Teleport row already under ValkyrieFortniteEditor is not
 * duplicated; the same command under another context does not count.
 * @param {{ iniPath?: string }} [opts]
 */
export function ensureEditorKeybinds({ iniPath } = {}) {
  const ini = iniPath || keybindsIniPath();
  const bak = ini + '.bak-pre-session-hotkeys';
  let content;
  if (existsSync(ini)) {
    content = readFileSync(ini, 'utf8');
  } else if (existsSync(bak)) {
    copyFileSync(bak, ini);
    content = readFileSync(ini, 'utf8');
  } else {
    mkdirSync(dirname(ini), { recursive: true });
    content = ';METADATA=(Diff=true, UseCommands=true)\n[UserDefinedChords]\n';
  }
  const Q = '~Quote~';
  const lines = content.replace(/\n$/, '').split(/\r?\n/);
  const added = [];
  for (const { ctx, cmd, key } of KEYBIND_INSTALL) {
    const marker =
      Q + 'BindingContext' + Q + ':' + Q + ctx + Q + ',' +
      Q + 'CommandName' + Q + ':' + Q + cmd + Q;
    if (content.includes(marker)) continue;
    lines.push(chordLine(ctx, cmd, 0, true, true, key));
    lines.push(chordLine(ctx, cmd, 1, false, false, 'None'));
    added.push({ ctx, cmd, chord: `Ctrl+Alt+${key}` });
    content += marker; // so later rows in this pass still skip dupes
  }
  if (added.length) {
    writeFileSync(ini, lines.join('\n') + '\n', 'utf8');
  }
  return {
    ok: true,
    ini,
    added,
    alreadyPresent: KEYBIND_INSTALL.length - added.length,
    note: added.length
      ? 'Wrote chords. EditorKeyBindings.ini is read at editor START — bounce UEFN for new binds to take effect.'
      : 'All default chords already present. No file change.',
  };
}

function successNote(action) {
  if (action === 'teleport_player_to_viewport') {
    return 'Chord sent. Needs a live Launch Session, editor keyboard focus, and Ctrl+Alt+F8 bound (ensure_editor_keybinds). Camera must be clear of floor/device collision a few meters back from the target — inside a mesh the teleport is a no-op.';
  }
  return 'Chord sent. Editor must have keyboard focus, and non-default chords must be bound in Editor Preferences → Keyboard Shortcuts (docs/SESSION-HOTKEYS.md).';
}

/** Send the hotkey for a session action. Returns an MCP tool result. */
export async function sessionControl({ action, timeoutMs = 15_000, iniPath, bridge = callBridge } = {}) {
  const map = chords();
  const keys = map[action];
  if (!Object.hasOwn(map, action)) {
    return {
      content: [{ type: 'text', text: `Unknown action '${action}'. Valid: ${Object.keys(map).join(', ')}` }],
      isError: true,
    };
  }
  if (!keys) {
    return { content: [{ type: 'text', text: 'Refresh Session has no verified default chord. F5 can invoke Sync Content. Use the visible Refresh Session command, or set UEFN_SESSION_HOTKEYS only after verifying the actual command binding. No input sent.' }], isError: true };
  }
  try {
    const ini = iniPath || keybindsIniPath();
    const checked = validateSessionChord(keys, existsSync(ini) ? readFileSync(ini, 'utf8') : '');
    if (!checked.ok) {
      return { content: [{ type: 'text', text: JSON.stringify({ ...checked, action, requested: keys, ini }) }], isError: true };
    }
    const out = await bridge({ cmd: 'hotkey', keys }, { timeoutMs });
    const ok = out && out.ok !== false;
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          ok,
          action,
          sent: keys,
          note: ok
            ? successNote(action)
            : `bridge error: ${JSON.stringify(out)}`,
        }),
      }],
      isError: !ok,
    };
  } catch (err) {
    return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
  }
}
