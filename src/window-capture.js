// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Strict client-only capture contract. An old bridge must reject the new command;
// never send it `screenshot` with fields that an old implementation would ignore.
import { createHash } from 'node:crypto';
import { callBridge } from './cu-bridge-client.js';

export const DEFAULT_MAX_EDGE = 1280;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const EXES = { uefn: 'UnrealEditorFortnite.exe', fortnite: 'FortniteClient-Win64-Shipping.exe' };
const integer = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
const decimal = s => typeof s === 'string' && /^[1-9][0-9]{0,19}$/.test(s);
const vector = (a, n) => Array.isArray(a) && a.length === n && a.every(v => integer(v, -100000, 100000));
const fail = code => { throw new Error(code); };
// Match Python's existing scaled_size (ties to even), including thin ROIs.
const scaledDimension = n => Math.max(1, n % 1 === 0.5 ? 2 * Math.round(n / 2) : Math.round(n));
function selector(w) {
  if (!w || Object.keys(w).sort().join(',') !== 'hwnd,pid,process_started'
    || !decimal(w.hwnd) || !integer(w.pid, 1, 0xffffffff) || !decimal(w.process_started)) fail('invalid_window_selector');
  return { hwnd: w.hwnd, pid: w.pid, process_started: w.process_started };
}
export async function captureWindow({ target = 'uefn', window, roi, shot, region, monitor, maxEdge = DEFAULT_MAX_EDGE, timeoutMs = 30000 } = {}) {
  if (!Object.hasOwn(EXES, target) || region !== undefined || monitor !== undefined) fail('scoped_capture_required');
  if (![640, 960, 1280].includes(maxEdge) || !integer(timeoutMs, 1, 30000)) fail('invalid_capture_bounds');
  if (shot !== undefined && (typeof shot !== 'string' || !/^w[a-zA-Z0-9-]{1,80}$/.test(shot))) fail('invalid_shot');
  if (roi !== undefined && (!vector(roi, 4) || roi[0] < 0 || roi[1] < 0 || roi[2] < 1 || roi[3] < 1 || !shot)) fail('invalid_scoped_roi');
  const req = { cmd: 'window_screenshot', target, max_edge: maxEdge };
  if (window !== undefined) req.window = selector(window);
  if (roi !== undefined) req.roi = roi;
  if (shot !== undefined) req.shot = shot;
  const out = await callBridge(req, { timeoutMs });
  if (!out || out.ok !== true) {
    const code = typeof out?.error === 'string' && /^[a-z_]{1,64}$/.test(out.error) ? out.error : 'scoped_capture_unavailable';
    fail(code);
  }
  const w = out.window;
  if (out.capture_version !== 1 || out.target !== target || out.backend !== 'printwindow'
    || !w || w.executable !== EXES[target] || !decimal(w.hwnd) || !integer(w.pid, 1, 0xffffffff) || !decimal(w.process_started)
    || !vector(w.rect, 4) || w.rect[2] < 1 || w.rect[3] < 1 || w.rect[2] * w.rect[3] > 16777216
    || !Array.isArray(w.owner_chain) || w.owner_chain.length > 8 || !w.owner_chain.every(decimal)
    || !vector(out.roi, 4) || out.roi[0] < 0 || out.roi[1] < 0 || out.roi[2] < 1 || out.roi[3] < 1
    || out.roi[0] + out.roi[2] > w.rect[2] || out.roi[1] + out.roi[3] > w.rect[3]
    || !vector(out.origin, 2) || out.origin[0] !== w.rect[0] + out.roi[0] || out.origin[1] !== w.rect[1] + out.roi[1]
    || !integer(out.width, 1, maxEdge) || !integer(out.height, 1, maxEdge)
    || typeof out.shot !== 'string' || !/^w[a-zA-Z0-9-]{1,80}$/.test(out.shot)
    || typeof out.captured_at !== 'string' || !Number.isFinite(Date.parse(out.captured_at))) fail('unverified_window_capture');
  if (window && ['hwnd','pid','process_started'].some(k => w[k] !== window[k])) fail('window_identity_changed');
  const scale = Math.min(1, maxEdge / Math.max(out.roi[2], out.roi[3]));
  if (!Number.isFinite(out.scale) || Math.abs(out.scale - scale) > 0.000001
    || out.width !== scaledDimension(out.roi[2] * scale) || out.height !== scaledDimension(out.roi[3] * scale)
    || (roi && roi.some((v, i) => v !== out.roi[i]))) fail('unverified_capture_geometry');
  if (!integer(out.bytes, 33, MAX_IMAGE_BYTES) || typeof out.base64 !== 'string'
    || out.base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(out.base64)) fail('invalid_capture_image');
  const png = Buffer.from(out.base64, 'base64');
  if (png.length !== out.bytes || png.toString('base64') !== out.base64
    || !png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
    || png.readUInt32BE(8) !== 13 || png.toString('ascii',12,16) !== 'IHDR'
    || png.readUInt32BE(16) !== out.width || png.readUInt32BE(20) !== out.height
    || out.sha256 !== createHash('sha256').update(png).digest('hex')) fail('invalid_capture_image');
  // Project only the finite contract; do not pass unrelated bridge fields to MCP.
  return { png, out: { ok: true, capture_version: 1, target, window: { ...selector({hwnd:w.hwnd,pid:w.pid,process_started:w.process_started}), executable:w.executable, rect:w.rect, owner_chain:w.owner_chain },
    roi:out.roi, backend:out.backend, captured_at:out.captured_at, sha256:out.sha256,
    width:out.width, height:out.height, bytes:out.bytes, scale:out.scale, origin:out.origin, shot:out.shot } };
}
