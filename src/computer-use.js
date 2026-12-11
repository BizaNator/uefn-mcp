// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Computer-Use tools: Exact-window screenshot + existing mouse/keyboard injection
// against the live UEFN editor host via the standalone CU bridge
// (uefn_cu_bridge.py on :8766). Use these to see and drive the Slate editor
// CHROME — Details panel, menus, dropdowns, @editable device-ref wiring — that
// the in-editor relay (game-viewport only) cannot reach.
//
// Each function returns an MCP tool result. cu_screenshot returns an inline
// image so a vision agent can read the Details panel.
//
// Scoped capture and click use explicit bridge commands. Legacy absolute
// input callers retain their existing protocol.

import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { callBridge } from './cu-bridge-client.js';
import { captureWindow, captureWindowSelector } from './window-capture.js';
import { isComputerUseConflict, scheduleComputerUseRetry } from './pending-retries.js';
export { DEFAULT_MAX_EDGE } from './window-capture.js';

/** One wheel notch in raw Windows wheel-delta units. */
export const WHEEL_DELTA = 120;
const FALLBACK_ALIASES = ['fleet-computer-use', 'studio_computeruse'];
const normalizeSkillName = name => name.toLowerCase().replace(/[-_]/g, '');
const FALLBACK_NAMES = new Set(FALLBACK_ALIASES.map(normalizeSkillName));

function installedSkill(candidate) {
  let fd;
  try {
    const skillPath = realpathSync(candidate);
    fd = openSync(skillPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    if (!fstatSync(fd).isFile()) return null;
    const bytes = Buffer.alloc(8192);
    const size = readSync(fd, bytes, 0, bytes.length, 0);
    const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(bytes.toString('utf8', 0, size));
    const name = header?.[1].match(/^name:[ \t]*['"]?([\w-]+)['"]?[ \t]*\r?$/m)?.[1];
    if (name && FALLBACK_NAMES.has(normalizeSkillName(name))) return { name, skillPath };
  } catch { /* An unresolvable installation is unavailable. */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return null;
}

/** Report verified local skill files. Availability describes discovery only. */
export function discoverComputerUseFallback({ env = process.env, home = homedir() } = {}) {
  const configured = env.UEFN_MCP_COMPUTER_USE_SKILL_PATH?.trim();
  const roots = [env.CODEX_HOME, env.CLAUDE_CONFIG_DIR, join(home, '.agents'), join(home, '.codex'), join(home, '.claude')];
  const candidates = configured ? [configured] : roots.filter(root => root && isAbsolute(root))
    .flatMap(root => FALLBACK_ALIASES.map(alias => join(root, 'skills', alias, 'SKILL.md')));
  for (const candidate of new Set(candidates)) {
    if (!isAbsolute(candidate)) continue;
    const found = installedSkill(candidate);
    if (found) return { available: true, ...found, aliases: [...FALLBACK_ALIASES], target: 'Epic Games Launcher', windowOnly: true };
  }
  return { available: false, name: null, skillPath: null, aliases: [...FALLBACK_ALIASES], target: 'Epic Games Launcher', windowOnly: true,
    reason: configured ? 'configured_computer_use_skill_unavailable' : 'computer_use_skill_not_found' };
}

function textResult(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], isError: obj && obj.ok === false && !obj.yielded };
}

function yieldOrResult(what, result) {
  if (isComputerUseConflict(result) || isComputerUseConflict({ error: result?.error })) {
    const scheduled = scheduleComputerUseRetry({ what, reason: result?.error || result?.reason || 'user_input' });
    return { ok: false, yielded: true, what, ...scheduled };
  }
  return result;
}

function errResult(err) {
  return { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true };
}

/** Drop undefined fields so a v1 bridge never sees `shot: null` etc. */
function compact(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null));
}

const XBOX_POINTER_SHOT = 'xbox-pointer:';
const xboxPointerShot = shot => typeof shot === 'string' && shot.startsWith(XBOX_POINTER_SHOT);

async function cancellablePointer(payload, { signal, timeoutMs }) {
  if (signal?.aborted) throw new Error('input_cancelled');
  const inputId = randomUUID();
  const cancel = () => callBridge({ cmd: 'input_cancel', input_id: inputId }, { timeoutMs: 1500 }).catch(() => null);
  const abort = () => { void cancel(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await callBridge(compact({ ...payload, input_id: inputId }), { timeoutMs });
  } catch (error) {
    await cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

async function scopedXboxPointer(gesture, shot, fields, options) {
  const result = await cancellablePointer({
    cmd: 'xbox_pointer', gesture, shot: shot.slice(XBOX_POINTER_SHOT.length), ...fields,
  }, options);
  return textResult(result);
}

/** Strict window capture: no desktop fallback, focus, restore, or input. */
export async function cuScreenshot(options = {}) {
  try {
    if (xboxPointerShot(options.shot)) {
      if (options.target !== 'xbox') throw new Error('invalid_shot');
      options = { ...options, shot: options.shot.slice(XBOX_POINTER_SHOT.length) };
    }
    const {out, image, mimeType, xboxPointerScoped} = await captureWindow(options);
    if (xboxPointerScoped) out.shot = XBOX_POINTER_SHOT + out.shot;
    return { isError: false, content: [
      { type: 'text', text: JSON.stringify(out) },
      { type: 'image', data: image.toString('base64'), mimeType },
    ] };
  } catch (err) { return errResult(err); }
}

function gameplayWindow(shot, window) {
  if (typeof shot !== 'string' || !/^w[a-zA-Z0-9-]{1,80}$/.test(shot)) throw new Error('fortnite_gameplay_requires_scoped_shot');
  const selector = window === undefined ? undefined : captureWindowSelector(window);
  if (!selector?.pid || !selector.process_started) throw new Error('fortnite_gameplay_requires_full_window');
  return selector;
}

export async function cuClick({ x, y, button = 'left', clicks = 1, shot, window, gameplayIntent, timeoutMs = 15_000 } = {}) {
  try {
    if (gameplayIntent !== undefined) {
      if (gameplayIntent !== 'preview_cell' || button !== 'left' || clicks !== 1) {
        throw new Error('invalid_fortnite_gameplay_intent');
      }
      const selector = gameplayWindow(shot, window);
      const result = await callBridge({ cmd: 'fortnite_gameplay', intent: gameplayIntent, shot, window: selector, x, y }, { timeoutMs });
      return textResult(yieldOrResult('cu_click', result));
    }
    if (xboxPointerShot(shot)) {
      shot = shot.slice(XBOX_POINTER_SHOT.length);
      if (!/^w[a-zA-Z0-9-]{1,80}$/.test(shot)) throw new Error('invalid_shot');
    }
    const scoped = typeof shot === 'string' && /^w[a-zA-Z0-9-]{1,80}$/.test(shot);
    const selector = window === undefined ? undefined : captureWindowSelector(window);
    if (selector && (!scoped || !selector.pid || !selector.process_started)) throw new Error('window_click_requires_scoped_shot_and_full_identity');
    const req = compact({ cmd: scoped ? 'window_click' : 'click', x, y, button, clicks, shot, window: selector });
    const result = await callBridge(req, { timeoutMs });
    if (scoped && result?.ok === false && typeof result.error === 'string' && result.error.startsWith('unknown cmd')) {
      throw new Error('scoped_window_click_bridge_required: update the local CU bridge');
    }
    return textResult(yieldOrResult('cu_click', result));
  }
  catch (err) { return errResult(err); }
}

export async function cuMove({ x, y, duration = 0, shot, signal, timeoutMs = 15_000 } = {}) {
  try {
    if (xboxPointerShot(shot)) return await scopedXboxPointer('move', shot, { x, y, duration }, { signal, timeoutMs });
    return textResult(yieldOrResult('cu_move', await callBridge(compact({ cmd: 'move', x, y, duration, shot }), { timeoutMs }))); }
  catch (err) { return errResult(err); }
}

export async function cuType({ text, interval = 0, timeoutMs = 30_000 } = {}) {
  try { return textResult(yieldOrResult('cu_type', await callBridge({ cmd: 'type', text, interval }, { timeoutMs }))); }
  catch (err) { return errResult(err); }
}

export async function cuKey({ name, timeoutMs = 15_000 } = {}) {
  try { return textResult(yieldOrResult('cu_key', await callBridge({ cmd: 'key', name }, { timeoutMs }))); }
  catch (err) { return errResult(err); }
}

export async function cuHotkey({ keys, timeoutMs = 15_000 } = {}) {
  try { return textResult(yieldOrResult('cu_hotkey', await callBridge({ cmd: 'hotkey', keys }, { timeoutMs }))); }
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

export async function cuScroll({ amount, x, y, shot, signal, timeoutMs = 15_000 } = {}) {
  try {
    if (xboxPointerShot(shot)) {
      const { amount: delta } = scrollRequest({ amount });
      return await scopedXboxPointer('scroll', shot, { x, y, amount: delta }, { signal, timeoutMs });
    }
    if (x !== undefined && y !== undefined) {
      // The wheel goes to whatever is under the cursor. A v1 bridge accepts x,y on
      // scroll but never moves there, so put the cursor on the point first. (A v2
      // bridge does this itself; the extra move is harmless.)
      const moved = yieldOrResult('cu_move', await callBridge(compact({ cmd: 'move', x, y, shot }), { timeoutMs }));
      if (moved && moved.ok === false) return textResult(moved);
    }
    return textResult(yieldOrResult('cu_scroll', await callBridge(scrollRequest({ amount, x, y, shot }), { timeoutMs })));
  } catch (err) { return errResult(err); }
}

export async function cuDrag({ x1, y1, x2, y2, button = 'left', duration = 0.25, shot, window, gameplayIntent, signal, timeoutMs = 20_000 } = {}) {
  try {
    if (gameplayIntent !== undefined) {
      if (gameplayIntent !== 'pan_camera' || button !== 'right' || !Number.isFinite(duration) || duration <= 0 || duration > 1) {
        throw new Error('invalid_fortnite_gameplay_intent');
      }
      const selector = gameplayWindow(shot, window);
      const result = await cancellablePointer({
        cmd: 'fortnite_gameplay', intent: gameplayIntent, x1, y1, x2, y2, duration, shot, window: selector,
      }, { signal, timeoutMs });
      return textResult(yieldOrResult('cu_drag', result));
    }
    if (xboxPointerShot(shot)) return await scopedXboxPointer('drag', shot, { x1, y1, x2, y2, button, duration }, { signal, timeoutMs });
    const payload = compact({ cmd: 'drag', x1, y1, x2, y2, button, duration, shot });
    const result = typeof shot === 'string' && /^w[a-zA-Z0-9-]{1,80}$/.test(shot)
      ? await cancellablePointer(payload, { signal, timeoutMs })
      : await callBridge(payload, { timeoutMs });
    return textResult(yieldOrResult('cu_drag', result));
  }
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
