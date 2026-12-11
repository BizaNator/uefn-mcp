// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Native client for the UEFN "Verse Workflow Server" — the TCP service the
// RUNNING UEFN editor hosts on 127.0.0.1:1962. This is what the VS Code Verse
// extension talks to when you run "Push Verse Changes" / compile. Speaking it
// directly here lets uefn-mcp trigger builds with NO VS Code and NO third-party
// vscode-mcp dependency.
//
// Protocol (reverse-engineered from epicgames.verse out/verse_workflow_server/*):
//   transport : TCP, UTF-8
//   framing   : LSP-style  "Content-Length: <bytes>\r\n\r\n<json>"
//   envelope  : { seq, type, command, params }   type 0=Notification 1=Request 2=Response
//   requests  : compileProject {}            -> { message, numWarnings, numErrors }
//               pushChanges <bool verseOnly> -> <string>
//   notifs    : logMessage {type,message} | updateBuildState <int> | canPushVerseChanges <bool>

import net from 'net';
import { readEditorPortRuntime } from './editor-execution-guard.js';
import { activeEditorRuntime, editorRequestSignal, withEditorRuntimeLock } from './editor-runtime-lock.js';

const TWO_CRLF = '\r\n\r\n';

export const MessageType = { Notification: 0, Request: 1, Response: 2 };

// Keep in sync with VerseWorkflowProtocol (BuildState.cpp / Severity).
export const BUILD_STATE = { 0: 'Success', 1: 'Warnings', 2: 'Errors', 3: 'Building', 4: 'NoBuild' };
export const SEVERITY = { 1: 'Error', 2: 'Warning', 3: 'Info', 4: 'Log' };

export class VerseWorkflowClient {
  constructor({ host, port } = {}) {
    // Self-default to the env vars so the client honors a remote/SSH-tunnel
    // target even if constructed without config. Callers that pass CONFIG.verseWorkflow
    // still win; this only fills in when host/port are omitted.
    // See docs/REMOTE-EDITOR-OVER-SSH.md.
    this.host = host || process.env.VERSE_WORKFLOW_HOST || '127.0.0.1';
    this.port = port || Number(process.env.VERSE_WORKFLOW_PORT) || 1962;
    this.socket = null;
    this.connected = false;
    this.seq = 1;
    this.pending = new Map();   // seq -> callback(response) => handled?
    this.rawData = Buffer.alloc(0);
    this.contentLength = -1;
    this.logs = [];             // collected logMessage lines (during a build)
    this.buildState = null;     // last updateBuildState (string label)
    this.canPush = false;       // last canPushVerseChanges
  }

  /** Connect to the running UEFN editor's workflow server. Rejects clearly if it's not up. */
  runtime() { return readEditorPortRuntime(this.host, this.port); }

  async connect({ timeoutMs = 10_000 } = {}) {
    this.connectedRuntime = await this.runtime();
    const active = activeEditorRuntime();
    if (active && this.connectedRuntime?.id !== active) throw new Error('native_editor_identity_changed');

    return new Promise((resolve, reject) => {
      const sock = net.createConnection(this.port, this.host);
      this.socket = sock;
      const fail = (err) => {
        clearTimeout(timer);
        sock.destroy();
        const code = (err && (err.code || err.message)) || 'unknown';
        reject(new Error(
          `Cannot reach the Verse Workflow Server at ${this.host}:${this.port} (${code}). ` +
          `Make sure the UEFN editor is running with the project open on this machine.`
        ));
      };
      const timer = setTimeout(() => fail(new Error('connect timeout')), timeoutMs);
      sock.once('error', fail);
      sock.once('connect', () => {
        clearTimeout(timer);
        sock.removeListener('error', fail);
        this.connected = true;
        sock.on('data', (d) => this._handleData(d));
        sock.on('error', () => { this.connected = false; });
        sock.on('close', () => { this.connected = false; });
        resolve();
      });
    });
  }

  close() {
    if (this.socket) { this.socket.end(); this.socket = null; }
    this.connected = false;
  }

  /** Ask the running editor to compile the current project. Resolves when the build finishes. */
  compileProject(opts = {}) {
    this.logs = [];
    return this._editorRequest('compileProject', {}, opts);
  }

  /** Push changes ("Push Verse Changes") into the live session. verseOnly defaults true. */
  pushChanges(verseOnly = true, opts = {}) {
    this.logs = [];
    return this._editorRequest('pushChanges', !!verseOnly, opts);
  }

  async _editorRequest(command, params, opts) {
    const id = this.connectedRuntime?.id;
    const signal = opts.signal ?? editorRequestSignal();
    if (!id) return this._request(command, params, opts);
    return withEditorRuntimeLock(id, async () => {
      if ((await this.runtime())?.id !== id) throw new Error('native_editor_identity_changed');
      signal?.throwIfAborted();
      return this._request(command, params, opts);
    }, { signal });
  }

  // ---- wire protocol -------------------------------------------------------

  _send(type, command, params, cb) {
    const message = { seq: this.seq++, type, command, params: params ?? {} };
    if (type === MessageType.Request) this.pending.set(message.seq, cb);
    const json = JSON.stringify(message);
    this.socket.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}${TWO_CRLF}${json}`, 'utf8');
    return message.seq;
  }

  _request(command, params, { timeoutMs = 180_000 } = {}) {
    return new Promise((resolve, reject) => {
      let seq;
      const timer = setTimeout(() => {
        if (seq != null) this.pending.delete(seq);
        // The socket connecting but the request never answering almost always
        // means the EDITOR is blocked by a modal dialog — most often UEFN's
        // "Select Content to Save" prompt, which appears after placements/
        // deletions and silently wedges the Verse build channel. The Python
        // relay can still execute through it, so a responsive run_editor_python
        // does NOT prove the editor is unblocked (this cost a full debug cycle
        // on the CCA project, 2026-07-22). Take a cu_screenshot and dismiss the
        // dialog, then retry.
        reject(new Error(
          `Verse Workflow request '${command}' timed out after ${timeoutMs}ms. ` +
          `If the socket connected, the editor is most likely blocked by a modal dialog ` +
          `(commonly "Select Content to Save"). Run cu_screenshot to look for it and dismiss it, ` +
          `then retry. Note: run_editor_python can still succeed while such a dialog is up, ` +
          `so a working relay does not mean the editor is unblocked.`));
      }, timeoutMs);
      seq = this._send(MessageType.Request, command, params, (response) => {
        if (response.result !== undefined) {
          clearTimeout(timer);
          resolve(response.result);
          return true;
        }
        if (response.error !== undefined) {
          clearTimeout(timer);
          const e = typeof response.error === 'string' ? response.error : JSON.stringify(response.error);
          reject(new Error(e));
          return true;
        }
        return false;
      });
    });
  }

  _handleData(data) {
    this.rawData = Buffer.concat([this.rawData, data]);
    while (true) {
      if (this.contentLength >= 0) {
        if (this.rawData.length >= this.contentLength) {
          const body = this.rawData.toString('utf8', 0, this.contentLength);
          this.rawData = this.rawData.slice(this.contentLength);
          this.contentLength = -1;
          if (body.length > 0) this._dispatch(body);
          continue;
        }
      } else {
        const idx = this.rawData.indexOf(TWO_CRLF);
        if (idx !== -1) {
          const header = this.rawData.toString('utf8', 0, idx);
          for (const line of header.split('\r\n')) {
            const pair = line.split(/: +/);
            if (pair[0] === 'Content-Length') this.contentLength = +pair[1];
          }
          this.rawData = this.rawData.slice(idx + TWO_CRLF.length);
          continue;
        }
      }
      break;
    }
  }

  _dispatch(body) {
    let msg;
    try { msg = JSON.parse(body); } catch { return; }
    if (typeof msg.type === 'undefined') return;
    switch (msg.type) {
      case MessageType.Notification:
        this._onNotification(msg.command, msg.params);
        break;
      case MessageType.Response: {
        const cb = this.pending.get(msg.seq);
        if (cb) { this.pending.delete(msg.seq); cb(msg); }
        break;
      }
      // Incoming server->client Requests are not used by our flows; ignore safely.
      default:
        break;
    }
  }

  _onNotification(command, params) {
    if (command === 'logMessage' && params && typeof params.message === 'string') {
      this.logs.push({ severity: SEVERITY[params.type] || String(params.type), message: params.message });
    } else if (command === 'updateBuildState') {
      this.buildState = BUILD_STATE[params] ?? params;
    } else if (command === 'canPushVerseChanges') {
      this.canPush = !!params;
    }
  }
}

/** Convenience: connect, run fn(client), always close. */
export async function withVerseWorkflow(config, fn) {
  const client = new VerseWorkflowClient(config);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}
