import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { callHostedMcp, searchHostedKb, hostedMcpHint, hostedMcpConfigured } from '../src/hosted-mcp-client.js';

describe('hosted MCP remote client (VISL-128)', () => {
  it('is a stub when HOSTED_MCP_URL is unset — no Vectorize, no local KB', async () => {
    const r = await callHostedMcp('search', { query: 'button' }, { url: '' });
    assert.equal(r.ok, false);
    assert.equal(r.remote, true);
    assert.equal(r.configured, false);
    assert.match(r.hint, /Verse Island/);
    assert.equal(hostedMcpConfigured(''), false);
    assert.equal(hostedMcpHint().ok, false);
  });

  it('POSTs {tool, arguments} to the hosted URL when configured', async () => {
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
      key: 'secret',
      fetchImpl,
    });
    assert.equal(r.ok, true);
    assert.equal(r.remote, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://verseisland.example/mcp');
    assert.equal(calls[0].init.method, 'POST');
    assert.match(calls[0].init.headers.Authorization, /Bearer secret/);
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.tool, 'search');
    assert.equal(body.arguments.query, 'how do I wire a button');
    assert.deepEqual(r.result, { hits: [{ id: 'guide-1' }] });
  });

  it('surfaces HTTP errors from the hosted /mcp without throwing', async () => {
    const r = await callHostedMcp('search', {}, {
      url: 'https://verseisland.example/mcp',
      fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'nope' }),
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 503);
  });
});
