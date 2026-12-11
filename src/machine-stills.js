// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Timed pictures for the Studio Machines page. While UEFN is open, the presence loop takes one
// picture of the UEFN editor window (never the whole screen) every stills_interval_min minutes,
// as each Studio's check-in answer gives it, and uploads it with studio_machine_still_upload.
// The Portal shows the newest one as the PC's screen on its Machines card.
//
// The picture comes from the Computer-Use bridge (:8766, uefn_cu_bridge.py), which
// init_unreal.py starts with the editor. When the bridge is not running there is no picture;
// the reason is kept and tried again in five minutes. Nothing is captured while UEFN is closed.
// Opt out on this PC: UEFN_MACHINE_STILLS=0. A Studio owner turns pictures off for the whole
// Studio with an interval of 0 (Machines page, Timed pictures).
import { createHash } from 'node:crypto';

export const STILL_MAX_BYTES = 1024 * 1024;
export const STILL_RETRY_MS = 5 * 60_000;
// A tick runs about once a minute: take the picture when its minute has nearly come.
const SLACK_MS = 30_000;

/** The Studios that want a picture from this PC now, from one check-in answer. */
export function stillsDue(checkin, last = {}, now = Date.now()) {
  const due = [];
  for (const s of Array.isArray(checkin?.studios) ? checkin.studios : []) {
    if (!s?.ok || typeof s.org_id !== 'string' || s.stills_enabled === false) continue;
    const every = Number(s.stills_interval_min);
    if (!Number.isFinite(every) || every <= 0) continue;
    // The Studio chose which apps a picture may show. This loop only takes the UEFN editor.
    if (Array.isArray(s.stills_apps) && s.stills_apps.length && !s.stills_apps.includes('uefn')) continue;
    const at = last[s.org_id] || 0;
    if (now - at >= every * 60_000 - SLACK_MS) due.push(s.org_id);
  }
  return due;
}

/** One editor picture as JPEG within the server's 1 MiB limit, or throws with a short code. */
export async function captureEditorStill(captureWindow) {
  for (const [maxEdge, quality] of [[1280, 72], [960, 55], [720, 45]]) {
    const shot = await captureWindow({ target: 'uefn', maxEdge, format: 'jpeg', quality, timeoutMs: 15_000 });
    if (shot.image.length <= STILL_MAX_BYTES) return { image: shot.image, captured_at: shot.out?.captured_at || new Date().toISOString() };
  }
  throw new Error('still_too_large');
}

/**
 * Make the uploader the presence loop calls after each check-in.
 * deps: hosted (call), capture (() => {image, captured_at}), now, env, log.
 */
export function createStillUploader({ hosted, capture, now = () => Date.now(), env = process.env } = {}) {
  const last = {};
  let failedAt = 0;
  let lastError = '';
  return async function uploadStill({ checkin, running, machine_id }) {
    if (env.UEFN_MACHINE_STILLS === '0') return { state: 'disabled' };
    if (!running) return { state: 'uefn_closed' };
    if (!checkin || checkin.error) return { state: 'no_checkin' };
    const t = now();
    const due = stillsDue(checkin, last, t);
    if (!due.length) return { state: 'not_due' };
    if (failedAt && t - failedAt < STILL_RETRY_MS) return { state: 'waiting_retry', error: lastError };
    let shot;
    try {
      shot = await capture();
    } catch (error) {
      failedAt = t;
      lastError = String(error?.message || error).replace(/[^\w .:-]/g, '').slice(0, 80) || 'capture_failed';
      return { state: 'capture_failed', error: lastError };
    }
    failedAt = 0;
    lastError = '';
    const data_base64 = Buffer.from(shot.image).toString('base64');
    const request_id = `still:${createHash('sha256').update(shot.image).digest('hex').slice(0, 32)}`;
    const sent = [];
    const failed = [];
    for (const org_id of due) {
      try {
        const out = await hosted.call('studio_machine_still_upload', {
          org_id, machine_id, content_type: 'image/jpeg', data_base64, captured_at: shot.captured_at, app: 'uefn', request_id,
        });
        if (out?.error || out?.code) throw new Error(String(out.code || out.error).slice(0, 80));
        last[org_id] = t;
        sent.push(org_id);
      } catch (error) {
        // A Studio that refused (no storage, too large) is tried again at its next interval, not every minute.
        last[org_id] = t;
        failed.push(String(error?.message || error).replace(/[^\w .:-]/g, '').slice(0, 80));
      }
    }
    return { state: sent.length ? 'uploaded' : 'upload_failed', studios: sent.length, bytes: shot.image.length, ...(failed.length ? { error: failed[0] } : {}) };
  };
}
