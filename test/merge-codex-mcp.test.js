import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  buildCodexMcpAddArgs,
  mergeCodexConfigFile,
  mergeCodexConfigToml,
} from '../scripts/merge-codex-mcp.mjs';

describe('codex mcp add argv', () => {
  it('passes HOSTED_MCP_URL and UEFN_PROJECT_PATH before the stdio command', () => {
    const args = buildCodexMcpAddArgs({
      indexJs: 'C:\\Users\\dev\\AppData\\Local\\uefn-mcp\\index.js',
      hostedUrl: 'https://uefnmcp.com/mcp',
      projectPath: 'C:\\GameDev\\UEFN\\Sample',
    });
    assert.deepEqual(args, [
      'mcp', 'add', 'uefn-mcp',
      '--env', 'UEFN_MCP_TOOLSETS=all',
      '--env', 'HOSTED_MCP_URL=https://uefnmcp.com/mcp',
      '--env', 'UEFN_PROJECT_PATH=C:/GameDev/UEFN/Sample',
      '--', 'node', 'C:/Users/dev/AppData/Local/uefn-mcp/index.js',
    ]);
  });

  it('omits UEFN_PROJECT_PATH when no project is selected', () => {
    const args = buildCodexMcpAddArgs({
      indexJs: '/opt/uefn-mcp/index.js',
      hostedUrl: 'https://uefnmcp.com/mcp',
    });
    assert.deepEqual(args, [
      'mcp', 'add', 'uefn-mcp',
      '--env', 'UEFN_MCP_TOOLSETS=all',
      '--env', 'HOSTED_MCP_URL=https://uefnmcp.com/mcp',
      '--', 'node', '/opt/uefn-mcp/index.js',
    ]);
  });
});

describe('mergeCodexConfigToml', () => {
  const indexJs = 'C:\\Users\\dev\\AppData\\Local\\uefn-mcp\\index.js';
  const hostedUrl = 'https://uefnmcp.com/mcp';

  it('creates the stdio server tables in an empty file', () => {
    const toml = mergeCodexConfigToml('', { indexJs, hostedUrl, projectPath: 'D:\\Isle' });
    assert.match(toml, /\[mcp_servers\.uefn-mcp\]/);
    assert.match(toml, /command = "node"/);
    assert.match(toml, /args = \["C:\/Users\/dev\/AppData\/Local\/uefn-mcp\/index\.js"\]/);
    assert.match(toml, /\[mcp_servers\.uefn-mcp\.env\]/);
    assert.match(toml, /HOSTED_MCP_URL = "https:\/\/uefnmcp\.com\/mcp"/);
    assert.match(toml, /UEFN_PROJECT_PATH = "D:\/Isle"/);
  });

  it('keeps other servers, extra keys, and unrelated env', () => {
    const existing = [
      'model = "gpt"',
      '',
      '[mcp_servers.other]',
      'command = "echo"',
      'args = ["keep"]',
      '',
      '[mcp_servers.uefn-mcp]',
      'command = "old"',
      'startup_timeout_sec = 20',
      'env.HOSTED_MCP_URL = "https://old.example/mcp"',
      '',
      '[mcp_servers.uefn-mcp.env]',
      'HOSTED_MCP_URL = "https://old.example/mcp"',
      'OTHER_TOKEN = "stay"',
      '',
      '[notice]',
      'hide_full_access_warning = true',
      '',
    ].join('\n');
    const toml = mergeCodexConfigToml(existing, {
      indexJs,
      hostedUrl,
      projectPath: 'E:\\Proj',
    });
    assert.match(toml, /\[mcp_servers\.other\]/);
    assert.match(toml, /command = "echo"/);
    assert.match(toml, /args = \["keep"\]/);
    assert.match(toml, /startup_timeout_sec = 20/);
    assert.match(toml, /OTHER_TOKEN = "stay"/);
    assert.match(toml, /\[notice\]/);
    assert.match(toml, /hide_full_access_warning = true/);
    assert.match(toml, /HOSTED_MCP_URL = "https:\/\/uefnmcp\.com\/mcp"/);
    assert.match(toml, /UEFN_PROJECT_PATH = "E:\/Proj"/);
    assert.doesNotMatch(toml, /old\.example/);
    assert.doesNotMatch(toml, /^env\.HOSTED_MCP_URL/m);
    assert.equal(toml.split('[mcp_servers.other]').length, 2);
    assert.equal(toml.split('[mcp_servers.uefn-mcp]').length, 2);
  });

  it('does not clear UEFN_PROJECT_PATH when the project argument is omitted', () => {
    const existing = [
      '[mcp_servers.uefn-mcp.env]',
      'HOSTED_MCP_URL = "https://old.example/mcp"',
      'UEFN_PROJECT_PATH = "E:/Keep"',
      '',
    ].join('\n');
    const toml = mergeCodexConfigToml(existing, { indexJs, hostedUrl });
    assert.match(toml, /UEFN_PROJECT_PATH = "E:\/Keep"/);
    assert.match(toml, /HOSTED_MCP_URL = "https:\/\/uefnmcp\.com\/mcp"/);
  });

  it('refuses array-of-tables documents', () => {
    assert.throws(
      () => mergeCodexConfigToml('[[mcp_servers.other]]\ncommand = "echo"\n', { indexJs, hostedUrl }),
      /array-of-tables/,
    );
  });

  it('mergeCodexConfigFile writes without dropping a sibling server', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-cfg-'));
    const configPath = join(dir, 'config.toml');
    const { toml } = mergeCodexConfigFile({
      configPath,
      indexJs,
      hostedUrl,
      projectPath: '',
    });
    const again = mergeCodexConfigToml(toml + '\n[mcp_servers.keep]\ncommand = "stay"\n', {
      indexJs,
      hostedUrl: 'https://uefnmcp.com/mcp',
    });
    assert.match(again, /\[mcp_servers\.keep\]/);
    assert.match(readFileSync(configPath, 'utf8'), /\[mcp_servers\.uefn-mcp\]/);
  });
});
