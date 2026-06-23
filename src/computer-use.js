// Copyright BrainDead Guild.
//
// Computer-Use tools: OS-level desktop screenshot + mouse/keyboard injection
// against the live UEFN editor host via the standalone CU bridge
// (uefn_cu_bridge.py on :8766). Use these to see and drive the Slate editor
// CHROME — Details panel, menus, dropdowns, @editable device-ref wiring — that
// the in-editor relay (game-viewport only) cannot reach.
//
// Each function returns an MCP tool result. cu_screenshot returns an inline
// image so a vision agent can read the Details panel.

import { callBridge } from './cu-bridge-client.js';

function textResult(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], isError: obj && obj.ok === false };
}

function errResult(err) {
  return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
}

/** Capture the full desktop (or a region) so a vision agent can SEE the editor chrome. */
export async function cuScreenshot({ region, timeoutMs = 30_000 } = {}) {
  try {
    const out = await callBridge({ cmd: 'screenshot', region }, { timeoutMs });
    if (!out || out.ok === false) return textResult(out || { ok: false, error: 'no response' });
    return {
      content: [
        { type: 'text', text: `Desktop screenshot ${out.width}x${out.height} (${out.bytes} bytes)${region ? ` region [${region}]` : ''}` },
        { type: 'image', data: out.base64, mimeType: 'image/png' },
      ],
    };
  } catch (err) {
    return errResult(err);
  }
}

export async function cuClick({ x, y, button = 'left', clicks = 1, timeoutMs = 15_000 } = {}) {
  try { return textResult(await callBridge({ cmd: 'click', x, y, button, clicks }, { timeoutMs })); }
  catch (err) { return errResult(err); }
}

export async function cuMove({ x, y, duration = 0, timeoutMs = 15_000 } = {}) {
  try { return textResult(await callBridge({ cmd: 'move', x, y, duration }, { timeoutMs })); }
  catch (err) { return errResult(err); }
}

export async function cuType({ text, interval = 0, timeoutMs = 30_000 } = {}) {
  try { return textResult(await callBridge({ cmd: 'type', text, interval }, { timeoutMs })); }
  catch (err) { return errResult(err); }
}

export async function cuKey({ name, timeoutMs = 15_000 } = {}) {
  try { return textResult(await callBridge({ cmd: 'key', name }, { timeoutMs })); }
  catch (err) { return errResult(err); }
}

export async function cuHotkey({ keys, timeoutMs = 15_000 } = {}) {
  try { return textResult(await callBridge({ cmd: 'hotkey', keys }, { timeoutMs })); }
  catch (err) { return errResult(err); }
}

export async function cuScroll({ amount, x, y, timeoutMs = 15_000 } = {}) {
  try { return textResult(await callBridge({ cmd: 'scroll', amount, x, y }, { timeoutMs })); }
  catch (err) { return errResult(err); }
}

export async function cuDrag({ x1, y1, x2, y2, button = 'left', duration = 0.25, timeoutMs = 20_000 } = {}) {
  try { return textResult(await callBridge({ cmd: 'drag', x1, y1, x2, y2, button, duration }, { timeoutMs })); }
  catch (err) { return errResult(err); }
}
