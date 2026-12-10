import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import {
  EpicMcpClient,
  assertLoopbackEpicMcpUrl,
  epicUnreachableMessage,
  normalizeCallToolArgs,
} from '../src/epic-mcp-client.js';
import { CORE_TOOLS, parseToolsetBoot } from '../src/toolsets.js';

function textOf(result) {
  return result.content?.map((c) => c.text || '').join('') || '';
}

async function connectCore() {
  const server = createUeFnMcpServer({ toolsets: 'core' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'call-epic-mcp-test', version: '0' }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

function startMockEpic(onRpc) {
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    seen.push(body.method);
    const reply = onRpc(body) || {};
    const headers = { 'content-type': 'application/json' };
    if (body.method === 'initialize') headers['mcp-session-id'] = 'epic-test';
    res.writeHead(reply.status || 200, headers);
    res.end(JSON.stringify(reply.json ?? {}));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        seen,
        url: `http://127.0.0.1:${port}/mcp`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function rpcOk(body, result) {
  if (body.method === 'initialize') {
    return {
      json: {
        jsonrpc: '2.0',
        id: body.id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'epic-mock', version: '0' },
        },
      },
    };
  }
  if (body.method === 'notifications/initialized') return { status: 202, json: {} };
  return { json: { jsonrpc: '2.0', id: body.id, result } };
}

describe('call_epic_mcp core registration', () => {
  it('is in CORE_TOOLS and listed when UEFN_MCP_TOOLSETS=core', async () => {
    assert.ok(CORE_TOOLS.includes('call_epic_mcp'));
    assert.deepEqual(parseToolsetBoot({}, { UEFN_MCP_TOOLSETS: 'core' }).enabledIds, ['core']);
    const client = await connectCore();
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(names.includes('call_epic_mcp'));
      assert.ok(!names.includes('author_scene_graph_entities'));
      const tool = (await client.listTools()).tools.find((t) => t.name === 'call_epic_mcp');
      assert.match(tool.description, /action=list/);
      assert.match(tool.description, /action=call/);
      assert.match(tool.description, /call_tool/);
      assert.match(tool.inputSchema.properties.epic_url.description, /[Ll]oopback/);
    } finally {
      await client.close();
    }
  });
});

describe('call_epic_mcp against a loopback mock', () => {
  it('action=list and action=call pass content and isError through', async () => {
    const mock = await startMockEpic((body) => {
      if (body.method === 'tools/list') {
        return rpcOk(body, { tools: [{ name: 'call_tool', description: 'valkyrie entry' }] });
      }
      if (body.method === 'tools/call' && body.params?.arguments?.tool_name === 'Boom') {
        return rpcOk(body, {
          content: [{ type: 'text', text: 'epic-failed' }],
          isError: true,
        });
      }
      if (body.method === 'tools/call') {
        assert.equal(body.params.name, 'call_tool');
        assert.deepEqual(body.params.arguments, {
          toolset_name: 'ValkyrieToolset.EntityToolset',
          tool_name: 'ListComponentClasses',
          arguments: { q: 1 },
        });
        return rpcOk(body, {
          content: [{ type: 'text', text: 'from-epic' }],
          isError: false,
        });
      }
      return rpcOk(body, {});
    });
    const client = await connectCore();
    try {
      const listed = await client.callTool({
        name: 'call_epic_mcp',
        arguments: { action: 'list', epic_url: mock.url },
      });
      assert.notEqual(listed.isError, true, textOf(listed));
      const catalog = JSON.parse(textOf(listed));
      assert.equal(catalog.tools[0].name, 'call_tool');
      assert.deepEqual(mock.seen.slice(0, 2), ['initialize', 'notifications/initialized']);
      assert.ok(mock.seen.includes('tools/list'));

      const called = await client.callTool({
        name: 'call_epic_mcp',
        arguments: {
          action: 'call',
          name: 'call_tool',
          epic_url: mock.url,
          arguments: {
            toolset_name: 'ValkyrieToolset.EntityToolset',
            tool_name: 'ListComponentClasses',
            arguments: { q: 1 },
          },
        },
      });
      assert.notEqual(called.isError, true, textOf(called));
      assert.equal(textOf(called), 'from-epic');
      assert.ok(mock.seen.includes('tools/call'));

      const failed = await client.callTool({
        name: 'call_epic_mcp',
        arguments: {
          action: 'call',
          name: 'call_tool',
          epic_url: mock.url,
          arguments: { toolset_name: 'ValkyrieToolset.EntityToolset', tool_name: 'Boom', arguments: {} },
        },
      });
      assert.equal(failed.isError, true);
      assert.equal(textOf(failed), 'epic-failed');
    } finally {
      await client.close();
      await mock.close();
    }
  });

  it('action=call without name returns isError and does not dial Epic', async () => {
    let hits = 0;
    const mock = await startMockEpic(() => { hits += 1; return { json: {} }; });
    const client = await connectCore();
    try {
      const res = await client.callTool({
        name: 'call_epic_mcp',
        arguments: { action: 'call', epic_url: mock.url },
      });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /name is required for action=call/);
      assert.equal(hits, 0);
    } finally {
      await client.close();
      await mock.close();
    }
  });

  it('unreachable Epic returns isError with the turn-on instructions', async () => {
    const fix = epicUnreachableMessage('http://127.0.0.1:8010/mcp', 'ECONNREFUSED');
    assert.match(fix, /Cannot reach Epic MCP http:\/\/127\.0\.0\.1:8010\/mcp \(ECONNREFUSED\) — is UEFN open with the in-editor MCP server started\?/);
    assert.match(fix, /UEFN MCP Toolsets/);
    assert.match(fix, /Python Editor Scripting/);
    assert.match(fix, /UEFN 43\.00\+: MCP settings live in Editor Settings/);
    assert.match(fix, /Project Settings > Beta Access/);
    assert.match(fix, /Editor Preferences > Model Context Protocol > Auto Start Server/);
    assert.match(fix, /setup writes this plus port 8010 \/ path \/mcp: bAutoStartServer=True, ServerPortNumber=8010, ServerUrlPath=\/mcp/);
    assert.match(fix, /ModelContextProtocol\.StartServer 8010/);
    assert.match(fix, /client_status compares Editor Preferences with island \.mcp\.json/);

    const client = await connectCore();
    try {
      const res = await client.callTool({
        name: 'call_epic_mcp',
        arguments: { action: 'list', epic_url: 'http://127.0.0.1:1/mcp' },
      });
      assert.equal(res.isError, true);
      const text = textOf(res);
      assert.match(text, /Cannot reach Epic MCP http:\/\/127\.0\.0\.1:1\/mcp/);
      assert.match(text, /is UEFN open with the in-editor MCP server started\?/);
      assert.match(text, /UEFN MCP Toolsets/);
      assert.match(text, /Python Editor Scripting/);
      assert.match(text, /Auto Start Server/);
      assert.match(text, /bAutoStartServer=True/);
      assert.match(text, /ServerPortNumber=1/);
      assert.match(text, /ServerUrlPath=\/mcp/);
      assert.match(text, /ModelContextProtocol\.StartServer 1/);
      assert.match(text, /client_status compares Editor Preferences with island \.mcp\.json/);
    } finally {
      await client.close();
    }
  });
});

describe('Epic MCP URL loopback guard', () => {
  it('rejects non-loopback hosts with no network call', async () => {
    const calls = [];
    const fetchImpl = async () => {
      calls.push('fetch');
      throw new Error('should not fetch');
    };
    for (const url of ['http://192.168.1.5:8010/mcp', 'http://example.com/mcp']) {
      assert.throws(() => new EpicMcpClient({ url, fetchImpl }), new RegExp(`got ${url.replace('http://', '').split('/')[0].replace(':8010', '')}`));
    }
    assert.throws(
      () => assertLoopbackEpicMcpUrl('http://192.168.1.5:8010/mcp'),
      /Epic MCP URL must be loopback \(127\.0\.0\.1\/localhost\/::1\); got 192\.168\.1\.5/,
    );
    assert.throws(
      () => assertLoopbackEpicMcpUrl('http://example.com/mcp'),
      /Epic MCP URL must be loopback \(127\.0\.0\.1\/localhost\/::1\); got example\.com/,
    );
    assert.throws(
      () => new EpicMcpClient({ env: { UEFN_EPIC_MCP_URL: 'http://192.168.1.5:8010/mcp' }, fetchImpl }),
      /got 192\.168\.1\.5/,
    );
    const dir = mkdtempSync(join(tmpdir(), 'uefn-epic-url-'));
    try {
      writeFileSync(join(dir, '.mcp.json'), JSON.stringify({
        mcpServers: { 'uefn-epic': { type: 'http', url: 'http://example.com/mcp' } },
      }));
      assert.throws(
        () => new EpicMcpClient({ env: { UEFN_PROJECT_PATH: dir }, fetchImpl }),
        /got example\.com/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(calls.length, 0);

    const client = await connectCore();
    try {
      for (const epic_url of ['http://192.168.1.5:8010/mcp', 'http://example.com/mcp']) {
        const res = await client.callTool({
          name: 'call_epic_mcp',
          arguments: { action: 'list', epic_url },
        });
        assert.equal(res.isError, true);
        const host = new URL(epic_url).hostname;
        assert.match(textOf(res), new RegExp(`Epic MCP URL must be loopback \\(127\\.0\\.0\\.1\\/localhost\\/::1\\); got ${host}`));
        assert.doesNotMatch(textOf(res), /Cannot reach Epic MCP/);
      }
    } finally {
      await client.close();
    }
    assert.equal(calls.length, 0);
  });

  it('accepts loopback variants and will dial them', async () => {
    for (const url of [
      'http://127.0.0.1:8010/mcp',
      'http://127.0.0.2:8010/mcp',
      'https://127.0.0.1/mcp',
      'http://localhost:8010/mcp',
      'http://LOCALHOST/mcp',
      'http://[::1]:8010/mcp',
    ]) {
      assert.equal(assertLoopbackEpicMcpUrl(url), url);
    }
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: () => undefined },
        text: async () => JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'x', version: '0' } },
        }),
      };
    };
    for (const url of ['http://127.0.0.1:9/mcp', 'http://localhost:9/mcp', 'http://[::1]:9/mcp', 'https://127.0.0.2/mcp']) {
      calls.length = 0;
      const epic = new EpicMcpClient({ url, fetchImpl, timeoutMs: 1000 });
      await epic.connect();
      assert.equal(calls[0], url);
    }
  });
});

describe('call_epic_mcp 43.00 relay changes', () => {
  it('splits a dotted tool_name only when toolset_name is missing', () => {
    assert.deepEqual(
      normalizeCallToolArgs({ tool_name: 'ValkyrieToolset.PCGToolset.CreateGraph', arguments: { a: 1 } }),
      { toolset_name: 'ValkyrieToolset.PCGToolset', tool_name: 'CreateGraph', arguments: { a: 1 } },
    );
    assert.deepEqual(
      normalizeCallToolArgs({ tool_name: '  Foo . Bar . Baz  ' }),
      { toolset_name: 'Foo.Bar', tool_name: 'Baz' },
    );
    const dottedToolset = { toolset_name: 'ValkyrieToolset.PCGToolset', tool_name: 'CreateGraph' };
    assert.equal(normalizeCallToolArgs(dottedToolset), dottedToolset);
    const dottedBoth = { toolset_name: 'ValkyrieToolset.PCGToolset', tool_name: 'Nested.CreateGraph' };
    assert.equal(normalizeCallToolArgs(dottedBoth), dottedBoth);
    const blankToolset = { toolset_name: '   ', tool_name: 'Toolset.Tool' };
    assert.deepEqual(normalizeCallToolArgs(blankToolset), { toolset_name: 'Toolset', tool_name: 'Tool' });
    const plain = { tool_name: 'Plain' };
    assert.equal(normalizeCallToolArgs(plain), plain);
    const paddedPlain = { tool_name: '  Plain  ' };
    assert.equal(normalizeCallToolArgs(paddedPlain), paddedPlain);
    for (const tool_name of ['Foo.', '.Foo', 'Foo..Bar', '.', ' . ', 'Foo. ', ' .Bar']) {
      const original = { tool_name };
      assert.equal(normalizeCallToolArgs(original), original, tool_name);
    }
    assert.equal(normalizeCallToolArgs(null), null);
    assert.deepEqual(normalizeCallToolArgs(['Tool.Name']), ['Tool.Name']);
    const numeric = { tool_name: 12 };
    assert.equal(normalizeCallToolArgs(numeric), numeric);
  });

  it('action=instructions returns initialize instructions; call relays split names and images', async () => {
    const mock = await startMockEpic((body) => {
      if (body.method === 'initialize') {
        return { json: { jsonrpc: '2.0', id: body.id, result: {
          protocolVersion: '2025-03-26', capabilities: { tools: {} },
          serverInfo: { name: 'epic-mock', version: '43' }, instructions: 'use toolset_name',
        } } };
      }
      if (body.method === 'tools/call') {
        assert.equal(body.params.arguments.toolset_name, 'ValkyrieToolset.SceneCaptureToolset');
        assert.equal(body.params.arguments.tool_name, 'Capture');
        return rpcOk(body, { content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }], isError: false });
      }
      return rpcOk(body, {});
    });
    const client = await connectCore();
    try {
      const ins = await client.callTool({ name: 'call_epic_mcp', arguments: { action: 'instructions', epic_url: mock.url } });
      const parsed = JSON.parse(textOf(ins));
      assert.equal(parsed.instructions, 'use toolset_name');
      assert.equal(parsed.serverInfo.version, '43');
      const img = await client.callTool({ name: 'call_epic_mcp', arguments: {
        action: 'call', name: 'call_tool', epic_url: mock.url,
        arguments: { tool_name: 'ValkyrieToolset.SceneCaptureToolset.Capture', arguments: {} },
      } });
      assert.notEqual(img.isError, true);
      assert.equal(img.content[0].type, 'image');
    } finally {
      await client.close();
      await mock.close();
    }
  });

  it('pre-43.00 initialize with no instructions is a useful result and the next call needs no reconnect', async () => {
    const mock = await startMockEpic((body) => {
      if (body.method === 'tools/list') return rpcOk(body, { tools: [{ name: 'call_tool' }] });
      return rpcOk(body, {});
    });
    const client = await connectCore();
    try {
      const ins = await client.callTool({
        name: 'call_epic_mcp',
        arguments: { action: 'instructions', epic_url: mock.url },
      });
      assert.notEqual(ins.isError, true);
      const parsed = JSON.parse(textOf(ins));
      assert.equal(parsed.instructions, '');
      assert.equal(parsed.omitted, true);
      assert.equal(parsed.serverInfo.name, 'epic-mock');
      assert.match(parsed.note, /before UEFN 43\.00/);
      assert.match(parsed.note, /Reconnecting will not add them/);
      assert.doesNotMatch(parsed.note, /please reconnect|reload the MCP/i);
      const listed = await client.callTool({
        name: 'call_epic_mcp',
        arguments: { action: 'list', epic_url: mock.url },
      });
      assert.notEqual(listed.isError, true);
      assert.match(textOf(listed), /call_tool/);
    } finally {
      await client.close();
      await mock.close();
    }
  });

  it('whitespace-only instructions are treated as omitted', async () => {
    const mock = await startMockEpic((body) => {
      if (body.method === 'initialize') {
        return { json: { jsonrpc: '2.0', id: body.id, result: {
          protocolVersion: '2025-03-26', capabilities: { tools: {} },
          serverInfo: { name: 'epic-mock', version: '42' }, instructions: '   ',
        } } };
      }
      return rpcOk(body, {});
    });
    const client = await connectCore();
    try {
      const ins = await client.callTool({
        name: 'call_epic_mcp',
        arguments: { action: 'instructions', epic_url: mock.url },
      });
      const parsed = JSON.parse(textOf(ins));
      assert.equal(parsed.omitted, true);
      assert.equal(parsed.instructions, '');
      assert.equal(parsed.serverInfo.version, '42');
    } finally {
      await client.close();
      await mock.close();
    }
  });

  it('does not split when toolset_name is already set, and leaves a trailing dot alone', async () => {
    const seen = [];
    const mock = await startMockEpic((body) => {
      if (body.method === 'tools/call') seen.push(body.params.arguments);
      return rpcOk(body, { content: [{ type: 'text', text: 'ok' }], isError: false });
    });
    const client = await connectCore();
    try {
      await client.callTool({
        name: 'call_epic_mcp',
        arguments: {
          action: 'call', name: 'call_tool', epic_url: mock.url,
          arguments: { toolset_name: 'ValkyrieToolset.SceneCaptureToolset', tool_name: 'Capture.Now' },
        },
      });
      await client.callTool({
        name: 'call_epic_mcp',
        arguments: {
          action: 'call', name: 'call_tool', epic_url: mock.url,
          arguments: { tool_name: 'Capture.' },
        },
      });
      assert.deepEqual(seen[0], {
        toolset_name: 'ValkyrieToolset.SceneCaptureToolset',
        tool_name: 'Capture.Now',
      });
      assert.deepEqual(seen[1], { tool_name: 'Capture.' });
    } finally {
      await client.close();
      await mock.close();
    }
  });

  it('describes instructions without claiming a live 43.00 toolset inventory', async () => {
    const client = await connectCore();
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name === 'call_epic_mcp');
      assert.match(tool.description, /action=instructions/);
      assert.match(tool.description, /no reconnect/);
      assert.match(tool.description, /omits them/);
      assert.match(tool.description, /not been run against a live 43\.00 editor/);
      assert.match(tool.description, /explicit toolset_name is unchanged/);
      assert.doesNotMatch(tool.description, /43\.00 added PCG/);
      assert.ok(tool.inputSchema.properties.action.enum.includes('instructions'));
    } finally {
      await client.close();
    }
  });
});
