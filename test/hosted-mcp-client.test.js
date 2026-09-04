import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  callHostedMcp,
  searchHostedKb,
  hostedMcpHint,
  hostedMcpConfigured,
  hostedMcpKeyPresent,
  resolveHostedMcpUrl,
  DEFAULT_HOSTED_MCP_URL,
} from '../src/hosted-mcp-client.js';
import {
  DEFAULT_OAUTH_ISSUER,
  defaultTokenStorePath,
  discoverAuthorizationServer,
  generatePkce,
  isOauthUnavailable,
  oauthUnavailableHint,
  refreshAccessToken,
  resolveOauthAccessToken,
  resolveOauthIssuer,
  startLoopbackRedirect,
  tokenNeedsRefresh,
  writeTokenStore,
} from '../src/hosted-mcp-oauth.js';

function tmpStore() {
  const dir = mkdtempSync(join(tmpdir(), 'uefn-oauth-'));
  return join(dir, 'hosted-mcp-oauth.json');
}

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

const LIVE_META = {
  issuer: DEFAULT_OAUTH_ISSUER,
  authorization_endpoint: 'https://uefnmcp.com/authorize',
  token_endpoint: 'https://uefnmcp.com/token',
  registration_endpoint: 'https://uefnmcp.com/register',
  code_challenge_methods_supported: ['S256'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
};

describe('hosted MCP remote client (VISL-128 / VISL-432)', () => {
  it('defaults HOSTED_MCP_URL to https://uefnmcp.com/mcp when unset', () => {
    assert.equal(DEFAULT_HOSTED_MCP_URL, 'https://uefnmcp.com/mcp');
    assert.equal(resolveHostedMcpUrl(undefined), process.env.HOSTED_MCP_URL ?? DEFAULT_HOSTED_MCP_URL);
    assert.equal(hostedMcpConfigured(DEFAULT_HOSTED_MCP_URL), true);
    assert.equal(resolveHostedMcpUrl(''), '');
  });

  it('is a stub when HOSTED_MCP_URL is explicitly empty — no Vectorize, no local KB', async () => {
    const r = await callHostedMcp('search', { query: 'button' }, { url: '' });
    assert.equal(r.ok, false);
    assert.equal(r.remote, true);
    assert.equal(r.configured, false);
    assert.match(r.hint, /HOSTED_MCP/);
    assert.equal(hostedMcpConfigured(''), false);
    assert.equal(hostedMcpHint().ok, false);
  });

  it('HOSTED_MCP_KEY override still POSTs Bearer uefn_sk and skips OAuth', async () => {
    const calls = [];
    let oauthCalls = 0;
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return jsonRes(200, { hits: [{ id: 'guide-1' }] });
    };
    const r = await searchHostedKb('how do I wire a button', {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_secret',
      fetchImpl,
      oauth: {
        resolveAccessToken: async () => {
          oauthCalls += 1;
          throw new Error('OAuth must not run when HOSTED_MCP_KEY is set');
        },
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.remote, true);
    assert.equal(r.authSource, 'key');
    assert.equal(oauthCalls, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://verseisland.example/mcp');
    assert.equal(calls[0].init.method, 'POST');
    assert.match(calls[0].init.headers.Authorization, /Bearer uefn_sk_secret/);
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.tool, 'search');
    assert.equal(body.arguments.query, 'how do I wire a button');
    assert.deepEqual(r.result, { hits: [{ id: 'guide-1' }] });
    assert.equal(hostedMcpKeyPresent(''), false);
    assert.equal(hostedMcpKeyPresent('uefn_sk_test'), true);
  });

  it('missing key triggers the OAuth path (mock) and POSTs the MCP access token', async () => {
    const calls = [];
    let oauthOpts = null;
    const r = await callHostedMcp('search', { query: 'button' }, {
      url: DEFAULT_HOSTED_MCP_URL,
      key: '',
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return jsonRes(200, { hits: [] });
      },
      oauth: {
        resolveAccessToken: async (opts) => {
          oauthOpts = opts;
          return { ok: true, accessToken: 'mcp_at_from_oauth', source: 'authorize' };
        },
      },
    });
    assert.equal(r.ok, true);
    assert.ok(oauthOpts, 'OAuth resolveAccessToken must run when the key is missing');
    assert.equal(oauthOpts.issuer, DEFAULT_OAUTH_ISSUER);
    assert.equal(calls.length, 1);
    assert.match(calls[0].init.headers.Authorization, /Bearer mcp_at_from_oauth/);
    assert.equal(r.authSource, 'authorize');
  });

  it('does not POST an empty key when OAuth is not live (503 / KV)', async () => {
    const posts = [];
    const kvBody = {
      error: {
        code: 'oauth_kv_missing',
        message: 'OAUTH_KV is not bound. Create it with: npx wrangler kv namespace create OAUTH_KV',
      },
    };
    const r = await callHostedMcp('search', { query: 'button' }, {
      url: DEFAULT_HOSTED_MCP_URL,
      key: '',
      fetchImpl: async (url, init) => {
        if (String(url).includes('/mcp') && init?.method === 'POST') {
          posts.push(url);
          throw new Error('must not POST to /mcp without a token');
        }
        return jsonRes(503, kvBody);
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.oauth, true);
    assert.equal(r.status, 503);
    assert.match(r.error, /not live/i);
    assert.match(r.hint, /OAUTH_KV/);
    assert.match(r.hint, /127\.0\.0\.1/);
    assert.match(r.hint, /HOSTED_MCP_KEY/);
    assert.doesNotMatch(r.hint || '', /paste your uefn_sk/i);
    assert.equal(posts.length, 0);
    assert.equal(isOauthUnavailable(503, kvBody), true);
    assert.match(oauthUnavailableHint(503, kvBody).hint, /Do not POST an empty Bearer key/);
  });

  it('surfaces HTTP errors from the hosted /mcp without throwing', async () => {
    const r = await callHostedMcp('search', {}, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl: async () => jsonRes(503, 'nope'),
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 503);
  });
});

describe('hosted MCP OAuth (VISL-432)', () => {
  it('resolves the issuer to https://uefnmcp.com and stores tokens under the user profile', () => {
    assert.equal(resolveOauthIssuer(DEFAULT_HOSTED_MCP_URL), DEFAULT_OAUTH_ISSUER);
    const store = defaultTokenStorePath({ LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' }, 'win32');
    assert.equal(store, join('C:\\Users\\dev\\AppData\\Local', 'uefn-mcp', 'hosted-mcp-oauth.json'));
    const posix = defaultTokenStorePath({ XDG_CONFIG_HOME: '/home/dev/.config' }, 'linux');
    assert.equal(posix, '/home/dev/.config/uefn-mcp/hosted-mcp-oauth.json');
    assert.doesNotMatch(posix, /\/workspace\//);
  });

  it('generates S256 PKCE verifier/challenge', () => {
    const pkce = generatePkce();
    assert.equal(pkce.method, 'S256');
    assert.match(pkce.verifier, /^[A-Za-z0-9_-]+$/);
    assert.ok(pkce.verifier.length >= 32);
    assert.equal(pkce.challenge.length, 43);
    assert.notEqual(pkce.verifier, pkce.challenge);
  });

  it('discovers /.well-known/oauth-authorization-server', async () => {
    const urls = [];
    const r = await discoverAuthorizationServer(DEFAULT_OAUTH_ISSUER, {
      fetchImpl: async (url) => {
        urls.push(url);
        return jsonRes(200, LIVE_META);
      },
    });
    assert.equal(r.ok, true);
    assert.equal(urls[0], 'https://uefnmcp.com/.well-known/oauth-authorization-server');
    assert.equal(r.metadata.token_endpoint, LIVE_META.token_endpoint);
  });

  it('refreshes an expired access token silently and persists the rotation', async () => {
    const storePath = tmpStore();
    writeTokenStore(storePath, {
      issuer: DEFAULT_OAUTH_ISSUER,
      client_id: 'uefn-mcp',
      access_token: 'old_at',
      refresh_token: 'old_rt',
      expires_at: Date.now() - 5_000,
    });
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      if (String(url).includes('.well-known')) return jsonRes(200, LIVE_META);
      if (String(url).includes('/token')) {
        const body = String(init.body);
        assert.match(body, /grant_type=refresh_token/);
        assert.match(body, /refresh_token=old_rt/);
        assert.match(body, /client_id=uefn-mcp/);
        return jsonRes(200, {
          access_token: 'new_at',
          refresh_token: 'new_rt',
          expires_in: 3600,
          token_type: 'Bearer',
        });
      }
      throw new Error(`unexpected ${url}`);
    };
    const r = await resolveOauthAccessToken({
      issuer: DEFAULT_OAUTH_ISSUER,
      storePath,
      fetchImpl,
      interactive: false,
      hostedUrl: DEFAULT_HOSTED_MCP_URL,
    });
    assert.equal(r.ok, true);
    assert.equal(r.accessToken, 'new_at');
    assert.equal(r.source, 'refresh');
    const stored = JSON.parse(readFileSync(storePath, 'utf8'));
    assert.equal(stored.access_token, 'new_at');
    assert.equal(stored.refresh_token, 'new_rt');
    assert.ok(stored.expires_at > Date.now());
    assert.equal(calls.some((c) => String(c.url).includes('/authorize')), false);
  });

  it('uses a still-valid stored access token without hitting the token endpoint', async () => {
    const storePath = tmpStore();
    writeTokenStore(storePath, {
      access_token: 'fresh_at',
      refresh_token: 'rt',
      expires_at: Date.now() + 3_600_000,
    });
    let fetches = 0;
    const r = await resolveOauthAccessToken({
      issuer: DEFAULT_OAUTH_ISSUER,
      storePath,
      fetchImpl: async () => { fetches += 1; throw new Error('no network'); },
      interactive: false,
    });
    assert.equal(r.ok, true);
    assert.equal(r.accessToken, 'fresh_at');
    assert.equal(r.source, 'store');
    assert.equal(fetches, 0);
    assert.equal(tokenNeedsRefresh({ access_token: 'x', expires_at: Date.now() + 120_000 }), false);
    assert.equal(tokenNeedsRefresh({ access_token: 'x', expires_at: Date.now() - 1 }), true);
  });

  it('runs PKCE authorize + token exchange on first login (mocked browser + loopback)', async () => {
    const storePath = tmpStore();
    let authorizeUrl;
    const fetchImpl = async (url, init) => {
      if (String(url).includes('.well-known')) return jsonRes(200, LIVE_META);
      if (String(url).includes('/register')) {
        return jsonRes(201, { client_id: 'dyn-client-1' });
      }
      if (String(url).includes('/token')) {
        const body = String(init.body);
        assert.match(body, /grant_type=authorization_code/);
        assert.match(body, /code=authcode/);
        assert.match(body, /code_verifier=/);
        assert.match(body, /client_id=dyn-client-1/);
        assert.match(body, /redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A54321%2Fcallback/);
        return jsonRes(200, {
          access_token: 'first_at',
          refresh_token: 'first_rt',
          expires_in: 3600,
          token_type: 'Bearer',
        });
      }
      throw new Error(`unexpected ${url}`);
    };
    const r = await resolveOauthAccessToken({
      issuer: DEFAULT_OAUTH_ISSUER,
      storePath,
      fetchImpl,
      hostedUrl: DEFAULT_HOSTED_MCP_URL,
      openBrowser: async (url) => { authorizeUrl = url; },
      startLoopback: async () => ({
        port: 54321,
        redirectUri: 'http://127.0.0.1:54321/callback',
        waitForCode: async () => {
          const u = new URL(authorizeUrl);
          assert.equal(u.searchParams.get('response_type'), 'code');
          assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
          assert.ok(u.searchParams.get('code_challenge'));
          assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:54321/callback');
          return { code: 'authcode', state: u.searchParams.get('state') };
        },
        close: async () => {},
      }),
    });
    assert.equal(r.ok, true);
    assert.equal(r.accessToken, 'first_at');
    assert.equal(r.source, 'authorize');
    const stored = JSON.parse(readFileSync(storePath, 'utf8'));
    assert.equal(stored.refresh_token, 'first_rt');
    assert.equal(stored.client_id, 'dyn-client-1');
  });

  it('loopback redirect accepts the authorization code on 127.0.0.1 ephemeral port', async () => {
    const loop = await startLoopbackRedirect({ timeoutMs: 5_000 });
    assert.match(loop.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const wait = loop.waitForCode();
    const res = await fetch(`${loop.redirectUri}?code=loopcode&state=s1`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Signed in/);
    const got = await wait;
    assert.equal(got.code, 'loopcode');
    assert.equal(got.state, 's1');
  });

  it('refreshAccessToken posts grant_type=refresh_token', async () => {
    const r = await refreshAccessToken(LIVE_META, {
      refreshToken: 'rt',
      clientId: 'uefn-mcp',
      fetchImpl: async (url, init) => {
        assert.equal(url, LIVE_META.token_endpoint);
        assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
        assert.match(String(init.body), /grant_type=refresh_token/);
        return jsonRes(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 60 });
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.tokens.access_token, 'at2');
  });
});
