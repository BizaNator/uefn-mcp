// Copyright BrainDead Guild.
//
// Thin HTTP client for the hosted knowledge MCP (VISL-128 / VISL-432).
//
// This package is the on-machine build/compile tool. Semantic KB, corpus
// search, and metering live on the hosted /mcp — we do NOT import Vectorize
// or run a Worker here.
//
// One stdio install: HOSTED_MCP_URL defaults to https://uefnmcp.com/mcp so
// search_hosted_kb / call_hosted_mcp ride along with `node index.js`. First
// hosted call signs in via MCP OAuth 2.1 (system browser). HOSTED_MCP_KEY
// (uefn_sk_*) is a CI/override. Do not add a second mcpServers remote entry.
// Set HOSTED_MCP_URL to empty to disable.

import {
  hostedMcpOauthHint,
  oauthTokenPresent,
  resolveOauthAccessToken,
  resolveOauthIssuer,
  defaultTokenStorePath,
} from './hosted-mcp-oauth.js';

export const DEFAULT_HOSTED_MCP_URL = 'https://uefnmcp.com/mcp';

function envOrDefault(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null) return fallback;
  return raw;
}

const DEFAULT_URL = envOrDefault('HOSTED_MCP_URL', DEFAULT_HOSTED_MCP_URL);
const DEFAULT_KEY = process.env.HOSTED_MCP_KEY || process.env.VERSE_CORTEX_KEY || '';

export function resolveHostedMcpUrl(url) {
  if (url !== undefined) return url;
  return DEFAULT_URL;
}

export function resolveHostedMcpKey(key) {
  if (key !== undefined) return key;
  return DEFAULT_KEY;
}

export function hostedMcpConfigured(url = DEFAULT_URL) {
  return Boolean(url && String(url).trim());
}

export function hostedMcpKeyPresent(key = DEFAULT_KEY) {
  return Boolean(key && String(key).trim());
}

export function hostedMcpHint() {
  return {
    ok: false,
    remote: true,
    configured: false,
    error: 'Hosted knowledge MCP is disabled in this client.',
    hint:
      'Set HOSTED_MCP_URL to a /mcp endpoint (default https://uefnmcp.com/mcp) ' +
      'in the same stdio MCP env as node index.js. First hosted call signs in ' +
      'via the system browser (Discord/OpenAuth). HOSTED_MCP_KEY is a CI/override. ' +
      'Do not add a second mcpServers remote entry. Local exact lookup is ' +
      'search_digest / get_symbol against the UEFN install.',
  };
}

/** @deprecated VISL-432 — default is sign-in, not paste-a-key. Kept as alias. */
export function hostedMcpKeyHint() {
  return hostedMcpOauthHint();
}

async function obtainBearer(key, {
  url,
  fetchImpl,
  oauth = {},
} = {}) {
  const resolvedKey = resolveHostedMcpKey(key);
  if (hostedMcpKeyPresent(resolvedKey)) {
    return { ok: true, token: resolvedKey, source: 'key' };
  }
  const resolve = oauth.resolveAccessToken || resolveOauthAccessToken;
  const result = await resolve({
    issuer: oauth.issuer || resolveOauthIssuer(url),
    hostedUrl: url,
    storePath: oauth.storePath,
    fetchImpl,
    interactive: oauth.interactive !== false,
    openBrowser: oauth.openBrowser,
    startLoopback: oauth.startLoopback,
    now: oauth.now,
    resource: oauth.resource || url,
  });
  if (!result?.ok) return result || hostedMcpOauthHint();
  const token = result.accessToken || result.token;
  if (!token || !String(token).trim()) return hostedMcpOauthHint();
  return { ok: true, token, source: result.source || 'oauth' };
}

/**
 * POST { tool, arguments } to the hosted MCP HTTP surface.
 * `fetchImpl` is injectable for tests. `oauth` injects the VISL-432 login path.
 */
export async function callHostedMcp(tool, args = {}, {
  url,
  key,
  timeoutMs = 20_000,
  fetchImpl = globalThis.fetch,
  oauth = {},
} = {}) {
  const resolvedUrl = resolveHostedMcpUrl(url);
  if (!hostedMcpConfigured(resolvedUrl)) {
    return hostedMcpHint();
  }
  const auth = await obtainBearer(key, { url: resolvedUrl, fetchImpl, oauth });
  if (!auth.ok) return auth;
  if (!auth.token || !String(auth.token).trim()) {
    return hostedMcpOauthHint();
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, remote: true, error: 'fetch is not available in this runtime' };
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  headers.Authorization = `Bearer ${auth.token}`;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(resolvedUrl.replace(/\/$/, ''), {
      method: 'POST',
      headers,
      body: JSON.stringify({ tool, arguments: args }),
      signal: ac.signal,
    });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 2000) }; }
    if (!res.ok) {
      return {
        ok: false,
        remote: true,
        status: res.status,
        error: `hosted MCP HTTP ${res.status}`,
        body,
        url: resolvedUrl,
      };
    }
    return { ok: true, remote: true, url: resolvedUrl, tool, result: body, authSource: auth.source };
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || /abort/i.test(err.message || ''));
    return {
      ok: false,
      remote: true,
      error: aborted ? `hosted MCP timed out after ${timeoutMs}ms` : (err.message || String(err)),
      url: resolvedUrl,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Semantic / "how do I" search — always remote. Never hits local Vectorize. */
export function searchHostedKb(query, opts = {}) {
  return callHostedMcp('search', { query, ...(opts.args || {}) }, opts);
}

/**
 * Optional compile-fix hint: if a key or a stored OAuth session exists, ask
 * the hosted MCP about unknown identifiers. Never opens a browser (compile
 * must stay non-interactive). Never blocks the local compile path on failure.
 */
export async function hostedHintsForCompileErrors(errors = [], opts = {}) {
  const url = resolveHostedMcpUrl(opts.url);
  const key = resolveHostedMcpKey(opts.key);
  if (!hostedMcpConfigured(url)) return null;
  if (!hostedMcpKeyPresent(key)) {
    const storePath = opts.oauth?.storePath || defaultTokenStorePath();
    if (!oauthTokenPresent(storePath)) return null;
  }
  const names = [];
  for (const e of errors) {
    const msg = (e && (e.message || e.text || e)) || '';
    const m = String(msg).match(/Unknown identifier [`']?([A-Za-z_][A-Za-z0-9_]*)/i)
      || String(msg).match(/Could not find.*?[`']([A-Za-z_][A-Za-z0-9_]*)/i);
    if (m) names.push(m[1]);
  }
  if (!names.length) return null;
  try {
    const oauth = { ...(opts.oauth || {}), interactive: false };
    return await searchHostedKb(names.slice(0, 5).join(' '), { ...opts, oauth });
  } catch {
    return null;
  }
}
