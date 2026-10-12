// UEFN-593 protocol-2 candidate. Legacy untyped Python is fail-closed.
import net from 'node:net';
import { randomUUID } from 'node:crypto';
const HOST = process.env.UEFN_RELAY_HOST || '127.0.0.1';
const PORT = Number(process.env.UEFN_RELAY_PORT) || 8765;

function cancelRequest(id, host, port) {
  const socket = net.createConnection(port, host);
  socket.setTimeout(1000, () => socket.destroy());
  socket.on('connect', () => socket.end(JSON.stringify({ protocol: 2, command: 'cancel', request_id: id }) + '\n'));
  socket.on('error', () => socket.destroy());
  socket.on('data', () => socket.destroy());
}

export function runEditorRequest(operation, assets = [], {
  timeoutMs = 30_000, host = HOST, port = PORT, requestId = randomUUID(), signal,
} = {}) {
  if (!['read_state', 'save_assets'].includes(operation)) return Promise.reject(new Error('typed operation required'));
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 300_000) return Promise.reject(new Error('invalid timeout'));
  if (signal?.aborted) return Promise.reject(new Error('request cancelled before connection'));
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(port, host);
    let buf = '', done = false;
    const finish = (fn, arg, cancel = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (cancel) cancelRequest(requestId, host, port);
      sock.destroy();
      fn(arg);
    };
    const abort = () => finish(reject, new Error(`request ${requestId} cancelled; running outcome may be unknown`), true);
    const timer = setTimeout(() => finish(reject, new Error(`request ${requestId} timed out; cancellation requested, running outcome may be unknown`), true), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    sock.on('connect', () => {
      if (!done) sock.write(JSON.stringify({ protocol: 2, request_id: requestId, operation, assets, timeout: timeoutMs / 1000 }) + '\n');
    });
    sock.on('data', data => {
      buf += data.toString('utf8');
      if (buf.length > 1024 * 1024) return finish(reject, new Error('oversized response'), true);
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      try {
        const response = JSON.parse(buf.slice(0, nl));
        if (response.request_id !== requestId) throw new Error('response request_id mismatch');
        finish(resolve, response);
      } catch (error) { finish(reject, error, true); }
    });
    sock.on('error', error => finish(reject, error, true));
    sock.on('close', () => { if (!done) finish(reject, new Error('relay disconnected before result'), true); });
  });
}

export function runEditorPython() {
  return Promise.reject(new Error('UEFN-593: untyped exec disabled; migrate to reviewed typed operation/authority adapter'));
}
