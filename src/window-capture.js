// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Strict client-only capture contract. An old bridge must reject the new command;
// never send it `screenshot` with fields that an old implementation would ignore.
import { createHash } from 'node:crypto';
import { callBridge } from './cu-bridge-client.js';
import { EDITOR_PROCESS_NAME } from './editor-dialogs.js';
import { decodePngRgb, encodeJpeg } from './capture-image.js';

export const DEFAULT_MAX_EDGE = 1280;
// TypeSafe Jev (and most vision models) want each image side within 280..1568 px.
export const MIN_SIDE = 280;
export const MAX_SIDE = 1568;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const DEFAULT_JPEG_QUALITY = 85;
// Same image name as get_editor_dialogs, the watchdog, setup.ps1 and relaunch_editor.ps1.
// Owner-approved extra targets (MJ26, 2026-11-16): the tools around the editor. Must match
// CAPTURE_TARGETS in client/uefn_cu_bridge.py. Explorer's desktop / taskbar windows are
// refused by the bridge (window-only capture, never the desktop).
export const CAPTURE_EXECUTABLES = Object.freeze({
  uefn: `${EDITOR_PROCESS_NAME}.exe`,
  fortnite: 'FortniteClient-Win64-Shipping.exe',
  obs: 'obs64.exe',
  p4v: 'p4v.exe',
  lore: 'lore-desktop.exe',
  vscode: 'Code.exe',
  epic_launcher: 'EpicGamesLauncher.exe',
  explorer: 'explorer.exe',
});
export const CAPTURE_TARGET_NAMES = Object.freeze(Object.keys(CAPTURE_EXECUTABLES));
const CONSOLE_IMAGES = {
  xbox: ['XboxPcApp.exe', 'XboxPcAppCE.exe'],
};
export const WINDOW_CAPTURE_TARGETS = Object.freeze([...CAPTURE_TARGET_NAMES, ...Object.keys(CONSOLE_IMAGES)]);
const CONSOLE_EXCLUDED_CLASSES = new Set(['progman', 'workerw', 'shell_traywnd', 'shell_secondarytraywnd']);
const integer = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
const decimal = s => typeof s === 'string' && /^[1-9][0-9]{0,19}$/.test(s);
export function isXboxCaptureIdentity(w) {
  if (!w || w.cloaked !== false || !Array.isArray(w.owner_chain) || w.owner_chain.length !== 0
    || typeof w.window_class !== 'string' || !w.window_class || w.window_class.length > 254
    || CONSOLE_EXCLUDED_CLASSES.has(w.window_class.toLowerCase())) return false;
  const xboxPackage = app => CONSOLE_IMAGES.xbox.includes(app?.executable)
    && typeof app.package_family === 'string'
    && app.package_family.toLowerCase() === 'microsoft.gamingapp_8wekyb3d8bbwe';
  if (w.window_class.toLowerCase() !== 'applicationframewindow') return xboxPackage(w);
  const app = w.hosted_app;
  return w.executable === 'ApplicationFrameHost.exe' && xboxPackage(app)
    && decimal(app.hwnd) && app.hwnd !== w.hwnd && integer(app.pid, 1, 0xffffffff) && app.pid !== w.pid
    && decimal(app.process_started);
}
const vector = (a, n) => Array.isArray(a) && a.length === n && a.every(v => integer(v, -100000, 100000));
const fail = code => { throw new Error(code); };
// Match Python's existing scaled_size (ties to even), including thin ROIs.
const scaledDimension = n => Math.max(1, n % 1 === 0.5 ? 2 * Math.round(n / 2) : Math.round(n));

/** Free max_edge (positive integer) clamped into [MIN_SIDE, MAX_SIDE]. */
export function clampMaxEdge(maxEdge) {
  if (!integer(maxEdge, 1, 100000)) fail('invalid_capture_bounds');
  return Math.min(MAX_SIDE, Math.max(MIN_SIDE, maxEdge));
}

/** Mirror of the bridge's window_capture_size: shrink the long side to maxEdge,
 * then, if the short side is under MIN_SIDE, grow (even past 1:1) until it
 * reaches MIN_SIDE without the long side passing MAX_SIDE. */
export function windowCaptureSize(w, h, maxEdge) {
  const long = Math.max(w, h), short = Math.min(w, h);
  let scale = Math.min(1, maxEdge / long);
  if (short * scale < MIN_SIDE) scale = Math.min(MIN_SIDE / short, MAX_SIDE / long);
  return { scale, width: scaledDimension(w * scale), height: scaledDimension(h * scale) };
}

/** {hwnd, pid?, process_started}. hwnd alone is what get_editor_dialogs returns.
 * executable, rect, and owner_chain are capture results, not a selector. */
export function captureWindowSelector(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w) || !Object.hasOwn(w, 'hwnd')
    || Object.keys(w).some(k => !['hwnd', 'pid', 'process_started'].includes(k))) fail('invalid_window_selector');
  const hwnd = Number.isSafeInteger(w.hwnd) && w.hwnd > 0 ? String(w.hwnd) : w.hwnd;
  if (!decimal(hwnd) || (w.pid !== undefined && !integer(w.pid, 1, 0xffffffff))
    || (w.process_started !== undefined && !decimal(w.process_started))) fail('invalid_window_selector');
  const out = { hwnd };
  if (w.pid !== undefined) out.pid = w.pid;
  if (w.process_started !== undefined) out.process_started = w.process_started;
  return out;
}

function dialogsOf(list, window) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 16) fail('unverified_window_capture');
  return list.map(d => {
    if (!d || !decimal(d.hwnd) || !vector(d.rect, 4) || typeof d.owned !== 'boolean'
      || typeof d.title !== 'string' || d.title.length > 128) fail('unverified_window_capture');
    const dialog = { hwnd: d.hwnd, rect: d.rect, owned: d.owned, title: d.title };
    if (d.selector !== undefined) {
      const selector = captureWindowSelector(d.selector);
      if (selector.hwnd !== d.hwnd || selector.pid !== window.pid || selector.process_started !== window.process_started) {
        fail('unverified_window_capture');
      }
      dialog.selector = selector;
    }
    return dialog;
  });
}

export async function captureWindow({ target = 'uefn', window, roi, shot, gameplayGuards, timedEditor, region, monitor, maxEdge = DEFAULT_MAX_EDGE,
  format = 'png', quality = DEFAULT_JPEG_QUALITY, captureTimeout, timeoutMs = 30000 } = {}) {
  if (!WINDOW_CAPTURE_TARGETS.includes(target) || region !== undefined || monitor !== undefined) fail('scoped_capture_required');
  const consoleCapture = Object.hasOwn(CONSOLE_IMAGES, target);
  maxEdge = clampMaxEdge(maxEdge);
  if (!integer(timeoutMs, 1, 30000) || !['png', 'jpeg'].includes(format) || !integer(quality, 1, 100)
    || (captureTimeout !== undefined && !(Number.isFinite(captureTimeout) && captureTimeout >= 1 && captureTimeout <= 30))) fail('invalid_capture_bounds');
  if (shot !== undefined && (typeof shot !== 'string' || !/^w[a-zA-Z0-9-]{1,80}$/.test(shot))) fail('invalid_shot');
  if (roi !== undefined && (!vector(roi, 4) || roi[0] < 0 || roi[1] < 0 || roi[2] < 1 || roi[3] < 1 || !shot)) fail('invalid_scoped_roi');
  const req = { cmd: 'window_screenshot', target, max_edge: maxEdge };
  const wanted = window === undefined ? undefined : captureWindowSelector(window);
  if (consoleCapture && wanted && (!wanted.pid || !wanted.process_started)) fail('window_capture_requires_full_identity');
  if (wanted) req.window = wanted;
  if (timedEditor !== undefined) {
    if (target !== 'uefn' || wanted || roi || shot || gameplayGuards || !integer(timedEditor?.pid, 1, 0xffffffff)
      || !decimal(timedEditor?.process_started)) fail('invalid_timed_editor');
    req.timed_editor = { pid: timedEditor.pid, process_started: timedEditor.process_started };
  }
  if (roi !== undefined) req.roi = roi;
  if (shot !== undefined) req.shot = shot;
  if (captureTimeout !== undefined) req.capture_timeout = captureTimeout;
  if (gameplayGuards !== undefined) {
    if (target !== 'fortnite' || !roi || !shot) fail('fortnite_gameplay_requires_selected_crop');
    req.gameplay_guards = gameplayGuards;
  }
  // The bridge's own capture child must time out before this socket does.
  const out = await callBridge(req, { timeoutMs: Math.max(timeoutMs, Math.ceil((captureTimeout ?? 0) * 1000) + 2000) });
  if (!out || out.ok !== true) {
    const code = typeof out?.error === 'string' && /^[a-z_]{1,64}$/.test(out.error) ? out.error : 'scoped_capture_unavailable';
    fail(code);
  }
  if (gameplayGuards !== undefined && out.gameplay_guards !== true) fail('fortnite_gameplay_guards_unverified');
  const w = out.window;
  if (timedEditor && (out.timed_editor !== true || w?.pid !== timedEditor.pid
    || w?.process_started !== timedEditor.process_started || w?.owner_chain?.length !== 0)) fail('unverified_timed_editor');
  const imageMatches = consoleCapture ? isXboxCaptureIdentity(w) : w?.executable === CAPTURE_EXECUTABLES[target];
  if (out.capture_version !== 1 || out.target !== target || out.backend !== 'printwindow'
    || !w || !imageMatches || !decimal(w.hwnd) || !integer(w.pid, 1, 0xffffffff) || !decimal(w.process_started)
    || !vector(w.rect, 4) || w.rect[2] < 1 || w.rect[3] < 1 || w.rect[2] * w.rect[3] > 16777216
    || !Array.isArray(w.owner_chain) || w.owner_chain.length > 8 || !w.owner_chain.every(decimal)
    || !vector(out.roi, 4) || out.roi[0] < 0 || out.roi[1] < 0 || out.roi[2] < 1 || out.roi[3] < 1
    || out.roi[0] + out.roi[2] > w.rect[2] || out.roi[1] + out.roi[3] > w.rect[3]
    || !vector(out.origin, 2) || out.origin[0] !== w.rect[0] + out.roi[0] || out.origin[1] !== w.rect[1] + out.roi[1]
    || !integer(out.width, 1, MAX_SIDE) || !integer(out.height, 1, MAX_SIDE)
    || !['full_content', 'legacy'].includes(out.print_mode)
    || typeof out.shot !== 'string' || !/^w[a-zA-Z0-9-]{1,80}$/.test(out.shot)
    || typeof out.captured_at !== 'string' || !Number.isFinite(Date.parse(out.captured_at))) fail('unverified_window_capture');
  if (wanted && Object.keys(wanted).some(k => w[k] !== wanted[k])) fail('window_identity_changed');
  const dialogs = dialogsOf(out.dialogs, w);
  if (consoleCapture && dialogs.length) fail('unverified_window_capture');
  const size = windowCaptureSize(out.roi[2], out.roi[3], maxEdge);
  if (!Number.isFinite(out.scale) || Math.abs(out.scale - size.scale) > 0.000001
    || out.width !== size.width || out.height !== size.height
    || (roi && roi.some((v, i) => v !== out.roi[i]))) fail('unverified_capture_geometry');
  if (!integer(out.bytes, 33, MAX_IMAGE_BYTES) || typeof out.base64 !== 'string'
    || out.base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(out.base64)) fail('invalid_capture_image');
  const png = Buffer.from(out.base64, 'base64');
  if (png.length !== out.bytes || png.toString('base64') !== out.base64
    || !png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
    || png.readUInt32BE(8) !== 13 || png.toString('ascii',12,16) !== 'IHDR'
    || png.readUInt32BE(16) !== out.width || png.readUInt32BE(20) !== out.height
    || out.sha256 !== createHash('sha256').update(png).digest('hex')) fail('invalid_capture_image');
  // JPEG is re-encoded here from the verified PNG; the bridge stays PNG-only stdlib Python.
  let image = png, mimeType = 'image/png';
  if (format === 'jpeg') {
    const { rgb, width, height } = decodePngRgb(png);
    if (width !== out.width || height !== out.height) fail('invalid_capture_image');
    image = encodeJpeg(rgb, width, height, quality);
    mimeType = 'image/jpeg';
    if (image.length > MAX_IMAGE_BYTES) fail('capture_output_too_large');
  }
  // Project only the finite contract; do not pass unrelated bridge fields to MCP.
  // Title and whether it is unique among this executable's windows: a title-bound recorder (OBS) can then be held to
  // this exact window. An older bridge sends neither: title null, title_unique false.
  const title = typeof out.title === 'string' && out.title.length <= 256 ? out.title : null;
  const titleUnique = title !== null && out.title_unique === true;
  const consoleIdentity = consoleCapture ? { window_class: w.window_class, cloaked: false } : {};
  if (target === 'xbox') {
    if (w.executable === 'ApplicationFrameHost.exe') {
      const { hwnd, pid, process_started, executable, package_family } = w.hosted_app;
      consoleIdentity.hosted_app = { hwnd, pid, process_started, executable, package_family };
    } else consoleIdentity.package_family = w.package_family;
  }
  return { png, image, mimeType, ...(consoleCapture && out.xbox_pointer_scoped === true ? { xboxPointerScoped: true } : {}),
    out: { ok: true, capture_version: 1, target,
    window: { hwnd:w.hwnd, pid:w.pid, process_started:w.process_started, executable:w.executable, rect:w.rect, owner_chain:w.owner_chain, ...consoleIdentity },
    title, title_unique: titleUnique,
    ...(gameplayGuards !== undefined ? { gameplay_guards: true } : {}),
    roi:out.roi, backend:out.backend, print_mode:out.print_mode, captured_at:out.captured_at, format,
    sha256: format === 'png' ? out.sha256 : createHash('sha256').update(image).digest('hex'), png_sha256: out.sha256,
    width:out.width, height:out.height, bytes:image.length, scale:out.scale, origin:out.origin, shot:out.shot, dialogs } };
}
