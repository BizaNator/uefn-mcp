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
  projectNameFromPath,
  defaultDigestDir,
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
    const localAppData = 'C:/Users/Biza/AppData/Local';
    const config = buildMcpServers({
      indexJs: join(ROOT, 'index.js'),
      projectPath: project,
      localAppData,
    });
    const env = config.mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_PATH, jsonPath(project));
    assert.equal(env.UEFN_PROJECT_ROOT, jsonPath(defaultVerseRoot(project)));
    assert.equal(env.UEFN_PROJECT_NAME, 'MyIsland');
    assert.equal(env.UEFN_DIGEST_DIR, defaultDigestDir('MyIsland', localAppData));
    assert.equal(
      env.UEFN_DIGEST_DIR,
      'C:/Users/Biza/AppData/Local/UnrealEditorFortnite/Saved/VerseProject/MyIsland',
    );
  });

  it('pins digest env to the island basename, not the first VerseProject sibling', () => {
    const project = join('C:', 'GameDev', 'UEFN', 'Template_CharacterCamerasAndNPCs');
    const env = buildMcpServers({
      indexJs: join(ROOT, 'index.js'),
      projectPath: project,
      localAppData: 'C:\\Users\\Biza\\AppData\\Local',
    }).mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_NAME, 'Template_CharacterCamerasAndNPCs');
    assert.equal(
      env.UEFN_DIGEST_DIR,
      'C:/Users/Biza/AppData/Local/UnrealEditorFortnite/Saved/VerseProject/Template_CharacterCamerasAndNPCs',
    );
    assert.doesNotMatch(env.UEFN_DIGEST_DIR, /Animations_RinBear_Pack/);
  });

  it('omits project env when the project is unknown', () => {
    const env = buildMcpServers({ indexJs: join(ROOT, 'index.js') }).mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_PATH, undefined);
    assert.equal(env.UEFN_PROJECT_ROOT, undefined);
    assert.equal(env.UEFN_PROJECT_NAME, undefined);
    assert.equal(env.UEFN_DIGEST_DIR, undefined);
  });

  it('projectNameFromPath uses the island folder basename', () => {
    assert.equal(projectNameFromPath('C:/GameDev/UEFN/Template_CharacterCamerasAndNPCs'), 'Template_CharacterCamerasAndNPCs');
    assert.equal(projectNameFromPath('C:\\GameDev\\UEFN\\MyIsland\\'), 'MyIsland');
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

  it('paste-to-agent embeds the full mcpServers JSON (not "use the printout above")', () => {
    const { prompt, json } = renderMcpConfigOutput({
      indexJs: join(ROOT, 'index.js'),
      repoRoot: ROOT,
    });
    assert.ok(prompt.includes(json), 'paste brief must embed the full mcpServers JSON');
    assert.match(prompt, /"mcpServers"/);
    assert.match(prompt, /HOSTED_MCP_URL/);
    assert.match(prompt, /do not look for a separate installer printout/i);
    assert.doesNotMatch(prompt, /use the JSON the installer printed above/i);
  });

  it('paste-to-agent asks for .uefnproject (not Unreal .uproject) when the project is missing', () => {
    const { prompt } = renderMcpConfigOutput({
      indexJs: join(ROOT, 'index.js'),
      repoRoot: ROOT,
    });
    assert.match(prompt, /\.uefnproject/);
    assert.match(prompt, /STOP/);
    assert.match(prompt, /ask (the human )?once/i);
    assert.match(prompt, /not[^\n]*\.uproject/i);
    assert.match(prompt, /UEFN_PROJECT_PATH/);
    assert.match(prompt, /UEFN_PROJECT_ROOT/);
    assert.match(prompt, /UEFN_PROJECT_NAME/);
    assert.match(prompt, /UEFN_DIGEST_DIR/);
    assert.match(prompt, /Saved\/VerseProject\/<name>/);
    assert.match(prompt, /custom LocalAppData/);
    assert.doesNotMatch(prompt, /Installer --project path:/);
  });

  it('paste-to-agent includes the setup.ps1 command and named config targets', () => {
    const { prompt } = renderMcpConfigOutput({
      indexJs: join(ROOT, 'index.js'),
      repoRoot: ROOT,
    });
    assert.match(prompt, /powershell -NoProfile -ExecutionPolicy Bypass -File "/);
    assert.match(prompt, /client\/setup\.ps1" -ProjectPath/);
    assert.match(prompt, /\.mcp\.json/);
    assert.match(prompt, /claude mcp add/);
    assert.match(prompt, /\.cursor\/mcp\.json/);
    assert.match(prompt, /open that same project in UEFN/);
    assert.match(prompt, /client_status/);
    assert.match(prompt, /search_hosted_kb/);
    assert.match(prompt, /seat onboard/);
    assert.match(prompt, /uefn-mcp setup \/ doctor/);
  });

  it('paste-to-agent confirms installer --project and still embeds JSON + setup.ps1', () => {
    const project = join('C:', 'GameDev', 'UEFN', 'MyIsland');
    const { prompt, json } = renderMcpConfigOutput({
      indexJs: join(ROOT, 'index.js'),
      repoRoot: ROOT,
      projectPath: project,
      localAppData: 'C:/Users/Biza/AppData/Local',
    });
    const escaped = jsonPath(project).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(prompt, new RegExp(escaped));
    assert.match(prompt, /confirm/i);
    assert.match(prompt, /\.uefnproject/);
    assert.match(prompt, /not[^\n]*\.uproject/i);
    assert.ok(prompt.includes(json));
    assert.match(prompt, /client\/setup\.ps1" -ProjectPath "/);
    assert.match(prompt, new RegExp(`-ProjectPath "${escaped}"`));
    assert.match(json, /UEFN_PROJECT_PATH/);
    assert.match(json, /UEFN_PROJECT_ROOT/);
    assert.match(json, /UEFN_PROJECT_NAME/);
    assert.match(json, /UEFN_DIGEST_DIR/);
    assert.match(json, /VerseProject\/MyIsland/);
    assert.match(prompt, /UEFN_PROJECT_NAME/);
    assert.match(prompt, /UEFN_DIGEST_DIR/);
    assert.match(prompt, /pin local digest discovery/i);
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
    ], {
      encoding: 'utf8',
      env: { ...process.env, LOCALAPPDATA: 'C:\\Users\\Biza\\AppData\\Local' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /UEFN_PROJECT_PATH/);
    assert.match(r.stdout, /UEFN_PROJECT_ROOT/);
    assert.match(r.stdout, /UEFN_PROJECT_NAME/);
    assert.match(r.stdout, /"UEFN_PROJECT_NAME": "MyIsland"/);
    assert.match(r.stdout, /UEFN_DIGEST_DIR/);
    assert.match(r.stdout, /UnrealEditorFortnite\/Saved\/VerseProject\/MyIsland/);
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

  it('fallback paste-to-agent matches the Node brief (uefnproject, JSON, setup.ps1, ask)', () => {
    assert.match(ps1, /\.uefnproject/);
    assert.match(ps1, /not Unreal \.uproject/);
    assert.match(ps1, /STOP\. Ask the human once/);
    assert.match(ps1, /do not look for a separate installer printout/);
    assert.match(ps1, /powershell -NoProfile -ExecutionPolicy Bypass -File "/);
    assert.match(ps1, /client\/setup\.ps1" -ProjectPath/);
    assert.match(ps1, /\.mcp\.json/);
    assert.match(ps1, /\.cursor\/mcp\.json/);
    assert.match(ps1, /claude mcp add/);
    assert.match(ps1, /seat onboard/);
    assert.match(ps1, /client_status/);
    assert.match(ps1, /search_hosted_kb/);
    assert.match(ps1, /open that same project in UEFN/);
    assert.match(ps1, /UEFN_PROJECT_NAME/);
    assert.match(ps1, /UEFN_DIGEST_DIR/);
    assert.match(ps1, /Saved\\VerseProject/);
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
