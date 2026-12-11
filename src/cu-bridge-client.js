// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Talk to the standalone Computer-Use desktop bridge (uefn_cu_bridge.py) over a
// loopback socket. The in-editor relay (uefn_pyrelay.py, :8765) can only see the
// game VIEWPORT and the `unreal` API — it cannot screenshot the Slate editor
// chrome (Details panel, menus) nor inject OS mouse/keyboard. The CU bridge is a
// SEPARATE desktop process (:8766) running in the interactive session that
// captures the screen and injects mouse/keyboard input. One JSON request per
// connection, one JSON line back — same framing as the editor relay.

import net from 'net';
import { prepareOperatorInput } from './operator-seat.js';

const HOST = process.env.CU_BRIDGE_HOST || '127.0.0.1';
const PORT = Number(process.env.CU_BRIDGE_PORT) || 8766;

/**
 * Send one command to the CU bridge and await its JSON reply.
 * Resolves to the bridge's response object (e.g. { ok, ... }).
 */
export async function callBridge(payload, { timeoutMs = 30_000, host = HOST, port = PORT, maxResponseBytes = 16 * 1024 * 1024 } = {}) {
  const request = await prepareOperatorInput(payload, { host });
  return new Promise((resolve, reject) => {
    if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 16 * 1024 * 1024) { reject(new Error('invalid_response_limit')); return; }
    const sock = net.createConnection(port, host);
    let received = 0;
    let buf = '';
    let done = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* ignore */ }
      fn(arg);
    };
    const timer = setTimeout(
      () => finish(reject, Object.assign(new Error(`CU bridge timed out after ${timeoutMs}ms — is uefn_cu_bridge.py running on ${host}:${port}?`), { code: 'bridge_timeout' })),
      timeoutMs
    );
    sock.on('connect', () => {
      sock.write(JSON.stringify(request) + '\n', 'utf8');
    });
    sock.on('data', (d) => {
      received += d.length;
      if (received > maxResponseBytes) { finish(reject, new Error('bridge_response_too_large')); return; }
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        try { finish(resolve, JSON.parse(buf.slice(0, nl))); }
        catch (e) { finish(reject, e); }
      }
    });
    sock.on('end', () => { if (!done) finish(reject, new Error('bridge_response_incomplete')); });
    sock.on('error', (e) => finish(
      reject,
      Object.assign(new Error(`Cannot reach CU bridge ${host}:${port} — is uefn_cu_bridge.py running in the interactive desktop session? (${e.code || e.message})`), { code: 'bridge_unreachable' })
    ));
  });
}
