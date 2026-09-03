import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  callHostedMcp,
  searchHostedKb,
  hostedMcpHint,
  hostedMcpConfigured,
  hostedMcpKeyPresent,
  resolveHostedMcpUrl,
  DEFAULT_HOSTED_MCP_URL,
} from '../src/hosted-mcp-client.js';

describe('hosted MCP remote client (VISL-128)', () => {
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

  it('asks for HOSTED_MCP_KEY (uefn_sk_*) instead of POSTing when the key is missing', async () => {
    let called = 0;
    const r = await callHostedMcp('search', { query: 'button' }, {
      url: DEFAULT_HOSTED_MCP_URL,
      key: '',
      fetchImpl: async () => { called += 1; throw new Error('should not fetch'); },
    });
    assert.equal(r.ok, false);
    assert.equal(r.configured, true);
    assert.match(r.error, /HOSTED_MCP_KEY/);
    assert.match(r.hint, /uefn_sk_/);
    assert.match(r.hint, /same MCP server env/);
    assert.equal(called, 0);
    assert.equal(hostedMcpKeyPresent(''), false);
    assert.equal(hostedMcpKeyPresent('uefn_sk_test'), true);
  });

  it('POSTs {tool, arguments} to the hosted URL when configured with a key', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ hits: [{ id: 'guide-1' }] }),
      };
    };
    const r = await searchHostedKb('how do I wire a button', {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_secret',
      fetchImpl,
    });
    assert.equal(r.ok, true);
    assert.equal(r.remote, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://verseisland.example/mcp');
    assert.equal(calls[0].init.method, 'POST');
    assert.match(calls[0].init.headers.Authorization, /Bearer uefn_sk_secret/);
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.tool, 'search');
    assert.equal(body.arguments.query, 'how do I wire a button');
    assert.deepEqual(r.result, { hits: [{ id: 'guide-1' }] });
  });

  it('surfaces HTTP errors from the hosted /mcp without throwing', async () => {
    const r = await callHostedMcp('search', {}, {
      url: 'https://verseisland.example/mcp',
      key: 'uefn_sk_test',
      fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'nope' }),
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 503);
  });
});
