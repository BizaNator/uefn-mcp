// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

import { randomUUID } from 'node:crypto';
import { captureDiagnostic } from './presence-diagnostics.js';

export const STILL_MAX_BYTES = 1024 * 1024;
export const STILL_RETRY_MS = 5 * 60_000;

/** Capture only the main UEFN window belonging to the proven local editor process. */
export async function captureEditorStill(captureWindow, timedEditor) {
  for (const [maxEdge, quality] of [[1280, 72], [960, 55], [720, 45]]) {
    const shot = await captureWindow({ target: 'uefn', timedEditor, maxEdge, format: 'jpeg', quality,
      captureTimeout: 8, timeoutMs: 10_000 });
    if (shot.image.length <= STILL_MAX_BYTES) return { image: shot.image, captured_at: shot.out.captured_at };
  }
  throw new Error('still_too_large');
}

export function createStillUploader({ capture, now = () => Date.now(), env = process.env } = {}) {
  const attempted = new Map();
  let busy = false;
  let failedAt = -Infinity;
  const enabled = () => env.UEFN_MACHINE_STILLS !== '0' && env.UEFN_MACHINE_PRESENCE !== '0'
    && env.UEFN_HOSTED_EDITOR_RELAY !== '0';
  return async function uploadStill({ checkin, relay, machine_id, matchesRegistration, identifyStillProject, sendStill, current = () => true }) {
    if (!enabled()) return { state: 'disabled' };
    if (busy) return { state: 'busy' };
    if (relay?.state !== 'running' || relay.stop_requested || relay.engine !== 'uefn'
      || !relay.org_id || !relay.project_id || relay.machine_id !== machine_id
      || typeof matchesRegistration !== 'function' || typeof identifyStillProject !== 'function' || typeof sendStill !== 'function') return { state: 'not_routed' };
    if (checkin?.error || !Array.isArray(checkin?.studios) || checkin.studios.some(s => s?.command)) return { state: 'not_due' };
    const matching = checkin.studios.filter(s => s?.org_id === relay.org_id);
    if (matching.length !== 1) return { state: 'not_due' };
    const [studio] = matching;
    const interval = studio.stills_interval_min;
    if (studio.ok !== true || studio.stills_enabled !== true || !Number.isSafeInteger(interval) || interval <= 0
      || !Array.isArray(studio.stills_apps) || !studio.stills_apps.includes('uefn')) return { state: 'not_due' };

    const t = now();
    if (t - (attempted.get(relay.org_id) ?? -Infinity) < interval * 60_000) return { state: 'not_due' };
    if (t - failedAt < STILL_RETRY_MS) return { state: 'waiting_retry' };

    const routing = { org_id: relay.org_id, project_id: relay.project_id, machine_id };
    busy = true;
    try {
      let shot;
      try {
        shot = await capture(routing, matchesRegistration, identifyStillProject, () => current() && enabled());
      } catch (err) {
        failedAt = now();
        return { state: 'capture_failed', reason: captureDiagnostic(err) };
      }
      if (!shot) {
        failedAt = now();
        return { state: 'not_routed' };
      }
      if (!shot.current() || !current() || !enabled()) return { state: 'not_routed' };
      attempted.set(routing.org_id, now());
      try {
        const out = await sendStill({
          org_id: routing.org_id, machine_id, content_type: 'image/jpeg', app: 'uefn',
          captured_at: shot.captured_at, data_base64: shot.image.toString('base64'),
          request_id: `still:${randomUUID().replaceAll('-', '')}`,
        });
        if (out?.error || out?.code) return { state: 'upload_failed' };
        return { state: 'uploaded' };
      } catch {
        // A lost acknowledgement may have committed. Wait for the next interval
        // before taking a new picture, just as for a definitive refusal.
        return { state: 'upload_failed' };
      }
    } finally {
      busy = false;
    }
  };
}
