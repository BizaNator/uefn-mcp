import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import {
  callMightBeFab,
  classifyFabLiveTool,
  fabGateForNativeTool,
  guardLiveFabCall,
  mentionsFab,
} from '../src/fab-toolset-policy.js';

const FAB_SET = 'ValkyrieToolset.FabToolset';
const LIVE = [
  { name: 'Alpha', description: 'Search Fab listings and show license prices' },
  { name: 'Beta', description: 'Show the user Fab library' },
  { name: 'Gamma', description: 'Show Fab listing details' },
  { name: 'Delta', description: 'Install a Fab listing into the project' },
  { name: 'Epsilon', description: 'Purchase a paid Fab license' },
];

function fabRequest(seen = []) {
  return async (method, params = {}) => {
    seen.push(method === 'tools/call' ? params.name : method);
    if (method === 'tools/list') {
      return { tools: [{ name: 'list_toolsets' }, { name: 'describe_toolset' }, { name: 'call_tool' }] };
    }
    if (params.name === 'list_toolsets') {
      return {
        content: [{ type: 'text', text: JSON.stringify({ toolsets: [
          { name: FAB_SET, description: 'Fab listings, the user library, and installs' },
          { name: 'ValkyrieToolset.PrefabToolset', description: 'Prefabs' },
        ] }) }],
      };
    }
    if (params.name === 'describe_toolset') {
      assert.equal(params.arguments.toolset_name, FAB_SET);
      return { content: [{ type: 'text', text: JSON.stringify({ tools: LIVE }) }] };
    }
    throw new Error(`unexpected ${method}`);
  };
}

function target(tool, args = {}) {
  return { toolset: FAB_SET, tool, arguments: args };
}

describe('Fab toolset classification uses the live list', () => {
  it('does not treat prefab as Fab and does not guess tool names', () => {
    assert.equal(mentionsFab('PrefabToolset create a prefab'), false);
    assert.equal(mentionsFab('FabToolset'), true);
    assert.equal(callMightBeFab({ toolset: 'ValkyrieToolset.PrefabToolset', tool: 'Create' }), false);
    const prefab = classifyFabLiveTool({ name: 'Create', toolset: 'PrefabToolset', description: 'Create a prefab' });
    assert.equal(prefab.fab, false);
    assert.equal(prefab.spend, false);
  });

  it('runs search, details, library reads, and free installs, and gates a paid purchase', async () => {
    const seen = [];
    const request = fabRequest(seen);
    const confirm = { UEFN_MCP_AUTONOMY_SPEND: 'confirm' };
    const open = { UEFN_MCP_AUTONOMY_SPEND: 'autonomous' };
    for (const tool of ['Alpha', 'Beta', 'Gamma']) {
      const result = await guardLiveFabCall(request, target(tool), confirm);
      assert.equal(result.ok, true, tool);
      assert.equal(result.classification.kind, 'read');
      assert.equal(result.classification.spend, false);
    }
    const free = await guardLiveFabCall(request, target('Delta'), confirm);
    assert.equal(free.ok, true);
    assert.equal(free.classification.kind, 'free_install');
    const priced = await guardLiveFabCall(request, target('Delta', { price: 12 }), confirm);
    assert.equal(priced.ok, false);
    assert.equal(priced.code, 'fab_spend');
    const zero = await guardLiveFabCall(request, target('Delta', { price: 0 }), confirm);
    assert.equal(zero.ok, true);
    assert.equal(zero.classification.kind, 'free_install');
    const blocked = await guardLiveFabCall(request, target('Epsilon'), confirm);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'fab_spend');
    assert.match(blocked.error, /UEFN_MCP_AUTONOMY_SPEND/);
    assert.doesNotMatch(blocked.error, /ask the user|tell the user|wait for the user/i);
    const allowed = await guardLiveFabCall(request, target('Epsilon'), open);
    assert.equal(allowed.ok, true);
    assert.equal(allowed.classification.kind, 'paid_purchase');
    const missing = await guardLiveFabCall(request, target('NotOnTheLiveList'), confirm);
    assert.equal(missing.code, 'fab_tool_not_in_live_list');
    assert.ok(seen.includes('list_toolsets'));
    assert.ok(seen.includes('describe_toolset'));
    assert.equal(seen.includes('call_tool'), false);
  });

  it('leaves a non-Fab call alone', async () => {
    let called = false;
    const result = await guardLiveFabCall(async () => { called = true; return {}; }, {
      toolset: 'ValkyrieToolset.EntityToolset',
      tool: 'ListComponentClasses',
      arguments: {},
    });
    assert.equal(result.ok, true);
    assert.equal(result.applies, false);
    assert.equal(called, false);
  });

  it('classifies a native tool from its live description', () => {
    const read = fabGateForNativeTool({
      toolset: FAB_SET,
      dispatchName: 'Alpha',
      description: 'Search Fab listings and show license prices',
    }, {}, { UEFN_MCP_AUTONOMY_SPEND: 'confirm' });
    assert.equal(read.ok, true);
    assert.equal(read.classification.kind, 'read');
    const spend = fabGateForNativeTool({
      toolset: FAB_SET,
      dispatchName: 'Epsilon',
      description: 'Purchase a paid Fab license',
    }, {}, { UEFN_MCP_AUTONOMY_SPEND: 'confirm' });
    assert.equal(spend.ok, false);
    assert.equal(spend.code, 'fab_spend');
  });
});

function textOf(result) {
  return result.content?.map((part) => part.text || '').join('') || '';
}

describe('call_epic_mcp Fab spend gate', () => {
  it('does not forward a paid license purchase while UEFN_MCP_AUTONOMY_SPEND is confirm', async () => {
    const seen = [];
    const http = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      seen.push(body.method === 'tools/call' ? body.params?.name : body.method);
      const headers = { 'content-type': 'application/json' };
      if (body.method === 'initialize') headers['mcp-session-id'] = 'epic-test';
      const result = (() => {
        if (body.method === 'initialize') {
          return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'epic-mock', version: '43.10' } };
        }
        if (body.method === 'tools/list') {
          return { tools: [{ name: 'list_toolsets' }, { name: 'describe_toolset' }, { name: 'call_tool' }] };
        }
        if (body.params?.name === 'list_toolsets') {
          return { content: [{ type: 'text', text: JSON.stringify({ toolsets: [{ name: FAB_SET, description: 'Fab' }] }) }] };
        }
        if (body.params?.name === 'describe_toolset') {
          return { content: [{ type: 'text', text: JSON.stringify({ tools: LIVE }) }] };
        }
        if (body.params?.name === 'call_tool') return { content: [{ type: 'text', text: 'should-not-run' }] };
        return {};
      })();
      const status = body.method === 'notifications/initialized' ? 202 : 200;
      res.writeHead(status, headers);
      res.end(status === 202 ? '' : JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    });
    await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
    const { port } = http.address();
    const previous = process.env.UEFN_MCP_AUTONOMY_SPEND;
    process.env.UEFN_MCP_AUTONOMY_SPEND = 'confirm';
    const server = createUeFnMcpServer({ toolsets: 'core' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'fab-gate-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const blocked = await client.callTool({
        name: 'call_epic_mcp',
        arguments: {
          action: 'call',
          name: 'call_tool',
          epic_url: `http://127.0.0.1:${port}/mcp`,
          arguments: { toolset_name: FAB_SET, tool_name: 'Epsilon', arguments: {} },
        },
      });
      assert.equal(blocked.isError, true, textOf(blocked));
      const body = JSON.parse(textOf(blocked));
      assert.equal(body.code, 'fab_spend');
      assert.equal(seen.includes('call_tool'), false);
      const read = await client.callTool({
        name: 'call_epic_mcp',
        arguments: {
          action: 'call',
          name: 'call_tool',
          epic_url: `http://127.0.0.1:${port}/mcp`,
          arguments: { toolset_name: FAB_SET, tool_name: 'Alpha', arguments: { q: 'hat' } },
        },
      });
      assert.notEqual(read.isError, true, textOf(read));
      assert.equal(textOf(read), 'should-not-run');
      assert.ok(seen.includes('call_tool'));
    } finally {
      if (previous === undefined) delete process.env.UEFN_MCP_AUTONOMY_SPEND;
      else process.env.UEFN_MCP_AUTONOMY_SPEND = previous;
      await client.close();
      await new Promise((resolve) => http.close(resolve));
    }
  });
});
