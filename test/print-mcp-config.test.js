import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_HOSTED_MCP_URL,
  DEFAULT_INSTALL_DIR_WIN,
  parsePrintMcpArgs,
  jsonPath,
  defaultVerseRoot,
  buildMcpServers,
  formatMcpServersJson,
  buildPasteToAgent,
  renderMcpConfigOutput,
} from '../scripts/print-mcp-config.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PRINTER = join(ROOT, 'scripts', 'print-mcp-config.mjs');
const INSTALL_PS1 = join(ROOT, 'install.ps1');

describe('print-mcp-config', () => {
  it('defaults HOSTED_MCP_URL and the Windows install dir', () => {
    assert.equal(DEFAULT_HOSTED_MCP_URL, 'https://uefnmcp.com/mcp');
    assert.equal(DEFAULT_INSTALL_DIR_WIN, '%LOCALAPPDATA%\\uefn-mcp');
  });

  it('fills a real absolute index.js path — not a C:\\path\\to placeholder', () => {
    const indexJs = join('C:', 'Users', 'dev', 'AppData', 'Local', 'uefn-mcp', 'index.js');
    const config = buildMcpServers({ indexJs });
    const printed = config.mcpServers['uefn-mcp'].args[0];
    assert.match(printed, /index\.js$/);
    assert.doesNotMatch(printed, /path\/to/);
    assert.doesNotMatch(JSON.stringify(config), /C:\\\\path\\\\to/);
    assert.equal(printed, jsonPath(indexJs));
  });

  it('includes HOSTED_MCP_URL and never requires HOSTED_MCP_KEY', () => {
    const config = buildMcpServers({
      indexJs: join(ROOT, 'index.js'),
    });
    const env = config.mcpServers['uefn-mcp'].env;
    assert.equal(env.HOSTED_MCP_URL, DEFAULT_HOSTED_MCP_URL);
    assert.equal(Object.prototype.hasOwnProperty.call(env, 'HOSTED_MCP_KEY'), false);
    const text = renderMcpConfigOutput({ indexJs: join(ROOT, 'index.js') }).text;
    assert.match(text, /HOSTED_MCP_URL/);
    assert.match(text, /Do not set HOSTED_MCP_KEY/);
    assert.doesNotMatch(text, /"HOSTED_MCP_KEY"/);
  });

  it('adds project env when --project is set', () => {
    const project = join('C:', 'GameDev', 'UEFN', 'MyIsland');
    const config = buildMcpServers({
      indexJs: join(ROOT, 'index.js'),
      projectPath: project,
    });
    const env = config.mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_PATH, jsonPath(project));
    assert.equal(env.UEFN_PROJECT_ROOT, jsonPath(defaultVerseRoot(project)));
  });

  it('omits project env when the project is unknown', () => {
    const env = buildMcpServers({ indexJs: join(ROOT, 'index.js') }).mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_PATH, undefined);
    assert.equal(env.UEFN_PROJECT_ROOT, undefined);
  });

  it('paste-to-agent says one stdio server and points at setup.ps1', () => {
    const { prompt, json } = renderMcpConfigOutput({
      indexJs: join(ROOT, 'index.js'),
      repoRoot: ROOT,
    });
    assert.match(prompt, /ONE stdio server only/i);
    assert.match(prompt, /Do NOT add a second remote server/);
    assert.match(prompt, /client\/setup\.ps1/);
    assert.match(prompt, /OAuth/);
    assert.doesNotMatch(prompt, /rewrite as ours/i);
    assert.ok(json.includes('"mcpServers"'));
    assert.equal(formatMcpServersJson(buildMcpServers({ indexJs: join(ROOT, 'index.js') })).includes('mcpServers'), true);
  });

  it('parsePrintMcpArgs reads CLI flags', () => {
    const parsed = parsePrintMcpArgs([
      '--index', 'D:\\uefn-mcp\\index.js',
      '--project', 'D:\\isle',
      '--hosted-url', 'https://uefnmcp.com/mcp',
      '--repo', 'D:\\uefn-mcp',
    ]);
    assert.equal(parsed.index, 'D:\\uefn-mcp\\index.js');
    assert.equal(parsed.project, 'D:\\isle');
    assert.equal(parsed.hostedUrl, 'https://uefnmcp.com/mcp');
    assert.equal(parsed.repo, 'D:\\uefn-mcp');
  });

  it('CLI prints marked JSON + paste-to-agent for this checkout', () => {
    const r = spawnSync(process.execPath, [PRINTER, '--index', join(ROOT, 'index.js')], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /======== mcpServers JSON/);
    assert.match(r.stdout, /======== paste-to-agent/);
    assert.match(r.stdout, /"mcpServers"/);
    assert.match(r.stdout, /index\.js/);
    assert.doesNotMatch(r.stdout, /C:\\\\path\\\\to/);
    assert.doesNotMatch(r.stdout, /"HOSTED_MCP_KEY"/);
  });

  it('CLI --project fills both project env keys', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-mcp-print-'));
    const project = join(tmp, 'MyIsland');
    mkdirSync(join(project, 'Content', 'Verse'), { recursive: true });
    writeFileSync(join(project, 'MyIsland.uefnproject'), '{}');
    const r = spawnSync(process.execPath, [
      PRINTER,
      '--index', join(ROOT, 'index.js'),
      '--project', project,
    ], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /UEFN_PROJECT_PATH/);
    assert.match(r.stdout, /UEFN_PROJECT_ROOT/);
    assert.match(r.stdout, /Content\/Verse/);
  });

  it('CLI exits 1 when index.js is missing', () => {
    const r = spawnSync(process.execPath, [PRINTER, '--index', join(ROOT, 'no-such-index.js')], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /index\.js not found/);
  });
});

describe('install.ps1 bootstrap contract', () => {
  const ps1 = readFileSync(INSTALL_PS1, 'utf8');

  it('targets %LOCALAPPDATA%\\uefn-mcp and the site one-liner', () => {
    assert.match(ps1, /LOCALAPPDATA/);
    assert.match(ps1, /uefn-mcp/);
    assert.match(ps1, /irm https:\/\/uefnmcp\.com\/install\.ps1 \| iex/);
    assert.match(ps1, /github\.com\/BizaNator\/uefn-mcp\.git/);
  });

  it('prefers authenticated gh for the private repo and fails cleanly otherwise', () => {
    assert.match(ps1, /gh repo clone/);
    assert.match(ps1, /gh repo sync/);
    assert.match(ps1, /gh auth status/);
    assert.match(ps1, /gh auth login/);
    assert.match(ps1, /BizaNator\/uefn-mcp is a private GitHub repo/);
    assert.match(ps1, /Remove-PartialCheckout/);
    assert.match(ps1, /Test-GitCanFetch/);
    assert.match(ps1, /does not leave a[\s\S]*partial install dir|removed incomplete checkout/);
  });

  it('is OAuth-first and does not require HOSTED_MCP_KEY', () => {
    assert.match(ps1, /https:\/\/uefnmcp\.com\/mcp/);
    assert.match(ps1, /HOSTED_MCP_KEY is a CI\/override/);
    assert.match(ps1, /OAuth/);
    assert.doesNotMatch(ps1, /HOSTED_MCP_KEY\s*=\s*\$/);
  });

  it('forwards -ProjectPath to client\\setup.ps1 and prints via print-mcp-config', () => {
    assert.match(ps1, /client\\setup\.ps1/);
    assert.match(ps1, /SkipNpm/);
    assert.match(ps1, /print-mcp-config\.mjs/);
    assert.match(ps1, /paste-to-agent/);
    assert.match(ps1, /ONE stdio server/);
  });

  it('does not tell testers to add a remote uefnmcp.com mcpServers entry', () => {
    assert.match(ps1, /Do not add a second mcpServers remote entry/);
  });
});

describe('docs lead with the one-liner, not clone-by-hand', () => {
  it('README / SETUP / setup skill document irm | iex and LOCALAPPDATA', () => {
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    const setup = readFileSync(join(ROOT, 'client', 'SETUP.md'), 'utf8');
    const skill = readFileSync(join(ROOT, 'skills', 'uefn-mcp-setup', 'SKILL.md'), 'utf8');
    for (const text of [readme, setup, skill]) {
      assert.match(text, /irm https:\/\/uefnmcp\.com\/install\.ps1 \| iex/);
      assert.match(text, /LOCALAPPDATA/);
      assert.match(text, /paste-to-agent/);
      assert.match(text, /private/);
      assert.match(text, /gh auth login/);
    }
    assert.match(readme, /The installer script is public/);
    assert.match(setup, /The site serves this repo's/);
    const installHeading = readme.indexOf('## Installation');
    const cloneByHand = readme.indexOf('cd C:/GameDev/tools/uefn-mcp');
    const rawGithub = readme.indexOf('raw.githubusercontent.com');
    assert.ok(installHeading >= 0);
    assert.ok(cloneByHand < 0, 'README should not lead testers to clone a hardcoded tools path');
    assert.ok(rawGithub < 0, 'raw.githubusercontent.com is private and must not be the documented fetch path');
  });
});
