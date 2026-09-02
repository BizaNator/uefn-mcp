// Copyright BrainDead Guild.
//
// Thin HTTP client for the HOSTED Verse Island MCP / knowledge API (VISL-128).
//
// This package is the on-machine build/compile tool. Semantic KB, Vectorize,
// metering, and corpus search live in BiloxiStudios/VerseIsland (mcp-server,
// uefnmcp-connector, vi-site-worker). We do NOT import Vectorize, do NOT run
// a Worker, and do NOT proxy verseisland.com/mcp-api as a server.
//
// When HOSTED_MCP_URL is set, these helpers POST a JSON tool-call to that URL
// (the future hosted /mcp). When it is unset, callers get a clear remote-only
// stub so an agent uses local digest tools instead of a silent empty KB.

const DEFAULT_URL = process.env.HOSTED_MCP_URL || '';
const DEFAULT_KEY = process.env.HOSTED_MCP_KEY || process.env.VERSE_CORTEX_KEY || '';

export function hostedMcpConfigured(url = DEFAULT_URL) {
  return Boolean(url && url.trim());
}

export function hostedMcpHint() {
  return {
    ok: false,
    remote: true,
    configured: false,
    error: 'Hosted knowledge MCP is not configured in this client package.',
    hint:
      'Verse Island (BiloxiStudios/VerseIsland) hosts the corpus/KB. ' +
      'Set HOSTED_MCP_URL to that deployment\'s /mcp (or /mcp-api) endpoint, ' +
      'optionally HOSTED_MCP_KEY. Local exact lookup is search_digest / get_symbol ' +
      'against the UEFN install — that path does not need the hosted MCP.',
  };
}

/**
 * POST { tool, arguments } to the hosted MCP HTTP surface.
 * `fetchImpl` is injectable for tests.
 */
export async function callHostedMcp(tool, args = {}, {
  url = DEFAULT_URL,
  key = DEFAULT_KEY,
  timeoutMs = 20_000,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!hostedMcpConfigured(url)) {
    return hostedMcpHint();
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, remote: true, error: 'fetch is not available in this runtime' };
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url.replace(/\/$/, ''), {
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
        url,
      };
    }
    return { ok: true, remote: true, url, tool, result: body };
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || /abort/i.test(err.message || ''));
    return {
      ok: false,
      remote: true,
      error: aborted ? `hosted MCP timed out after ${timeoutMs}ms` : (err.message || String(err)),
      url,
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
 * Optional compile-fix hint: if the hosted MCP is configured, ask it about
 * unknown identifiers. Never blocks the local compile path on failure.
 */
export async function hostedHintsForCompileErrors(errors = [], opts = {}) {
  if (!hostedMcpConfigured(opts.url)) return null;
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
