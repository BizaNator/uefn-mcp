// LAN mode auth for the uefn-mcp HTTP endpoint.
//
// A LAN caller sends its own uefnmcp credential (uefn_sk_* API key or the
// OAuth access token it already uses for https://uefnmcp.com/mcp) as
// `Authorization: Bearer <token>`. We resolve it with GET <hosted>/mcp/whoami
// and allow the call when the caller is the account that runs this client
// (the "owner": HOSTED_MCP_KEY or the stored OAuth sign-in), or a member of
// any studio org the owner belongs to (any role, viewers included).
// Positive results are cached so the endpoint keeps working briefly offline.
// Tokens are only ever kept as SHA-256 hashes and are never logged.
import { createHash } from 'node:crypto';
import { DEFAULT_HOSTED_MCP_URL, resolveHostedAccessToken } from './hosted-mcp-client.js';

export const DEFAULT_LAN_PORT = 8767;
export const DEFAULT_ALLOW_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_OFFLINE_GRACE_MS = 60 * 60 * 1000;

export function lanConfig(env = process.env) {
  const flag = String(env.UEFN_LAN ?? '1').trim().toLowerCase();
  const lan = !['0', 'false', 'off', 'no'].includes(flag);
  const port = Number.parseInt(env.UEFN_LAN_PORT || '', 10);
  const httpFlag = String(env.UEFN_MCP_HTTP ?? '1').trim().toLowerCase();
  return {
    enabled: !['0', 'false', 'off', 'no'].includes(httpFlag),
    lan,
    host: lan ? (env.UEFN_LAN_HOST || '0.0.0.0') : '127.0.0.1',
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_LAN_PORT,
  };
}

export function whoamiUrlFor(hostedUrl = process.env.HOSTED_MCP_URL ?? DEFAULT_HOSTED_MCP_URL) {
  const base = String(hostedUrl || DEFAULT_HOSTED_MCP_URL).replace(/\/+$/, '');
  return `${base}/whoami`;
}

export function bearerFrom(header) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(header || ''));
  return m ? m[1] : '';
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

class WhoamiError extends Error {
  constructor(message, { status = 0, network = false } = {}) {
    super(message);
    this.status = status;
    this.network = network;
  }
}

async function fetchWhoami(url, token, fetchImpl, timeoutMs) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new WhoamiError(`whoami unreachable: ${err?.message || err}`, { network: true });
  }
  if (res.status === 401 || res.status === 403) {
    throw new WhoamiError('credential rejected by uefnmcp', { status: res.status });
  }
  if (!res.ok) {
    throw new WhoamiError(`whoami HTTP ${res.status}`, { status: res.status, network: res.status >= 500 });
  }
  const body = await res.json().catch(() => null);
  if (!body || typeof body.uid !== 'string' || !body.uid) {
    throw new WhoamiError('whoami returned no uid', { status: res.status });
  }
  return {
    uid: body.uid,
    username: body.username || null,
    orgs: Array.isArray(body.orgs) ? body.orgs.filter((o) => o && o.org_id) : [],
  };
}

async function defaultOwnerToken() {
  const auth = await resolveHostedAccessToken({ oauth: { interactive: false } });
  return auth?.ok && auth.token ? auth.token : '';
}

/**
 * Decide whether an identity may drive this editor.
 * @returns {{ allowed: boolean, reason: string, org_id?: string }}
 */
export function decide(owner, caller) {
  if (!owner?.uid || !caller?.uid) return { allowed: false, reason: 'unknown identity' };
  if (caller.uid === owner.uid) return { allowed: true, reason: 'owner' };
  const ownerOrgs = new Set((owner.orgs || []).map((o) => o.org_id));
  const shared = (caller.orgs || []).find((o) => ownerOrgs.has(o.org_id));
  if (shared) return { allowed: true, reason: `studio member (${shared.role || 'member'})`, org_id: shared.org_id };
  return { allowed: false, reason: 'not the owner or a member of the owner\'s studio' };
}

export function createLanAuthorizer({
  whoamiUrl = whoamiUrlFor(),
  ownerToken = defaultOwnerToken,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  allowTtlMs = DEFAULT_ALLOW_TTL_MS,
  offlineGraceMs = DEFAULT_OFFLINE_GRACE_MS,
  timeoutMs = 8000,
} = {}) {
  const allowCache = new Map(); // sha256(token) -> { identity, decision, at }
  let ownerCache = null; // { identity, at }

  async function owner() {
    const t = now();
    if (ownerCache && t - ownerCache.at < allowTtlMs) return ownerCache.identity;
    const token = await ownerToken();
    if (!token) {
      if (ownerCache && t - ownerCache.at < allowTtlMs + offlineGraceMs) return ownerCache.identity;
      throw new WhoamiError('this client is not signed in to uefnmcp (run any hosted tool once, or set HOSTED_MCP_KEY)');
    }
    try {
      const identity = await fetchWhoami(whoamiUrl, token, fetchImpl, timeoutMs);
      ownerCache = { identity, at: t };
      return identity;
    } catch (err) {
      if (err.network && ownerCache && t - ownerCache.at < allowTtlMs + offlineGraceMs) return ownerCache.identity;
      throw err;
    }
  }

  async function authorize(token) {
    if (!token) return { allowed: false, status: 401, reason: 'missing bearer token' };
    const key = hashToken(token);
    const t = now();
    const cached = allowCache.get(key);
    if (cached && t - cached.at < allowTtlMs) {
      return { allowed: true, status: 200, uid: cached.identity.uid, reason: cached.reason, cached: true };
    }
    try {
      const [caller, own] = await Promise.all([fetchWhoami(whoamiUrl, token, fetchImpl, timeoutMs), owner()]);
      const d = decide(own, caller);
      if (!d.allowed) {
        allowCache.delete(key);
        return { allowed: false, status: 401, uid: caller.uid, reason: d.reason };
      }
      allowCache.set(key, { identity: caller, reason: d.reason, at: t });
      return { allowed: true, status: 200, uid: caller.uid, reason: d.reason };
    } catch (err) {
      if (err.network && cached && t - cached.at < allowTtlMs + offlineGraceMs) {
        return { allowed: true, status: 200, uid: cached.identity.uid, reason: `${cached.reason}, offline grace`, cached: true };
      }
      if (!err.network) allowCache.delete(key);
      return { allowed: false, status: 401, reason: err.message };
    }
  }

  return { authorize, clear: () => { allowCache.clear(); ownerCache = null; } };
}
