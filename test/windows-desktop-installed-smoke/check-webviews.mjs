// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const CHAT = 'https://uefnmcp.com/portal/messages';
const CHAT_MARKER = 'Offline Desktop Chat';
const SETTINGS = /^(?:tauri:\/\/localhost|https?:\/\/tauri\.localhost)(?:\/|$)/;
const LOCAL = /^(?:tauri:\/\/localhost|https?:\/\/(?:tauri|ipc)\.localhost)(?:\/|$)/;

function insistLocalSocket(address, port) {
  const socket = new URL(address);
  assert.equal(socket.protocol, 'ws:');
  assert.equal(socket.hostname, '127.0.0.1');
  assert.equal(Number(socket.port), port);
  assert.match(socket.pathname, /^\/devtools\/browser\//);
  return socket;
}

async function until(label, condition, ms = 15_000) {
  const deadline = Date.now() + ms;
  do {
    const result = await condition();
    if (result) return result;
    await delay(150);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

async function attach({ port, fetchImpl }) {
  const version = await until('the installed WebView2 loopback endpoint', async () => {
    try {
      const result = await fetchImpl('http://127.0.0.1:' + port + '/json/version', {
        redirect: 'error', signal: AbortSignal.timeout(650),
      });
      return result.ok ? await result.json() : null;
    } catch { return null; }
  }, 25_000);
  const socket = new WebSocket(insistLocalSocket(version.webSocketDebuggerUrl, port));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error('WebView2 socket did not open')); }, 4_000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('WebView2 socket failed to open')); }, { once: true });
  });
  let sequence = 0;
  const callbacks = new Map();
  const sessions = new Set();
  const failures = [];
  let servedChat = 0;
  let blockedDocuments = 0;

  function send(method, params = {}, sessionId, timeout = 4_000) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        callbacks.delete(id);
        reject(new Error('WebView2 did not respond to ' + method));
      }, timeout);
      callbacks.set(id, message => {
        clearTimeout(timer);
        if (message.error) reject(new Error('WebView2 command failed: ' + method));
        else resolve(message.result ?? {});
      });
      if (socket.readyState !== WebSocket.OPEN) {
        clearTimeout(timer);
        callbacks.delete(id);
        reject(new Error('WebView2 closed before ' + method));
      } else {
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }
    });
  }

  async function handleEvent(message) {
    const { method, params, sessionId } = message;
    if (method === 'Target.attachedToTarget') {
      if (params.targetInfo.type === 'page') {
        await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, params.sessionId);
        sessions.add(params.sessionId);
      }
      await send('Runtime.runIfWaitingForDebugger', {}, params.sessionId);
    } else if (method === 'Target.detachedFromTarget') {
      sessions.delete(params.sessionId);
    } else if (method === 'Fetch.requestPaused') {
      const { requestId, request, resourceType } = params;
      if (request.url === CHAT && resourceType === 'Document' && request.method === 'GET') {
        servedChat++;
        await send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=UTF-8' }, { name: 'Cache-Control', value: 'no-store' }],
          body: Buffer.from('<!doctype html><title>Offline Chat</title><h1 id="ci-chat-ready">' + CHAT_MARKER + '</h1>').toString('base64'),
        }, sessionId);
      } else if (LOCAL.test(request.url) || request.url === 'about:blank' || request.url.startsWith('data:')) {
        await send('Fetch.continueRequest', { requestId }, sessionId);
      } else {
        if (resourceType === 'Document') blockedDocuments++;
        await send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId);
      }
    }
  }

  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id !== undefined) {
      const respond = callbacks.get(message.id);
      callbacks.delete(message.id);
      respond?.(message);
    } else {
      void handleEvent(message).catch(error => failures.push(error));
    }
  });
  try {
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'page' }, { exclude: true }] });
  } catch (error) {
    socket.close();
    throw error;
  }
  return {
    send, sessions, close: () => socket.close(),
    assertNetwork() {
      if (failures.length) throw failures[0];
      assert.equal(servedChat, 1, 'Chat must render precisely one fulfilled local document');
      assert.equal(blockedDocuments, 0, 'No unexpected document navigation');
    },
  };
}

const SETTINGS_STATE = '(' + (async () => {
  if (!window.__TAURI__?.core?.invoke) return null;
  const words = document.getElementById('words')?.textContent;
  const chat = document.querySelector('[data-open="chat"]');
  if (!chat || !words) return null;
  const state = await window.__TAURI__.core.invoke('get_state');
  const { left, top, width, height } = chat.getBoundingClientRect();
  if (!width || !height) return null;
  return { app: state.app_version, client: state.client_version, signedIn: state.view.signed_in,
    clientStatus: state.view.client, autoUpdate: state.settings.auto_update, renderedSignedOut: words === 'Not signed in yet',
    x: left + width / 2, y: top + height / 2 };
}).toString() + ')()';

const CHAT_STATE = '(' + (() => {
  const marker = document.querySelector('#ci-chat-ready');
  if (!marker) return null;
  const { width, height } = marker.getBoundingClientRect();
  return width && height && document.visibilityState === 'visible' ? marker.textContent : null;
}).toString() + ')()';

export async function checkWebviews({ port, expectedApp, expectedClient, fetchImpl = fetch }) {
  assert.ok(Number.isInteger(port) && port > 1023 && port < 65536);
  const browser = await attach({ port, fetchImpl });
  async function evalIn(session, expression) {
    const response = await browser.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    }, session, 1800);
    if (response.exceptionDetails) throw new Error('The tested WebView script did not respond normally');
    return response.result?.value;
  }
  try {
    const settings = await until('bundled Settings IPC', async () => {
      for (const session of browser.sessions) {
        const url = await evalIn(session, 'location.href');
        if (!SETTINGS.test(url)) continue;
        const snapshot = await evalIn(session, SETTINGS_STATE);
        if (snapshot) return { session, snapshot };
      }
      return null;
    }, 20_000);
    assert.equal(settings.snapshot.app, expectedApp);
    assert.equal(settings.snapshot.client, expectedClient);
    assert.equal(settings.snapshot.signedIn, false);
    assert.equal(settings.snapshot.autoUpdate, false);
    console.log('Installed Settings rendered with the expected app and client versions.');
    let lastClientState = settings.snapshot.clientStatus;
    const ready = await until('the installed signed-out resident', async () => {
      const snapshot = await evalIn(settings.session, SETTINGS_STATE);
      lastClientState = snapshot?.clientStatus;
      return snapshot?.renderedSignedOut && snapshot.clientStatus === 'running' ? snapshot : null;
    }, 25_000).catch(error => {
      if (['running', 'restarting', 'stopped', 'missing'].includes(lastClientState)) {
        console.error('Last installed client state: ' + lastClientState);
      }
      throw error;
    });
    for (const type of ['mousePressed', 'mouseReleased']) {
      await browser.send('Input.dispatchMouseEvent', {
        type, x: ready.x, y: ready.y, button: 'left', clickCount: 1,
        buttons: type === 'mousePressed' ? 1 : 0,
      }, settings.session);
    }
    await until('a separate visible Chat window with its offline document', async () => {
      for (const session of browser.sessions) {
        if (session === settings.session) continue;
        if (await evalIn(session, 'location.href') === CHAT && await evalIn(session, CHAT_STATE) === CHAT_MARKER) return true;
      }
      return false;
    }, 15_000);
    const after = await evalIn(settings.session, SETTINGS_STATE);
    assert.equal(after?.app, expectedApp, 'Installed Settings IPC must still work after Chat opens');
    browser.assertNetwork();
    console.log('Installed Settings IPC is responsive and Chat opened its visible offline document.');
  } finally {
    browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkWebviews({ port: Number(process.argv[2]), expectedApp: process.argv[3], expectedClient: process.argv[4] });
}
