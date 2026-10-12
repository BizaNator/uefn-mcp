// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Computer-Use tools: OS-level desktop screenshot + mouse/keyboard injection
// against the live UEFN editor host via the standalone CU bridge
// (uefn_cu_bridge.py on :8766). Use these to see and drive the Slate editor
// CHROME — Details panel, menus, dropdowns, @editable device-ref wiring — that
// the in-editor relay (game-viewport only) cannot reach.
//
// Each function returns an MCP tool result. cu_screenshot returns an inline
// image so a vision agent can read the Details panel.
//
// The bridge script is deployed into the project by setup.ps1 and is only as new
// as the last setup run, while this file auto-updates with the checkout. So
// everything here must also behave against the v1 (pyautogui) bridge: it ignores
// fields it does not know, never downscales, and has no shot ids.

import { callBridge } from './cu-bridge-client.js';

/** Longest image edge for cu_screenshot unless the caller overrides it. Vision
 *  models resize anything larger, after which coordinates read off the picture
 *  are no longer desktop pixels and clicks miss. */
export const DEFAULT_MAX_EDGE = 1568;

/** One wheel notch in raw Windows wheel-delta units. */
export const WHEEL_DELTA = 120;

function textResult(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], isError: obj && obj.ok === false };
}

function errResult(err) {
  return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
}

/** Drop undefined fields so a v1 bridge never sees `shot: null` etc. */
function compact(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null));
}

/** How the agent must treat coordinates it reads off this screenshot. */
export function describeShot(out, region) {
  const where = region ? ` region [${region}]` : '';
  const head = `Desktop screenshot ${out.width}x${out.height} (${out.bytes} bytes)${where}`;
  if (!out.shot) {
    // v1 bridge: native pixels, no mapping available.
    const big = Math.max(out.width || 0, out.height || 0) > DEFAULT_MAX_EDGE;
    return `${head}. Legacy bridge (no shot id): image pixels are desktop pixels${region ? ' offset by the region origin' : ''}.`
      + (big ? ' This image is larger than a vision model keeps at full size, so coordinates read off it may be off — re-run setup.ps1 and bounce UEFN to get the v2 bridge, or capture a smaller region.' : '');
  }
  const origin = Array.isArray(out.origin) ? out.origin : [0, 0];
  const native = out.scale === 1 && origin[0] === 0 && origin[1] === 0;
  if (native) {
    return `${head}. shot=${out.shot}. Image pixels are desktop pixels.`;
  }
  return `${head}. shot=${out.shot} scale=${out.scale} origin=[${origin}]. `
    + `Image pixels are NOT desktop pixels: pass shot:"${out.shot}" together with x/y read off this image `
    + 'to cu_click / cu_move / cu_scroll / cu_drag and the bridge maps them.';
}

/** Capture the desktop (or a region) so a vision agent can SEE the editor chrome. */
export async function cuScreenshot({ region, monitor, maxEdge, timeoutMs = 30_000 } = {}) {
  try {
    const edge = maxEdge === undefined || maxEdge === null ? DEFAULT_MAX_EDGE : maxEdge;
    const req = compact({ cmd: 'screenshot', region, monitor, max_edge: edge > 0 ? edge : undefined });
    const out = await callBridge(req, { timeoutMs });
    if (!out || out.ok === false) return textResult(out || { ok: false, error: 'no response' });
    return {
      content: [
        { type: 'text', text: describeShot(out, region) },
        { type: 'image', data: out.base64, mimeType: 'image/png' },
      ],
    };
  } catch (err) {
    return errResult(err);
  }
}

export async function cuClick({ x, y, button = 'left', clicks = 1, shot, timeoutMs = 15_000 } = {}) {
  try { return textResult(await callBridge(compact({ cmd: 'click', x, y, button, clicks, shot }), { timeoutMs })); }
  catch (err) { return errResult(err); }
}

export async function cuMove({ x, y, duration = 0, shot, timeoutMs = 15_000 } = {}) {
  try { return textResult(await callBridge(compact({ cmd: 'move', x, y, duration, shot }), { timeoutMs })); }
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

/**
 * cu_scroll's `amount` is wheel NOTCHES, as its description has always said. The
 * bridge's own `amount` field is the raw wheel delta (120 per notch) — v1 passed the
 * tool's value straight through, so `amount: -3` moved 1/40 of a notch. Values of 60
 * or more are taken as raw delta already: nobody means 60 notches, and callers who
 * had worked around the bug by passing -360 keep scrolling exactly as before.
 */
export function scrollRequest({ amount, x, y, shot }) {
  const n = Number(amount) || 0;
  const raw = Math.abs(n) >= 60;
  const delta = raw ? Math.round(n) : Math.round(n * WHEEL_DELTA);
  // `amount` (raw) is what a v1 bridge reads; `clicks` is what a v2 bridge prefers.
  return compact({ cmd: 'scroll', amount: delta, clicks: raw ? undefined : n, x, y, shot });
}

export async function cuScroll({ amount, x, y, shot, timeoutMs = 15_000 } = {}) {
  try {
    if (x !== undefined && y !== undefined) {
      // The wheel goes to whatever is under the cursor. A v1 bridge accepts x,y on
      // scroll but never moves there, so put the cursor on the point first. (A v2
      // bridge does this itself; the extra move is harmless.)
      const moved = await callBridge(compact({ cmd: 'move', x, y, shot }), { timeoutMs });
      if (moved && moved.ok === false) return textResult(moved);
    }
    return textResult(await callBridge(scrollRequest({ amount, x, y, shot }), { timeoutMs }));
  } catch (err) { return errResult(err); }
}

export async function cuDrag({ x1, y1, x2, y2, button = 'left', duration = 0.25, shot, timeoutMs = 20_000 } = {}) {
  try { return textResult(await callBridge(compact({ cmd: 'drag', x1, y1, x2, y2, button, duration, shot }), { timeoutMs })); }
  catch (err) { return errResult(err); }
}

/**
 * Ask the bridge itself whether it can work — a listening port proves nothing (a
 * bridge that failed to import its dependencies still binds :8766).
 * -> { reachable, usable, version, problem }
 */
export async function bridgeHealth({ timeoutMs = 1500 } = {}) {
  let out;
  try {
    out = await callBridge({ cmd: 'ping' }, { timeoutMs });
  } catch (err) {
    return { reachable: false, usable: false, version: null, problem: err.message };
  }
  if (!out || out.ok === false) {
    return { reachable: true, usable: false, version: null, problem: (out && out.error) || 'bridge answered ping with an error' };
  }
  if (out.warning) {
    // v1: "pyautogui unavailable" — bound and answering, able to do nothing.
    return { reachable: true, usable: false, version: out.version || 1, problem: `bridge cannot drive the desktop: ${out.warning}` };
  }
  const usable = out.usable === undefined ? Array.isArray(out.screen) : Boolean(out.usable);
  return {
    reachable: true,
    usable,
    version: out.version || 1,
    session: out.session,
    screen: out.screen || null,
    problem: usable ? null : (out.problem || 'bridge reported it cannot drive the desktop'),
  };
}
