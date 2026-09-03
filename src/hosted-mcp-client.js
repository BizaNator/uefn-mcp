// Copyright BrainDead Guild.
//
// Thin HTTP client for the hosted knowledge MCP (VISL-128).
//
// This package is the on-machine build/compile tool. Semantic KB, corpus
// search, and metering live on the hosted /mcp — we do NOT import Vectorize
// or run a Worker here.
//
// One stdio install: HOSTED_MCP_URL defaults to https://uefnmcp.com/mcp so
// search_hosted_kb / call_hosted_mcp ride along with `node index.js`. Paste
// HOSTED_MCP_KEY (uefn_sk_*) into that same MCP env. Do not add a second
// mcpServers remote entry. Set HOSTED_MCP_URL to empty to disable.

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
      'and HOSTED_MCP_KEY (uefn_sk_*) in the same stdio MCP env as node index.js. ' +
      'Do not add a second mcpServers remote entry. Local exact lookup is ' +
      'search_digest / get_symbol against the UEFN install.',
  };
}

export function hostedMcpKeyHint() {
  return {
    ok: false,
    remote: true,
    configured: true,
    error: 'HOSTED_MCP_KEY is not set.',
    hint:
      'Paste your uefn_sk_* key into the same MCP server env as HOSTED_MCP_KEY. ' +
      'One stdio server (node index.js) includes cloud grounding — do not add a ' +
      'second mcpServers entry. Get a key from https://uefnmcp.com.',
  };
}

/**
 * POST { tool, arguments } to the hosted MCP HTTP surface.
 * `fetchImpl` is injectable for tests.
 */
export async function callHostedMcp(tool, args = {}, {
  url,
  key,
  timeoutMs = 20_000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const resolvedUrl = resolveHostedMcpUrl(url);
  const resolvedKey = resolveHostedMcpKey(key);
  if (!hostedMcpConfigured(resolvedUrl)) {
    return hostedMcpHint();
  }
  if (!hostedMcpKeyPresent(resolvedKey)) {
    return hostedMcpKeyHint();
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, remote: true, error: 'fetch is not available in this runtime' };
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  headers.Authorization = `Bearer ${resolvedKey}`;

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
    return { ok: true, remote: true, url: resolvedUrl, tool, result: body };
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
 * Optional compile-fix hint: if the hosted MCP is configured with a key, ask
 * it about unknown identifiers. Never blocks the local compile path on failure.
 */
export async function hostedHintsForCompileErrors(errors = [], opts = {}) {
  const url = resolveHostedMcpUrl(opts.url);
  const key = resolveHostedMcpKey(opts.key);
  if (!hostedMcpConfigured(url) || !hostedMcpKeyPresent(key)) return null;
  const names = [];
  for (const e of errors) {
    const msg = (e && (e.message || e.text || e)) || '';
    const m = String(msg).match(/Unknown identifier [`']?([A-Za-z_][A-Za-z0-9_]*)/i)
      || String(msg).match(/Could not find.*?[`']([A-Za-z_][A-Za-z0-9_]*)/i);
    if (m) names.push(m[1]);
  }
  if (!names.length) return null;
  try {
    return await searchHostedKb(names.slice(0, 5).join(' '), opts);
  } catch {
    return null;
  }
}
