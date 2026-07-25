// Copyright BrainDead Guild.
//
// session_control — drive the UEFN session/playtest lifecycle with EDITOR
// HOTKEYS via the Computer-Use bridge, instead of coordinate-fragile toolbar
// clicks (toolbar buttons shift position with session state, which made
// click-driving unreliable; see docs/SESSION-HOTKEYS.md).
//
// UEFN ships defaults for only two of these (Refresh Session = F5, Push Verse
// Only = F6). The rest must be bound once in the editor:
//   UEFN → Edit → Editor Preferences → Keyboard Shortcuts → search the command
// and assign the chord listed in DEFAULT_CHORDS (or override via env
// UEFN_SESSION_HOTKEYS as JSON, e.g. {"start_game":["ctrl","alt","f11"]}).
//
// full_recook is deliberately NOT exposed: it pops a confirmation dialog (and
// per the owner, killing the playtest + reloading is the better cycle anyway).
//
// The UEFN editor window must have keyboard FOCUS for the chord to land —
// callers should cu_click the editor viewport (or title bar) first if another
// window may hold focus. The GeForce overlay is known to eat Alt-based combos
// (an Alt+P was stolen on CCA, 2026-07-22), hence Ctrl+Alt+F* defaults.

import { callBridge } from './cu-bridge-client.js';

const DEFAULT_CHORDS = {
  // shipped UEFN defaults — work without any setup
  refresh_session: ['f5'],
  push_verse_only: ['f6'],
  // bind these once in Editor Preferences → Keyboard Shortcuts
  push_changes: ['ctrl', 'alt', 'f7'],
  launch_session: ['ctrl', 'alt', 'f9'],
  exit_session: ['ctrl', 'alt', 'f10'],
  start_game: ['ctrl', 'alt', 'f11'],
  stop_game: ['ctrl', 'alt', 'f12'],
};

function chords() {
  const merged = { ...DEFAULT_CHORDS };
  const raw = process.env.UEFN_SESSION_HOTKEYS;
  if (raw) {
    try {
      const overrides = JSON.parse(raw);
      for (const [k, v] of Object.entries(overrides)) {
        if (Array.isArray(v) && v.every((s) => typeof s === 'string')) merged[k] = v;
      }
    } catch {
      // bad JSON in the env var: keep defaults, callers still work
    }
  }
  return merged;
}

export const SESSION_ACTIONS = Object.keys(DEFAULT_CHORDS);

/** Send the hotkey for a session action. Returns an MCP tool result. */
export async function sessionControl({ action, timeoutMs = 15_000 } = {}) {
  const map = chords();
  const keys = map[action];
  if (!keys) {
    return {
      content: [{ type: 'text', text: `Unknown action '${action}'. Valid: ${Object.keys(map).join(', ')}` }],
      isError: true,
    };
  }
  try {
    const out = await callBridge({ cmd: 'hotkey', keys }, { timeoutMs });
    const ok = out && out.ok !== false;
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          ok,
          action,
          sent: keys,
          note: ok
            ? 'Chord sent. Editor must have keyboard focus, and non-default chords must be bound in Editor Preferences → Keyboard Shortcuts (docs/SESSION-HOTKEYS.md).'
            : `bridge error: ${JSON.stringify(out)}`,
        }),
      }],
      isError: !ok,
    };
  } catch (err) {
    return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
  }
}
