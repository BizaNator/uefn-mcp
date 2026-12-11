// Streamable HTTP endpoint for uefn-mcp (LAN mode). Default
// http://0.0.0.0:8767/mcp; UEFN_LAN=0 binds 127.0.0.1 only; UEFN_MCP_HTTP=0
// turns it off. Every request needs a uefnmcp bearer (see lan-auth.js).
// The raw Python relays (:8765, :8766) stay on 127.0.0.1; LAN callers reach
// the editor only through this authenticated endpoint.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { bearerFrom, checkHostOrigin, createLanAuthorizer, lanConfig } from './lan-auth.js';
import { runWithCaller } from './request-context.js';

const MAX_BODY = 8 * 1024 * 1024;
const MAX_SESSIONS = 32;

function log(line) {
  try { process.stderr.write(`[uefn-mcp lan] ${line}\n`); } catch { /* ignore */ }
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve(undefined);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function remoteIp(req) {
  return String(req.socket?.remoteAddress || '?').replace(/^::ffff:/, '');
}

/**
 * Build the request handler (exported for tests).
 * @param {{ createServer: () => import('@modelcontextprotocol/sdk/server/mcp.js').McpServer, authorizer: { authorize(token: string): Promise<any> }, logger?: (line: string) => void }} opts
 */
export function createLanHandler({ createServer, authorizer, logger = log, env = process.env, status = () => ({}) }) {
  const sessions = new Map(); // sessionId -> { transport, uid }

  const handler = async (req, res) => {
    const ip = remoteIp(req);
    const url = new URL(req.url || '/', 'http://localhost');
    // DNS-rebinding protection: private-LAN / localhost Host, and an Origin
    // that is absent (CLI agents) or itself private-LAN / localhost.
    const ho = checkHostOrigin(req.headers, env);
    if (!ho.ok) {
      logger(`deny ${ip} ${ho.reason}`);
      return sendJson(res, 403, { jsonrpc: '2.0', error: { code: -32000, message: ho.reason }, id: null });
    }
    // Loopback-only status for doctor.ps1 / client_status: no secrets, no auth.
    if (url.pathname === '/lan-status' && req.method === 'GET') {
      const loop = ip === '127.0.0.1' || ip === '::1';
      if (!loop) return sendJson(res, 404, { error: 'not_found' });
      return sendJson(res, 200, { ...status(), sessions: sessions.size });
    }
    if (url.pathname.replace(/\/+$/, '') !== '/mcp') {
      return sendJson(res, 404, { error: 'not_found', message: 'uefn-mcp serves MCP at /mcp' });
    }
    const verdict = await authorizer.authorize(bearerFrom(req.headers.authorization));
    if (!verdict.allowed) {
      logger(`deny ${ip} uid=${verdict.uid || '-'} ${req.method} (${verdict.reason})`);
      return sendJson(res, 401, { error: 'unauthorized', message: 'Send Authorization: Bearer <your uefnmcp API key or OAuth token>. Only the owner of this client and members of their uefnmcp studio are allowed.' }, { 'www-authenticate': 'Bearer realm="uefn-mcp"' });
    }

    const sessionId = req.headers['mcp-session-id'];
    let body;
    if (req.method === 'POST') {
      try { body = await readJson(req); } catch { return sendJson(res, 400, { error: 'bad_request', message: 'invalid JSON body' }); }
    }

    let entry = sessionId ? sessions.get(String(sessionId)) : undefined;
    if (entry && entry.uid !== verdict.uid) {
      logger(`deny ${ip} uid=${verdict.uid} session owned by another uid`);
      return sendJson(res, 403, { error: 'forbidden', message: 'session belongs to another account' });
    }
    if (!entry) {
      if (sessionId) return sendJson(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
      if (req.method !== 'POST' || !isInitializeRequest(body)) {
        return sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32000, message: 'No session: send initialize first' }, id: null });
      }
      const uid = verdict.uid;
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          // Cap idle sessions: evict the oldest so abandoned clients cannot pile up servers.
          while (sessions.size >= MAX_SESSIONS) {
            const [oldId, old] = sessions.entries().next().value;
            sessions.delete(oldId);
            void old.transport.close().catch(() => {});
          }
          sessions.set(id, { transport, uid });
        },
      });
      transport.onclose = () => { if (transport.sessionId) sessions.delete(transport.sessionId); };
      const server = createServer();
      await server.connect(transport);
      entry = { transport, uid };
      logger(`session ${ip} uid=${uid} (${verdict.reason})`);
    } else if (!verdict.cached) {
      logger(`allow ${ip} uid=${verdict.uid} ${req.method}`);
    }
    // Hosted uefnmcp.com calls made while serving this request use the
    // CALLER's bearer (request-context.js), never the editor owner's.
    const token = bearerFrom(req.headers.authorization);
    await runWithCaller({ token, uid: verdict.uid }, () => entry.transport.handleRequest(req, res, body));
  };
  handler.sessions = sessions;
  return handler;
}

// In-process LAN state for client_status.
const lanState = { config: null, listening: false, handler: null, authorizer: null };

/** LAN listen address, owner sign-in state and active session count. */
export function lanStatus() {
  const config = lanState.config || lanConfig();
  const owner = lanState.authorizer?.ownerStatus ? lanState.authorizer.ownerStatus() : null;
  return {
    enabled: config.enabled,
    lan: config.lan,
    listening: lanState.listening,
    listen: `${config.host}:${config.port}`,
    url: `http://${config.lan ? '<this-pc-lan-ip>' : '127.0.0.1'}:${config.port}/mcp`,
    owner,
    activeSessions: lanState.handler ? lanState.handler.sessions.size : 0,
    note: 'Bearer = caller\'s own uefnmcp key/token; hosted calls run as the caller. Plain HTTP: tokens travel in cleartext on the LAN. UEFN_LAN=0 = localhost only.',
  };
}

/** Start the HTTP endpoint. Resolves to the server, or null when disabled or the port is taken. */
export function startLanServer({ createServer, config = lanConfig(), authorizer = createLanAuthorizer(), logger = log, unref = true } = {}) {
  lanState.config = config;
  lanState.listening = false;
  if (!config.enabled) return Promise.resolve(null);
  const handler = createLanHandler({
    createServer, authorizer, logger,
    status: () => ({ listening: lanState.listening, host: config.host, port: config.port, lan: config.lan, url: `http://${config.host}:${config.port}/mcp`, owner: authorizer.ownerStatus ? authorizer.ownerStatus() : null }),
  });
  lanState.handler = handler;
  lanState.authorizer = authorizer;
  const server = http.createServer((req, res) => {
    handler(req, res).catch((err) => {
      logger(`error ${remoteIp(req)}: ${err?.message || err}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
      else res.end();
    });
  });
  return new Promise((resolve) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') logger(`port ${config.port} in use (another uefn-mcp already serves LAN); continuing stdio-only`);
      else logger(`HTTP endpoint not started: ${err.message}`);
      resolve(null);
    });
    server.listen(config.port, config.host, () => {
      logger(`MCP endpoint http://${config.host}:${config.port}/mcp (${config.lan ? 'LAN' : 'localhost only'}; bearer = uefnmcp key/token)`);
      // Do not keep the process alive once the stdio client goes away.
      if (unref) server.unref();
      lanState.listening = true;
      server.on('close', () => { lanState.listening = false; });
      resolve(server);
    });
  });
}
