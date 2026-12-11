// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Run Python INSIDE the live UEFN editor via the localhost socket relay
// (uefn_pyrelay.py, armed in the editor's Python console). UEFN doesn't expose
// UE's Python Remote Execution, so we bridge through a loopback TCP server the
// relay runs inside the editor: send one JSON request, the relay executes it on
// the game thread (full `unreal` API) and returns one JSON line. Loopback-only,
// so no firewall rule and no file share — uefn-mcp connects locally on the host.

import net from 'net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { captureWindow } from './window-capture.js';
import { CONFIG } from './config.js';
import { readEditorPortRuntime, withVerifiedEditorRuntime } from './editor-execution-guard.js';
import { checkDialogsAfterTimeout, formatDialogNote } from './editor-dialogs.js';

const HOST = process.env.UEFN_RELAY_HOST || '127.0.0.1';
const PORT = Number(process.env.UEFN_RELAY_PORT) || 8765;
const SHOTS_DIR = CONFIG.shotsDir;
const SCREENSHOT_TIMEOUT_MS = Number(process.env.UEFN_SCREENSHOT_TIMEOUT_MS) || 4000;

/** Independent of the editor relay, but subject to the exact same window
 * contract as cu_screenshot. No PowerShell/whole-desktop fallback. */
async function defaultCaptureTransport(targetPath, timeoutMs) {
  try {
    // Keep the bridge's capture child inside this caller's short budget.
    const captureTimeout = Math.max(1, Math.min(8, Math.floor(timeoutMs / 1000) - 2));
    const { png } = await captureWindow({ target: 'uefn', timeoutMs, captureTimeout });
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, png, { flag: 'wx', mode: 0o600 });
    return { ok: true };
  } catch (error) { return { ok: false, error: error.message }; }
}

// Defense in depth: bound the wait even if `transport` itself ignores its
// timeoutMs argument or never settles, so a broken capture path can never
// delay the caller beyond timeoutMs + a small fixed slack.
function withHardTimeout(promise, ms, fallback) {
  let timer;
  const guard = new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

/**
 * Best-effort, independent screenshot capture. Resolves to a structured
 * result — never throws, never claims success before it is observed.
 */
export async function captureIndependentScreenshot({
  shotsDir = SHOTS_DIR,
  timeoutMs = SCREENSHOT_TIMEOUT_MS,
  transport = defaultCaptureTransport,
} = {}) {
  const targetPath = `${shotsDir}/timeout-${randomUUID()}.png`;
  const outcome = await withHardTimeout(
    Promise.resolve().then(() => transport(targetPath, timeoutMs)).catch((e) => ({ ok: false, error: e.message })),
    timeoutMs + 250,
    { ok: false, error: 'capture timed out' }
  );
  return outcome.ok
    ? { attempted: true, ok: true, path: targetPath }
    : { attempted: true, ok: false, path: targetPath, error: outcome.error || 'capture failed' };
}

/** The relay's reply when its game-thread wait expired (uefn_pyrelay.py). */
export function isGameThreadTimeout(error) {
  return typeof error === 'string' && /game-thread timeout/i.test(error);
}

/** Normalize a dialog-check result so a bad payload cannot hang the relay call. */
function dialogPayload(raw) {
  const dialogs = raw && Array.isArray(raw.dialogs) ? raw.dialogs : [];
  const check = raw && typeof raw === 'object'
    ? { ...raw, dialogs }
    : { checked: false, dialogs: [], error: 'dialog check returned nothing' };
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.dialogs)) {
    check.checked = false;
    if (!check.error) check.error = 'dialog check returned no dialog list';
  }
  let hint;
  try {
    hint = formatDialogNote(check);
  } catch (e) {
    hint = `Dialog check did not run (${e?.message || 'unknown'}); call get_editor_dialogs.`;
  }
  return { dialogs, check, hint };
}

/**
 * Send Python to the live editor and await its result.
 * Set `RESULT = <value>` in your code to return a value.
 * Resolves to { ok, stdout, result, error }.
 *
 * On timeout, makes a best-effort attempt to capture one exact UEFN window through an
 * independent transport (see captureIndependentScreenshot) so operators can
 * tell a modal-dialog stall from a genuine editor/RPC deadlock. Capture is
 * awaited (bounded by screenshotTimeoutMs) so the reported outcome is always
 * truthful — "captured" is only reported after observed success.
 *
 * Every timeout (this client's timer, or the relay's own "game-thread
 * timeout" reply) also lists the editor's open dialog windows (see
 * editor-dialogs.js). Most relay timeouts are an unseen modal. The client
 * timeout error carries them as `err.dialogs`; a relay timeout reply gets
 * `dialogs` and `hint` fields.
 */
export function editorPythonRuntime({ host = HOST, port = PORT } = {}) {
  return readEditorPortRuntime(host, port);
}

export function runEditorPython(code, options = {}) {
  return withVerifiedEditorRuntime(() => editorPythonRuntime(options), () => sendEditorPython(code, options),
    { signal: options.signal, expectedRuntimeId: options.expectedEditorRuntimeId });
}

function sendEditorPython(code, {
  timeoutMs = 30_000,
  host = HOST,
  port = PORT,
  screenshotTransport,
  screenshotTimeoutMs,
  dialogCheck = checkDialogsAfterTimeout,
} = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(port, host);
    let buf = '';
    let done = false;
    let settling = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* ignore */ }
      fn(arg);
    };
    const runDialogCheck = () =>
      Promise.resolve()
        .then(() => dialogCheck())
        .catch((e) => ({ checked: false, dialogs: [], error: e.message }));
    const timer = setTimeout(() => {
      if (done || settling) return;
      settling = true;
      void (async () => {
        let shot = { ok: false, error: 'capture did not run' };
        let dialogRaw = { checked: false, dialogs: [], error: 'dialog check did not run' };
        try {
          const [shotOut, dialogOut] = await Promise.all([
            captureIndependentScreenshot({
              timeoutMs: screenshotTimeoutMs,
              transport: screenshotTransport,
            }).catch((e) => ({ ok: false, error: e?.message || String(e) })),
            runDialogCheck(),
          ]);
          shot = shotOut && typeof shotOut === 'object' ? shotOut : { ok: false, error: 'capture returned nothing' };
          dialogRaw = dialogOut;
        } catch (e) {
          dialogRaw = { checked: false, dialogs: [], error: e?.message || String(e) };
        }
        const { dialogs, check, hint } = dialogPayload(dialogRaw);
        const shotNote = shot.ok
          ? `Best-effort screenshot captured: ${shot.path}`
          : `Best-effort screenshot attempt failed (${shot.error || 'capture failed'}); no artifact saved`;
        const err = new Error(
          `Editor relay timed out after ${timeoutMs}ms — is it armed and UEFN open? ${hint} ${shotNote}`
        );
        err.dialogs = dialogs;
        err.dialogCheck = check;
        finish(reject, err);
      })().catch((e) => {
        const err = new Error(
          `Editor relay timed out after ${timeoutMs}ms — is it armed and UEFN open? Dialog check did not run (${e?.message || 'unknown'}); call get_editor_dialogs.`
        );
        err.dialogs = [];
        err.dialogCheck = { checked: false, dialogs: [], error: e?.message || 'dialog check failed' };
        finish(reject, err);
      });
    }, timeoutMs);
    sock.on('connect', () => {
      sock.write(JSON.stringify({ code, timeout: Math.ceil(timeoutMs / 1000) }) + '\n', 'utf8');
    });
    sock.on('data', async (d) => {
      if (done || settling) return;
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      let out;
      try { out = JSON.parse(buf.slice(0, nl)); }
      catch (e) { finish(reject, e); return; }
      if (out && out.ok === false && isGameThreadTimeout(out.error)) {
        settling = true;
        clearTimeout(timer);
        try {
          const dialogRaw = await runDialogCheck();
          const { dialogs, check, hint } = dialogPayload(dialogRaw);
          out.dialogs = dialogs;
          out.dialogCheck = check;
          out.hint = hint;
        } catch (e) {
          out.dialogs = [];
          out.dialogCheck = { checked: false, dialogs: [], error: e?.message || 'dialog check failed' };
          out.hint = `Dialog check did not run (${e?.message || 'unknown'}); call get_editor_dialogs.`;
        }
      }
      finish(resolve, out);
    });
    sock.on('error', (e) => {
      if (settling) return;
      finish(
        reject,
        new Error(`Cannot reach editor relay ${host}:${port} — is the relay armed (uefn_pyrelay.py) and UEFN open? If UEFN is open: UEFN 44.00 turned project Python off by default, so check the editor log for \`Python disabled via CVar\`, then enable it (client\\setup.ps1 sets pythonExperimental.bEnablePythonForProject; client\\doctor.ps1 checks it; Epic MCP IsPythonReadyForMainProject / EnablePythonForMainProject; or Project Settings > Python) and reload the project. (${e.code || e.message})`)
      );
    });
  });
}
