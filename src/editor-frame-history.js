import { isDeepStrictEqual } from 'node:util';
import { projectCaptureWindow } from './editor-instance-binding.js';

// Evidence from a finished process or a replaced connector cannot regain the
// live session's approval authority. The map holds metadata and no image bytes.
const bySession = new WeakMap();
const MAX_STAGED_FRAMES = 64;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const key = (run, evidence) => JSON.stringify([run, evidence]);

export function rememberStagedEditorFrame(relay, boundWindow, { frame, evidence, scope, run_id, client_id, captured_at }) {
  const out = frame.out;
  if (scope.org_id !== relay.scope.org_id || scope.project_id !== relay.scope.project_id
    || out.target !== 'uefn' || out.backend !== 'printwindow' || !boundWindow || Object.keys(boundWindow).length !== 3
    || !isDeepStrictEqual(projectCaptureWindow(out.window), boundWindow)
    || out.window.pid !== Number(relay.client.instance?.processId)) return;
  if (evidence?.kind !== 'screenshot' || !['image/png', 'image/jpeg'].includes(evidence.content_type)
    || evidence.content_type !== frame.mimeType || evidence.bytes !== frame.image.length || evidence.bytes > MAX_FRAME_BYTES
    || evidence.sha256 !== out.sha256 || evidence.captured_at !== captured_at || !evidence.id) return;
  let frames = bySession.get(relay);
  if (!frames) { frames = new Map(); bySession.set(relay, frames); }
  const id = key(run_id, evidence.id);
  frames.delete(id);
  frames.set(id, { run_id, client_id, evidence_id: evidence.id, sha256: evidence.sha256, captured_at });
  if (frames.size > MAX_STAGED_FRAMES) frames.delete(frames.keys().next().value);
}

export function selectStagedEditorFrame(relay, { run_id, evidence_id, sha256 }) {
  const frame = bySession.get(relay)?.get(key(run_id, evidence_id));
  if (!frame || frame.sha256 !== sha256) throw new Error('staged_editor_frame_not_found_in_current_session');
  return frame;
}
