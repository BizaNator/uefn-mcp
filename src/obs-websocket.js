// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Small obs-websocket v5 client (RPC version 1) for the private recorder.
// It speaks to one OBS on this machine: hello, identify with the password
// challenge, then request and response pairs. No events are subscribed.
import { createHash, randomUUID } from 'node:crypto';

const OP = Object.freeze({ hello: 0, identify: 1, identified: 2, request: 6, response: 7 });
export const OBS_RPC_VERSION = 1;
// obs-websocket request status codes this client reads.
export const OBS_STATUS = Object.freeze({ notReady: 207, resourceNotFound: 600, resourceAlreadyExists: 601 });

export class ObsRequestError extends Error {
  constructor(requestType, status = {}) {
    super(`${requestType} failed (${status.code ?? 'no code'})${status.comment ? `: ${status.comment}` : ''}`);
    this.name = 'ObsRequestError';
    this.requestType = requestType;
    this.code = status.code;
    this.comment = status.comment;
  }
}

/** The authentication string obs-websocket expects for a Hello challenge. */
export function obsAuthResponse(password, salt, challenge) {
  const secret = createHash('sha256').update(`${password}${salt}`).digest('base64');
  return createHash('sha256').update(`${secret}${challenge}`).digest('base64');
}

/**
 * Connect and identify. Resolves to { hello, call, close }.
 * call(requestType, requestData) resolves to responseData or rejects with ObsRequestError.
 */
export function connectObs({ host = '127.0.0.1', port, password = '', timeoutMs = 5000, WebSocketImpl = globalThis.WebSocket } = {}) {
  if (typeof WebSocketImpl !== 'function') {
    return Promise.reject(Object.assign(new Error('This Node.js has no built-in WebSocket client. The recorder needs Node.js 22 or later.'), { code: 'websocket_unavailable' }));
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.reject(Object.assign(new Error('recorder control port is not a port number'), { code: 'invalid_port' }));
  }
  return new Promise((resolve, reject) => {
    const pending = new Map();
    let identified = false;
    let settled = false;
    let hello = null;
    let socket;
    const failAll = (error) => {
      for (const { reject: rejectCall, timer } of pending.values()) { clearTimeout(timer); rejectCall(error); }
      pending.clear();
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (error) { try { socket?.close(); } catch { /* already closed */ } reject(error); } else resolve(value);
    };
    const deadline = setTimeout(() => finish(Object.assign(new Error('recorder control connection timed out'), { code: 'connect_timeout' })), timeoutMs);
    try { socket = new WebSocketImpl(`ws://${host}:${port}`); }
    catch (error) { finish(Object.assign(new Error(`recorder control connection failed: ${error?.message || error}`), { code: 'connect_failed' })); return; }

    const send = (op, d) => socket.send(JSON.stringify({ op, d }));
    const client = {
      get hello() { return hello; },
      call(requestType, requestData = {}, { timeoutMs: callTimeout = 10000 } = {}) {
        return new Promise((resolveCall, rejectCall) => {
          if (!identified) { rejectCall(Object.assign(new Error('recorder control connection is closed'), { code: 'not_connected' })); return; }
          const requestId = randomUUID();
          const timer = setTimeout(() => {
            pending.delete(requestId);
            rejectCall(Object.assign(new Error(`${requestType} timed out`), { code: 'request_timeout' }));
          }, callTimeout);
          pending.set(requestId, { resolve: resolveCall, reject: rejectCall, timer, requestType });
          try { send(OP.request, { requestType, requestId, requestData }); }
          catch (error) { clearTimeout(timer); pending.delete(requestId); rejectCall(error); }
        });
      },
      close() {
        identified = false;
        failAll(Object.assign(new Error('recorder control connection is closed'), { code: 'not_connected' }));
        try { socket.close(); } catch { /* already closed */ }
      },
    };

    socket.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
      const d = message?.d || {};
      if (message.op === OP.hello) {
        hello = { obsWebSocketVersion: d.obsWebSocketVersion, rpcVersion: d.rpcVersion, authRequired: Boolean(d.authentication) };
        const identify = { rpcVersion: OBS_RPC_VERSION, eventSubscriptions: 0 };
        if (d.authentication) identify.authentication = obsAuthResponse(password, d.authentication.salt, d.authentication.challenge);
        try { send(OP.identify, identify); } catch (error) { finish(error); }
      } else if (message.op === OP.identified) {
        identified = true;
        finish(null, client);
      } else if (message.op === OP.response) {
        const entry = pending.get(d.requestId);
        if (!entry) return;
        pending.delete(d.requestId);
        clearTimeout(entry.timer);
        if (d.requestStatus?.result) entry.resolve(d.responseData || {});
        else entry.reject(new ObsRequestError(entry.requestType, d.requestStatus));
      }
    });
    socket.addEventListener('close', (event) => {
      identified = false;
      // 4009 is obs-websocket's "authentication failed" close code.
      const code = event?.code === 4009 ? 'auth_failed' : 'connection_closed';
      const error = Object.assign(new Error(code === 'auth_failed' ? 'recorder control password was rejected' : 'recorder control connection closed'), { code });
      failAll(error);
      finish(error);
    });
    socket.addEventListener('error', () => {
      finish(Object.assign(new Error('recorder control connection failed'), { code: 'connect_failed' }));
    });
  });
}
