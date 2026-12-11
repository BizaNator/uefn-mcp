// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// MCP OAuth 2.1 (PKCE) for the hosted knowledge MCP (VISL-432).
//
// Default path: first hosted call opens the system browser for Discord/OpenAuth
// on https://uefnmcp.com, then stores refresh+access tokens under the user
// profile (never the git repo). Later calls refresh silently.
//
// Native loopback redirect is http://127.0.0.1:<ephemeral-port>/callback.
// HOSTED_MCP_KEY remains a CI/override and is handled by hosted-mcp-client.js.

import { createHash, randomBytes } from 'crypto';
import { createServer } from 'http';
import { spawn } from 'child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';

export const DEFAULT_OAUTH_ISSUER = 'https://uefnmcp.com';
export const OAUTH_DISCOVERY_PATH = '/.well-known/oauth-authorization-server';
export const LOOPBACK_HOST = '127.0.0.1';
export const LOOPBACK_CALLBACK_PATH = '/callback';
export const DEFAULT_OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * Legacy placeholder — never a DCR client on the hosted worker.
 * Older clients wrote this into the token store or used it as a fallback.
 */
export const PLACEHOLDER_OAUTH_CLIENT_ID = 'uefn-mcp';
const REFRESH_SKEW_MS = 60_000;

export function resolveOauthIssuer(hostedUrl, env = process.env) {
  const explicit = env.HOSTED_MCP_OAUTH_ISSUER;
  if (explicit && String(explicit).trim()) {
    return String(explicit).replace(/\/$/, '');
  }
  try {
    const origin = new URL(hostedUrl).origin;
    if (origin && origin !== 'null') return origin;
  } catch { /* fall through */ }
  return DEFAULT_OAUTH_ISSUER;
}

/** Token file lives under the user profile — never next to the repo. */
export function defaultTokenStorePath(env = process.env, platform = process.platform) {
  if (env.HOSTED_MCP_OAUTH_STORE && String(env.HOSTED_MCP_OAUTH_STORE).trim()) {
    return env.HOSTED_MCP_OAUTH_STORE;
  }
  if (env.LOCALAPPDATA) {
    return join(env.LOCALAPPDATA, 'uefn-mcp', 'hosted-mcp-oauth.json');
  }
  if (env.XDG_CONFIG_HOME) {
    return join(env.XDG_CONFIG_HOME, 'uefn-mcp', 'hosted-mcp-oauth.json');
  }
  if (platform === 'win32') {
    return join(homedir(), 'AppData', 'Local', 'uefn-mcp', 'hosted-mcp-oauth.json');
  }
  if (platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'uefn-mcp', 'hosted-mcp-oauth.json');
  }
  return join(homedir(), '.config', 'uefn-mcp', 'hosted-mcp-oauth.json');
}

export function oauthUnavailableHint(status, body) {
  const detail = extractOauthError(body);
  return {
    ok: false,
    remote: true,
    configured: true,
    oauth: true,
    status: status || undefined,
    error: 'Hosted MCP OAuth is not live yet.',
    hint:
      'Discovery at https://uefnmcp.com/.well-known/oauth-authorization-server ' +
      `returned ${status || 'an error'}` +
      (detail ? ` (${detail}).` : '.') +
      ' OAUTH_KV is not bound on the hosted worker (or the issuer returned 503). ' +
      'Do not POST an empty Bearer key. When OAuth is live, the first hosted call ' +
      'opens the system browser for Discord/OpenAuth and the native client listens ' +
      'on http://127.0.0.1:<ephemeral-port>/callback. HOSTED_MCP_KEY remains a ' +
      'CI/override. One stdio server only — do not add a second mcpServers remote entry.',
    body,
  };
}

export function hostedMcpOauthHint() {
  return {
    ok: false,
    remote: true,
    configured: true,
    oauth: true,
    error: 'Hosted MCP sign-in required.',
    hint:
      'Sign in once: the first hosted call opens the system browser for Discord/OpenAuth. ' +
      'The native client uses a loopback redirect at http://127.0.0.1:<ephemeral-port>/callback ' +
      'and stores tokens under your user profile. HOSTED_MCP_KEY (uefn_sk_*) is a CI/override only. ' +
      'Do not add a second mcpServers remote entry.',
  };
}

export function isOauthUnavailable(status, body) {
  if (status === 503) return true;
  const blob = typeof body === 'string' ? body : JSON.stringify(body || {});
  if (/oauth_kv_missing|OAUTH_KV/i.test(blob)) return true;
  const code = body && (body.error?.code || body.code || body.error);
  return code === 'oauth_kv_missing';
}

function extractOauthError(body) {
  if (!body) return '';
  if (typeof body === 'string') return body.slice(0, 240);
  const err = body.error;
  if (!err) return body.message || '';
  if (typeof err === 'string') return err;
  return err.code ? `${err.code}: ${err.message || ''}`.trim() : (err.message || '');
}

async function readJsonResponse(res) {
  const text = await res.text();
  try { return { status: res.status, ok: res.ok, body: JSON.parse(text) }; } catch {
    return { status: res.status, ok: res.ok, body: { raw: String(text).slice(0, 2000) } };
  }
}

export function generatePkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge, method: 'S256' };
}

export function readTokenStore(storePath) {
  const path = storePath || defaultTokenStorePath();
  try {
    const raw = readFileSync(path, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeTokenStore(storePath, tokens) {
  const path = storePath || defaultTokenStorePath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(tokens, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  return path;
}

export function tokenNeedsRefresh(tokens, now = Date.now()) {
  if (!tokens || !tokens.access_token) return true;
  if (!tokens.expires_at) return false;
  return now >= (Number(tokens.expires_at) - REFRESH_SKEW_MS);
}

export function oauthTokenPresent(storePath) {
  const tokens = readTokenStore(storePath);
  return Boolean(tokens && (tokens.access_token || tokens.refresh_token));
}

export async function discoverAuthorizationServer(issuer, { fetchImpl = globalThis.fetch } = {}) {
  const base = String(issuer || DEFAULT_OAUTH_ISSUER).replace(/\/$/, '');
  const url = `${base}${OAUTH_DISCOVERY_PATH}`;
  if (typeof fetchImpl !== 'function') {
    return oauthUnavailableHint(undefined, { error: 'fetch is not available in this runtime' });
  }
  let res;
  try {
    res = await fetchImpl(url, { method: 'GET', headers: { Accept: 'application/json' } });
  } catch (err) {
    return {
      ...oauthUnavailableHint(undefined, { error: err.message || String(err) }),
      error: `OAuth discovery failed: ${err.message || String(err)}`,
    };
  }
  const { status, ok, body } = await readJsonResponse(res);
  if (!ok || isOauthUnavailable(status, body) || body?.error) {
    return oauthUnavailableHint(status, body);
  }
  if (!body?.authorization_endpoint || !body?.token_endpoint) {
    return {
      ok: false,
      remote: true,
      configured: true,
      oauth: true,
      status,
      error: 'OAuth discovery is missing authorization_endpoint or token_endpoint.',
      hint: hostedMcpOauthHint().hint,
      body,
    };
  }
  return { ok: true, issuer: base, metadata: body, url };
}

function formBody(fields) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  return params;
}

export async function registerOauthClient(metadata, { redirectUri, fetchImpl = globalThis.fetch, clientName = 'uefn-mcp' } = {}) {
  const endpoint = metadata?.registration_endpoint;
  if (!endpoint) return { ok: false, skipped: true, error: 'no registration_endpoint' };
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      application_type: 'native',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const { status, ok, body } = await readJsonResponse(res);
  if (isOauthUnavailable(status, body)) return oauthUnavailableHint(status, body);
  if (!ok || !body?.client_id) {
    return {
      ok: false,
      remote: true,
      oauth: true,
      status,
      error: `OAuth client registration failed (${status})`,
      body,
    };
  }
  return { ok: true, clientId: body.client_id, registration: body };
}

async function postToken(metadata, fields, fetchImpl) {
  const res = await fetchImpl(metadata.token_endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: formBody(fields),
  });
  const { status, ok, body } = await readJsonResponse(res);
  if (isOauthUnavailable(status, body)) return oauthUnavailableHint(status, body);
  if (!ok || !body?.access_token) {
    return {
      ok: false,
      remote: true,
      oauth: true,
      status,
      error: `OAuth token endpoint HTTP ${status}${extractOauthError(body) ? `: ${extractOauthError(body)}` : ''}`,
      body,
    };
  }
  const expiresIn = Number(body.expires_in) || 0;
  return {
    ok: true,
    tokens: {
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      token_type: body.token_type || 'Bearer',
      expires_in: expiresIn || undefined,
      expires_at: expiresIn ? Date.now() + expiresIn * 1000 : undefined,
      obtained_at: Date.now(),
    },
  };
}

export async function exchangeAuthorizationCode(metadata, {
  code,
  verifier,
  redirectUri,
  clientId,
  resource,
  fetchImpl = globalThis.fetch,
} = {}) {
  return postToken(metadata, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource,
  }, fetchImpl);
}

export async function refreshAccessToken(metadata, {
  refreshToken,
  clientId,
  resource,
  fetchImpl = globalThis.fetch,
} = {}) {
  return postToken(metadata, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
    resource,
  }, fetchImpl);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function openSystemBrowser(url) {
  const plat = process.platform;
  let child;
  if (plat === 'win32') {
    // The authorize URL has no spaces, so Node does not quote it, and cmd.exe
    // then splits it on '&' — the browser opened on a truncated URL missing
    // client_id/redirect_uri/code_challenge/state and sign-in always 400'd.
    // Quote it ourselves and pass the arg list through verbatim.
    child = spawn('cmd', ['/c', 'start', '""', `"${url}"`], {
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    });
  } else if (plat === 'darwin') {
    child = spawn('open', [url], { detached: true, stdio: 'ignore' });
  } else {
    child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
  }
  child.unref();
  return child;
}

/**
 * Bind 127.0.0.1 on an ephemeral port and wait for ?code=&state=.
 * RFC 8252 / OAuth 2.1 native-client loopback.
 */
export function startLoopbackRedirect({
  host = LOOPBACK_HOST,
  path = LOOPBACK_CALLBACK_PATH,
  timeoutMs = DEFAULT_OAUTH_TIMEOUT_MS,
} = {}) {
  let settled = false;
  let settle;
  const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });

  const finish = (err, value) => {
    if (settled) return;
    settled = true;
    if (err) settle.reject(err);
    else settle.resolve(value);
  };

  const server = createServer((req, res) => {
    let reqUrl;
    try {
      reqUrl = new URL(req.url, `http://${host}`);
    } catch {
      res.writeHead(400); res.end(); return;
    }
    if (reqUrl.pathname !== path) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const err = reqUrl.searchParams.get('error');
    const desc = reqUrl.searchParams.get('error_description') || '';
    const code = reqUrl.searchParams.get('code');
    const state = reqUrl.searchParams.get('state');
    if (err) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><title>uefn-mcp</title><p>Sign-in failed: ${escapeHtml(err)} ${escapeHtml(desc)}</p>`);
      finish(new Error(`OAuth authorize error: ${err}${desc ? ` (${desc})` : ''}`));
      return;
    }
    if (!code) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>uefn-mcp</title><p>Missing authorization code.</p>');
      finish(new Error('OAuth callback missing code'));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>uefn-mcp</title><p>Signed in. You can close this window and return to the editor.</p>');
    finish(null, { code, state });
  });

  const listening = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        redirectUri: `http://${host}:${addr.port}${path}`,
      });
    });
  });

  const timer = setTimeout(() => {
    finish(new Error(
      'OAuth sign-in timed out. Complete Discord/OpenAuth in the browser, ' +
      'or set HOSTED_MCP_KEY as a CI/override.',
    ));
    try { server.close(); } catch { /* ignore */ }
  }, timeoutMs);

  const close = () => {
    clearTimeout(timer);
    return new Promise((resolve) => {
      try { server.close(() => resolve()); } catch { resolve(); }
    });
  };

  return listening.then(({ port, redirectUri }) => ({
    port,
    redirectUri,
    waitForCode: () => done.finally(() => close()),
    close,
  }));
}

function buildAuthorizeUrl(metadata, {
  clientId,
  redirectUri,
  challenge,
  state,
  resource,
  scope,
}) {
  const auth = new URL(metadata.authorization_endpoint);
  auth.searchParams.set('response_type', 'code');
  auth.searchParams.set('client_id', clientId);
  auth.searchParams.set('redirect_uri', redirectUri);
  auth.searchParams.set('code_challenge', challenge);
  auth.searchParams.set('code_challenge_method', 'S256');
  auth.searchParams.set('state', state);
  if (resource) auth.searchParams.set('resource', resource);
  if (scope) auth.searchParams.set('scope', scope);
  return auth.toString();
}

export function isUsableOauthClientId(clientId) {
  const id = clientId == null ? '' : String(clientId).trim();
  return Boolean(id) && id !== PLACEHOLDER_OAUTH_CLIENT_ID;
}

/**
 * Registered DCR client_id from the token store or HOSTED_MCP_OAUTH_CLIENT_ID.
 * Never returns the placeholder `uefn-mcp` — that id is not registered.
 */
export function resolveClientId(store, env = process.env) {
  if (isUsableOauthClientId(store?.client_id)) return String(store.client_id).trim();
  const fromEnv = env?.HOSTED_MCP_OAUTH_CLIENT_ID;
  if (isUsableOauthClientId(fromEnv)) return String(fromEnv).trim();
  return undefined;
}

/** Exact loopback redirect match (scheme, host, port, path). Port changes require DCR. */
export function storedRedirectMatchesLoopback(storedRedirectUri, currentRedirectUri) {
  if (!storedRedirectUri || !currentRedirectUri) return false;
  try {
    return new URL(storedRedirectUri).href === new URL(currentRedirectUri).href;
  } catch {
    return storedRedirectUri === currentRedirectUri;
  }
}

export function needsDynamicClientRegistration(store, redirectUri, env = process.env) {
  if (!resolveClientId(store, env)) return true;
  return !storedRedirectMatchesLoopback(store?.redirect_uri, redirectUri);
}

export function oauthClientRegistrationRequiredHint(detail) {
  return {
    ok: false,
    remote: true,
    configured: true,
    oauth: true,
    error: detail || 'OAuth client registration is required before authorize.',
    hint:
      'The native client must dynamically register for the current loopback ' +
      'redirect (http://127.0.0.1:<port>/callback). The placeholder client_id ' +
      `"${PLACEHOLDER_OAUTH_CLIENT_ID}" is not a registered DCR client. ` +
      'Discovery must include registration_endpoint. HOSTED_MCP_KEY remains a CI/override.',
  };
}

/**
 * Cloudflare workers-oauth-provider DCR is RFC 7591 POST-only (no RFC 7592
 * client update). Re-register whenever the ephemeral loopback port/host/path
 * does not exactly match the redirect_uri persisted with client_id.
 */
export async function ensureRegisteredOauthClient({
  metadata,
  store,
  storePath,
  redirectUri,
  fetchImpl = globalThis.fetch,
  env = process.env,
} = {}) {
  let clientId = resolveClientId(store, env);
  if (!needsDynamicClientRegistration(store, redirectUri, env)) {
    return { ok: true, clientId, reused: true };
  }

  if (!metadata?.registration_endpoint) {
    return oauthClientRegistrationRequiredHint(
      'OAuth client must be registered for this loopback redirect, but discovery has no registration_endpoint.',
    );
  }

  const reg = await registerOauthClient(metadata, { redirectUri, fetchImpl });
  if (!reg.ok) {
    if (reg.skipped) {
      return oauthClientRegistrationRequiredHint(reg.error);
    }
    return reg;
  }

  clientId = reg.clientId;
  if (!isUsableOauthClientId(clientId)) {
    return oauthClientRegistrationRequiredHint(
      'OAuth client registration did not return a usable client_id.',
    );
  }

  const prev = store || {};
  const next = {
    ...prev,
    issuer: metadata.issuer || prev.issuer,
    client_id: clientId,
    redirect_uri: redirectUri,
  };
  if (storePath) writeTokenStore(storePath, next);
  return { ok: true, clientId, reused: false, store: next, registration: reg.registration };
}

export async function authorizeInteractive({
  metadata,
  storePath,
  store,
  fetchImpl = globalThis.fetch,
  openBrowser = openSystemBrowser,
  startLoopback = startLoopbackRedirect,
  resource,
  timeoutMs = DEFAULT_OAUTH_TIMEOUT_MS,
} = {}) {
  const loop = await startLoopback({ timeoutMs });
  const pkce = generatePkce();
  const state = randomBytes(16).toString('base64url');

  const registered = await ensureRegisteredOauthClient({
    metadata,
    store,
    storePath,
    redirectUri: loop.redirectUri,
    fetchImpl,
  });
  if (!registered.ok) {
    await loop.close();
    return registered;
  }
  const clientId = registered.clientId;
  if (!isUsableOauthClientId(clientId)) {
    await loop.close();
    return oauthClientRegistrationRequiredHint();
  }

  const authorizeUrl = buildAuthorizeUrl(metadata, {
    clientId,
    redirectUri: loop.redirectUri,
    challenge: pkce.challenge,
    state,
    resource,
    scope: Array.isArray(metadata.scopes_supported) ? metadata.scopes_supported.join(' ') : undefined,
  });

  try {
    console.error('[uefn-mcp] Sign in to hosted MCP — opening the system browser.');
    console.error(`[uefn-mcp] Loopback redirect: ${loop.redirectUri}`);
    await openBrowser(authorizeUrl);
  } catch (err) {
    await loop.close();
    return {
      ...hostedMcpOauthHint(),
      error: `Could not open the system browser: ${err.message || String(err)}`,
      authorizeUrl,
    };
  }

  let callback;
  try {
    callback = await loop.waitForCode();
  } catch (err) {
    return {
      ...hostedMcpOauthHint(),
      error: err.message || String(err),
      authorizeUrl,
    };
  }

  if (callback.state !== state) {
    return { ...hostedMcpOauthHint(), error: 'OAuth state mismatch — refusing the authorization code.' };
  }

  const exchanged = await exchangeAuthorizationCode(metadata, {
    code: callback.code,
    verifier: pkce.verifier,
    redirectUri: loop.redirectUri,
    clientId,
    resource,
    fetchImpl,
  });
  if (!exchanged.ok) return exchanged;

  const record = {
    issuer: metadata.issuer,
    client_id: clientId,
    redirect_uri: loop.redirectUri,
    ...exchanged.tokens,
  };
  writeTokenStore(storePath, record);
  return { ok: true, accessToken: record.access_token, source: 'authorize', tokens: record };
}

/**
 * Return a usable MCP access token: stored (if fresh), silently refreshed, or
 * an interactive browser login on first use.
 */
export async function resolveOauthAccessToken({
  issuer,
  hostedUrl,
  storePath,
  fetchImpl = globalThis.fetch,
  interactive = true,
  openBrowser,
  startLoopback,
  now = Date.now(),
  resource,
} = {}) {
  const path = storePath || defaultTokenStorePath();
  const resolvedIssuer = issuer || resolveOauthIssuer(hostedUrl);
  const resolvedResource = resource || hostedUrl;
  const store = readTokenStore(path);

  if (store?.access_token && !tokenNeedsRefresh(store, now)) {
    return { ok: true, accessToken: store.access_token, source: 'store' };
  }

  const discovery = await discoverAuthorizationServer(resolvedIssuer, { fetchImpl });
  if (!discovery.ok) return discovery;
  const metadata = discovery.metadata;

  const storedClientId = resolveClientId(store);
  if (store?.refresh_token && storedClientId) {
    const refreshed = await refreshAccessToken(metadata, {
      refreshToken: store.refresh_token,
      clientId: storedClientId,
      resource: resolvedResource,
      fetchImpl,
    });
    if (refreshed.ok) {
      const record = {
        ...store,
        issuer: metadata.issuer || store.issuer,
        ...refreshed.tokens,
        refresh_token: refreshed.tokens.refresh_token || store.refresh_token,
      };
      writeTokenStore(path, record);
      return { ok: true, accessToken: record.access_token, source: 'refresh' };
    }
    if (isOauthUnavailable(refreshed.status, refreshed.body) || refreshed.error === 'Hosted MCP OAuth is not live yet.') {
      return refreshed;
    }
    // Another process for this user (an agent app's client and the background presence
    // share this store) may have rotated the refresh token first. Use what it wrote.
    const latest = readTokenStore(path);
    if (latest?.refresh_token && latest.refresh_token !== store.refresh_token) {
      if (latest.access_token && !tokenNeedsRefresh(latest, now)) {
        return { ok: true, accessToken: latest.access_token, source: 'store' };
      }
      const retried = await refreshAccessToken(metadata, {
        refreshToken: latest.refresh_token, clientId: resolveClientId(latest) || storedClientId, resource: resolvedResource, fetchImpl,
      });
      if (retried.ok) {
        const record = { ...latest, issuer: metadata.issuer || latest.issuer, ...retried.tokens, refresh_token: retried.tokens.refresh_token || latest.refresh_token };
        writeTokenStore(path, record);
        return { ok: true, accessToken: record.access_token, source: 'refresh' };
      }
    }
    // Refresh failed for a session reason — fall through to interactive re-auth.
  }

  if (!interactive) {
    return {
      ...hostedMcpOauthHint(),
      error: 'No hosted MCP OAuth session. Sign in once on the next interactive hosted call.',
    };
  }

  return authorizeInteractive({
    metadata,
    storePath: path,
    store,
    fetchImpl,
    openBrowser,
    startLoopback,
    resource: resolvedResource,
  });
}
