import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_HOSTED_MCP_URL,
  DEFAULT_INSTALL_DIR_WIN,
  DEFAULT_EPIC_MCP_URL,
  UEFN_MCP_SERVER,
  UEFN_EPIC_SERVER,
  parsePrintMcpArgs,
  jsonPath,
  defaultContentRoot,
  defaultVerseRoot,
  projectNameFromPath,
  defaultDigestDir,
  buildMcpServers,
  buildEpicServer,
  formatMcpServersJson,
  mergeMcpServers,
  writeProjectMcpJson,
  enableUeFnProjectToolsets,
  findUeFnProjectFile,
  epicUrlUsesPort8000,
  buildPasteToAgent,
  renderMcpConfigOutput,
  CONNECT_MD,
  ISLAND_CONNECT_MD,
  installConnectPath,
  islandConnectPath,
  buildPasteOneLiner,
  writeConnectFiles,
  renderShortMcpConfigOutput,
  resolveAgents,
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
    const localAppData = 'C:/Users/dev/AppData/Local';
    const config = buildMcpServers({
      indexJs: join(ROOT, 'index.js'),
      projectPath: project,
      localAppData,
    });
    const env = config.mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_PATH, jsonPath(project));
    assert.equal(env.UEFN_CONTENT_ROOT, jsonPath(defaultContentRoot(project)));
    assert.equal(env.UEFN_CONTENT_ROOT, jsonPath(join(project, 'Content')));
    assert.equal(env.UEFN_PROJECT_ROOT, jsonPath(defaultVerseRoot(project)));
    assert.equal(env.UEFN_PROJECT_NAME, 'MyIsland');
    assert.equal(env.UEFN_DIGEST_DIR, defaultDigestDir('MyIsland', localAppData));
    assert.equal(
      env.UEFN_DIGEST_DIR,
      'C:/Users/dev/AppData/Local/UnrealEditorFortnite/Saved/VerseProject/MyIsland',
    );
    assert.equal(config.mcpServers[UEFN_EPIC_SERVER].type, 'http');
    assert.equal(config.mcpServers[UEFN_EPIC_SERVER].url, DEFAULT_EPIC_MCP_URL);
  });

  it('always includes the Epic HTTP peer (not hosted, not port 8000 by default)', () => {
    const config = buildMcpServers({ indexJs: join(ROOT, 'index.js') });
    assert.equal(config.mcpServers[UEFN_MCP_SERVER].command, 'node');
    assert.deepEqual(buildEpicServer(), { type: 'http', url: DEFAULT_EPIC_MCP_URL });
    assert.equal(config.mcpServers[UEFN_EPIC_SERVER].url, 'http://127.0.0.1:8010/mcp');
    assert.equal(epicUrlUsesPort8000(DEFAULT_EPIC_MCP_URL), false);
    assert.equal(epicUrlUsesPort8000('http://127.0.0.1:8000/mcp'), true);
    const custom = buildMcpServers({
      indexJs: join(ROOT, 'index.js'),
      epicUrl: 'http://127.0.0.1:8022/mcp',
    });
    assert.equal(custom.mcpServers[UEFN_EPIC_SERVER].url, 'http://127.0.0.1:8022/mcp');
  });

  it('pins digest env to the island basename, not the first VerseProject sibling', () => {
    const project = join('C:', 'GameDev', 'UEFN', 'Template_CharacterCamerasAndNPCs');
    const env = buildMcpServers({
      indexJs: join(ROOT, 'index.js'),
      projectPath: project,
      localAppData: 'C:\\Users\\dev\\AppData\\Local',
    }).mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_NAME, 'Template_CharacterCamerasAndNPCs');
    assert.equal(
      env.UEFN_DIGEST_DIR,
      'C:/Users/dev/AppData/Local/UnrealEditorFortnite/Saved/VerseProject/Template_CharacterCamerasAndNPCs',
    );
    assert.doesNotMatch(env.UEFN_DIGEST_DIR, /Animations_RinBear_Pack/);
  });

  it('omits project env when the project is unknown', () => {
    const config = buildMcpServers({ indexJs: join(ROOT, 'index.js') });
    const env = config.mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_PATH, undefined);
    assert.equal(env.UEFN_CONTENT_ROOT, undefined);
    assert.equal(env.UEFN_PROJECT_ROOT, undefined);
    assert.equal(env.UEFN_PROJECT_NAME, undefined);
    assert.equal(env.UEFN_DIGEST_DIR, undefined);
    assert.ok(config.mcpServers[UEFN_EPIC_SERVER]);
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
    assert.match(prompt, /ONE stdio server/i);
    assert.match(prompt, /uefn-epic/);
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
    assert.match(prompt, /UEFN_CONTENT_ROOT/);
    assert.match(prompt, /Epic-enforced authored \/ import root/i);
    assert.match(prompt, /not an Epic (requirement|layout)/i);
    assert.match(prompt, /Do not import assets into (the )?Verse/i);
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
    assert.match(prompt, /EditorPerProjectUserSettings\.ini/);
    assert.match(prompt, /codex mcp add uefn-mcp/);
    assert.match(prompt, /mcp_servers\.uefn-mcp/);
    assert.match(prompt, /HOSTED_MCP_URL=/);
  });

  it('paste-to-agent confirms installer --project and still embeds JSON + setup.ps1', () => {
    const project = join('C:', 'GameDev', 'UEFN', 'MyIsland');
    const { prompt, json } = renderMcpConfigOutput({
      indexJs: join(ROOT, 'index.js'),
      repoRoot: ROOT,
      projectPath: project,
      localAppData: 'C:/Users/dev/AppData/Local',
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
    assert.match(json, /UEFN_CONTENT_ROOT/);
    assert.match(json, /Content"/);
    assert.match(json, /UEFN_PROJECT_ROOT/);
    assert.match(json, /UEFN_PROJECT_NAME/);
    assert.match(json, /UEFN_DIGEST_DIR/);
    assert.match(json, /VerseProject\/MyIsland/);
    assert.match(json, /uefn-epic/);
    assert.match(json, /127\.0\.0\.1:8010\/mcp/);
    assert.match(prompt, /UEFN_PROJECT_NAME/);
    assert.match(prompt, /UEFN_CONTENT_ROOT/);
    assert.match(prompt, /UEFN_DIGEST_DIR/);
    assert.match(prompt, /pin local digest discovery/i);
    assert.match(prompt, /Epic-enforced authored \/ import root/i);
    assert.match(prompt, /not an Epic requirement/i);
    assert.match(prompt, /Do not treat Verse as the project root/i);
    assert.match(prompt, /Do not import assets into the Verse folder/i);
  });

  it('paste-to-agent says verify (not hand-author) when setup already wrote .mcp.json', () => {
    const project = join('C:', 'GameDev', 'UEFN', 'MyIsland');
    const { prompt } = renderMcpConfigOutput({
      indexJs: join(ROOT, 'index.js'),
      repoRoot: ROOT,
      projectPath: project,
      wroteMcpJson: true,
      writtenPaths: [
        join(project, '.mcp.json'),
        join(project, '.cursor', 'mcp.json'),
      ],
    });
    assert.match(prompt, /already wrote/i);
    assert.match(prompt, /VERIFY/i);
    assert.match(prompt, /do not hand-author/i);
    assert.doesNotMatch(prompt, /Write the mcpServers JSON at the bottom of this brief/);
  });

  it('parsePrintMcpArgs reads CLI flags', () => {
    const parsed = parsePrintMcpArgs([
      '--index', 'D:\\uefn-mcp\\index.js',
      '--project', 'D:\\isle',
      '--hosted-url', 'https://uefnmcp.com/mcp',
      '--repo', 'D:\\uefn-mcp',
      '--epic-url', 'http://127.0.0.1:8010/mcp',
      '--write',
      '--quiet',
      '--verbose',
      '--editor-ini', 'D:\\tmp\\EditorPerProjectUserSettings.ini',
      '--no-editor-ini',
    ]);
    assert.equal(parsed.index, 'D:\\uefn-mcp\\index.js');
    assert.equal(parsed.project, 'D:\\isle');
    assert.equal(parsed.hostedUrl, 'https://uefnmcp.com/mcp');
    assert.equal(parsed.repo, 'D:\\uefn-mcp');
    assert.equal(parsed.epicUrl, 'http://127.0.0.1:8010/mcp');
    assert.equal(parsed.write, true);
    assert.equal(parsed.quiet, true);
    assert.equal(parsed.verbose, true);
    assert.equal(parsed.editorIni, 'D:\\tmp\\EditorPerProjectUserSettings.ini');
    assert.equal(parsed.noEditorIni, true);
  });

  it('writes CONNECT.md and prints a one-liner (not the full brief) by default', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-mcp-connect-'));
    const r = spawnSync(process.execPath, [
      PRINTER,
      '--index', join(ROOT, 'index.js'),
      '--repo', tmp,
    ], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    const connect = join(tmp, CONNECT_MD);
    assert.ok(existsSync(connect), 'install-root CONNECT.md must be written');
    const brief = readFileSync(connect, 'utf8');
    assert.match(brief, /"mcpServers"/);
    assert.match(brief, /HOSTED_MCP_URL/);
    assert.match(brief, /Do not set HOSTED_MCP_KEY/);
    assert.match(brief, /ONE stdio server/i);
    assert.doesNotMatch(brief, /rewrite as ours/i);
    assert.match(r.stdout, /Wrote /);
    assert.match(r.stdout, /CONNECT\.md/);
    assert.match(r.stdout, /Read .+CONNECT\.md and configure UEFN-MCP according to those instructions\./);
    assert.doesNotMatch(r.stdout, /======== paste-to-agent/);
    assert.doesNotMatch(r.stdout, /======== mcpServers JSON/);
    assert.doesNotMatch(r.stdout, /"mcpServers"/);
    assert.doesNotMatch(r.stdout, /C:\\\\path\\\\to/);
    assert.doesNotMatch(r.stdout, /"HOSTED_MCP_KEY"/);
  });

  it('CLI --quiet writes CONNECT.md and prints nothing', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-mcp-quiet-'));
    const r = spawnSync(process.execPath, [
      PRINTER,
      '--index', join(ROOT, 'index.js'),
      '--repo', tmp,
      '--quiet',
    ], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(tmp, CONNECT_MD)));
    assert.equal(r.stdout, '');
  });

  it('CLI --verbose dumps the full brief after writing CONNECT.md', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-mcp-verbose-'));
    const r = spawnSync(process.execPath, [
      PRINTER,
      '--index', join(ROOT, 'index.js'),
      '--repo', tmp,
      '--verbose',
    ], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(tmp, CONNECT_MD)));
    assert.match(r.stdout, /======== mcpServers JSON/);
    assert.match(r.stdout, /======== paste-to-agent/);
    assert.match(r.stdout, /"mcpServers"/);
    assert.match(r.stdout, /index\.js/);
  });

  it('CLI --project writes island UEFN-MCP-CONNECT.md and keeps env out of stdout', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-mcp-print-'));
    const project = join(tmp, 'MyIsland');
    mkdirSync(join(project, 'Content', 'Verse'), { recursive: true });
    writeFileSync(join(project, 'MyIsland.uefnproject'), '{}');
    const r = spawnSync(process.execPath, [
      PRINTER,
      '--index', join(ROOT, 'index.js'),
      '--repo', tmp,
      '--project', project,
    ], {
      encoding: 'utf8',
      env: { ...process.env, LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Read .+CONNECT\.md and configure UEFN-MCP according to those instructions\./);
    assert.doesNotMatch(r.stdout, /"UEFN_PROJECT_NAME": "MyIsland"/);
    assert.doesNotMatch(r.stdout, /======== paste-to-agent/);
    const brief = readFileSync(join(tmp, CONNECT_MD), 'utf8');
    const island = readFileSync(join(project, ISLAND_CONNECT_MD), 'utf8');
    assert.equal(brief, island);
    assert.match(brief, /UEFN_PROJECT_PATH/);
    assert.match(brief, /UEFN_CONTENT_ROOT/);
    assert.match(brief, /UEFN_PROJECT_ROOT/);
    assert.match(brief, /UEFN_PROJECT_NAME/);
    assert.match(brief, /"UEFN_PROJECT_NAME": "MyIsland"/);
    assert.match(brief, /UEFN_DIGEST_DIR/);
    assert.match(brief, /UnrealEditorFortnite\/Saved\/VerseProject\/MyIsland/);
    assert.match(brief, /Content\/Verse/);
    assert.match(brief, /uefn-epic/);
    assert.match(brief, /127\.0\.0\.1:8010\/mcp/);
  });

  it('CLI exits 1 when index.js is missing', () => {
    const r = spawnSync(process.execPath, [PRINTER, '--index', join(ROOT, 'no-such-index.js')], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /index\.js not found/);
  });

  it('CLI --write requires --project', () => {
    const r = spawnSync(process.execPath, [PRINTER, '--index', join(ROOT, 'index.js'), '--write'], {
      encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--write requires --project/);
  });
});

describe('merge-write island .mcp.json', () => {
  function makeIsland(name = 'MyIsland') {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-mcp-write-'));
    const project = join(tmp, name);
    mkdirSync(join(project, 'Content', 'Verse'), { recursive: true });
    writeFileSync(join(project, `${name}.uefnproject`), JSON.stringify({
      dataSets: { experimental: { pythonExperimental: { bEnablePythonForProject: true } } },
    }, null, 2));
    return { tmp, project };
  }

  it('mergeMcpServers keeps unrelated servers and updates uefn-mcp + uefn-epic', () => {
    const incoming = buildMcpServers({
      indexJs: join(ROOT, 'index.js'),
      projectPath: join('C:', 'GameDev', 'UEFN', 'MyIsland'),
      localAppData: 'C:/Users/dev/AppData/Local',
    });
    const existing = {
      mcpServers: {
        'keep-me': { command: 'npx', args: ['some-other-mcp'] },
        'uefn-mcp': {
          command: 'node',
          args: ['/old/index.js'],
          env: { HOSTED_MCP_URL: 'https://old.example/mcp', UEFN_RELAY_PORT: '8777' },
        },
      },
    };
    const merged = mergeMcpServers(existing, incoming);
    assert.deepEqual(merged.mcpServers['keep-me'], existing.mcpServers['keep-me']);
    assert.equal(merged.mcpServers['uefn-mcp'].args[0], jsonPath(join(ROOT, 'index.js')));
    assert.equal(merged.mcpServers['uefn-mcp'].env.UEFN_CONTENT_ROOT, jsonPath(join('C:', 'GameDev', 'UEFN', 'MyIsland', 'Content')));
    assert.equal(merged.mcpServers['uefn-mcp'].env.UEFN_RELAY_PORT, '8777');
    assert.equal(merged.mcpServers['uefn-epic'].url, DEFAULT_EPIC_MCP_URL);
  });

  it('writeProjectMcpJson merge-writes .mcp.json and .cursor/mcp.json with Content env', () => {
    const { project } = makeIsland('Template_CharacterCamerasAndNPCs');
    writeFileSync(join(project, '.mcp.json'), JSON.stringify({
      mcpServers: {
        extras: { command: 'node', args: ['keep.js'] },
      },
    }, null, 2));
    mkdirSync(join(project, '.cursor'), { recursive: true });
    writeFileSync(join(project, '.cursor', 'mcp.json'), JSON.stringify({
      mcpServers: {
        cursorOnly: { command: 'node', args: ['cursor-only.js'] },
      },
    }, null, 2));

    const result = writeProjectMcpJson({
      projectPath: project,
      indexJs: join(ROOT, 'index.js'),
      localAppData: 'C:/Users/dev/AppData/Local',
    });
    assert.equal(result.written.length, 2);

    const island = JSON.parse(readFileSync(join(project, '.mcp.json'), 'utf8'));
    const cursor = JSON.parse(readFileSync(join(project, '.cursor', 'mcp.json'), 'utf8'));
    const env = island.mcpServers['uefn-mcp'].env;
    assert.equal(env.UEFN_PROJECT_PATH, jsonPath(project));
    assert.equal(env.UEFN_CONTENT_ROOT, jsonPath(join(project, 'Content')));
    assert.equal(env.UEFN_PROJECT_ROOT, jsonPath(join(project, 'Content', 'Verse')));
    assert.equal(env.UEFN_PROJECT_NAME, 'Template_CharacterCamerasAndNPCs');
    assert.match(env.UEFN_DIGEST_DIR, /VerseProject\/Template_CharacterCamerasAndNPCs$/);
    assert.equal(island.mcpServers.extras.args[0], 'keep.js');
    assert.equal(island.mcpServers['uefn-epic'].type, 'http');
    assert.equal(island.mcpServers['uefn-epic'].url, DEFAULT_EPIC_MCP_URL);
    assert.equal(cursor.mcpServers.cursorOnly.args[0], 'cursor-only.js');
    assert.equal(cursor.mcpServers['uefn-mcp'].env.UEFN_CONTENT_ROOT, env.UEFN_CONTENT_ROOT);
    assert.ok(!island.mcpServers.cursorOnly, 'island file must not gain a Cursor-only extra');
    assert.ok(!cursor.mcpServers.extras, 'Cursor file must not gain an island-only extra');
  });

  it('resolveAgents defaults to claude and cursor and drops unknown names', () => {
    assert.deepEqual(resolveAgents(''), ['claude', 'cursor']);
    assert.deepEqual(resolveAgents(null), ['claude', 'cursor']);
    assert.deepEqual(resolveAgents('codex, claude, nope'), ['codex', 'claude']);
  });

  it('--agents cursor writes only .cursor/mcp.json and leaves .mcp.json untouched', () => {
    const { project } = makeIsland('AgentGate');
    writeFileSync(join(project, '.mcp.json'), '{"mcpServers":{"keep":{"command":"echo"}}}\n');
    const result = writeProjectMcpJson({
      projectPath: project,
      indexJs: join(ROOT, 'index.js'),
      writeCursor: true,
      writeClaude: false,
    });
    assert.deepEqual(result.written.map((p) => p.replace(/\\/g, '/')).filter((p) => p.endsWith('.mcp.json') && !p.includes('/.cursor/')), []);
    assert.equal(result.written.length, 1);
    assert.match(result.written[0].replace(/\\/g, '/'), /\.cursor\/mcp\.json$/);
    const island = JSON.parse(readFileSync(join(project, '.mcp.json'), 'utf8'));
    assert.deepEqual(island.mcpServers, { keep: { command: 'echo' } });
    const cursor = JSON.parse(readFileSync(join(project, '.cursor', 'mcp.json'), 'utf8'));
    assert.equal(cursor.mcpServers['uefn-mcp'].command, 'node');
  });

  it('CLI --write merge-writes files, arms toolsets, and tells the agent to verify', () => {
    const { tmp, project } = makeIsland();
    writeFileSync(join(project, '.mcp.json'), JSON.stringify({
      mcpServers: { leftover: { command: 'echo' } },
    }));
    const editorIni = join(tmp, 'EditorPerProjectUserSettings.ini');
    const r = spawnSync(process.execPath, [
      PRINTER,
      '--index', join(ROOT, 'index.js'),
      '--repo', tmp,
      '--project', project,
      '--write',
      '--editor-ini', editorIni,
    ], {
      encoding: 'utf8',
      env: { ...process.env, LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /\.mcp\.json/);
    assert.match(r.stdout, /Wrote /);
    assert.match(r.stdout, /\.mcp\.json/);
    assert.match(r.stdout, /CONNECT\.md/);
    assert.match(r.stdout, /UEFN-MCP-CONNECT\.md/);
    assert.match(r.stdout, /Read .+CONNECT\.md and configure UEFN-MCP according to those instructions\./);
    assert.doesNotMatch(r.stdout, /======== paste-to-agent/);
    const brief = readFileSync(join(tmp, CONNECT_MD), 'utf8');
    assert.match(brief, /already wrote/i);
    assert.match(brief, /VERIFY/i);
    assert.match(brief, /do not hand-author/i);
    const written = JSON.parse(readFileSync(join(project, '.mcp.json'), 'utf8'));
    assert.equal(written.mcpServers.leftover.command, 'echo');
    assert.equal(written.mcpServers['uefn-mcp'].env.UEFN_CONTENT_ROOT, jsonPath(join(project, 'Content')));
    assert.ok(existsSync(join(project, '.cursor', 'mcp.json')));
    assert.ok(existsSync(join(project, ISLAND_CONNECT_MD)));
    const projFile = findUeFnProjectFile(project);
    const armed = JSON.parse(readFileSync(projFile, 'utf8'));
    assert.equal(armed.dataSets.experimental.toolsets.bEnableToolsetsForProject, true);
    assert.equal(armed.dataSets.experimental.pythonExperimental.bEnablePythonForProject, true);
    assert.match(r.stderr, /EditorPerProjectUserSettings\.ini/);
    assert.ok(existsSync(editorIni));
    assert.match(readFileSync(editorIni, 'utf8'), /ServerPortNumber=8010/);
    assert.match(readFileSync(editorIni, 'utf8'), /ServerUrlPath=\/mcp/);
  });

  it('writeConnectFiles writes install-root CONNECT.md and island copy', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'uefn-mcp-connect-fn-'));
    const project = join(tmp, 'Isle');
    mkdirSync(project, { recursive: true });
    const written = writeConnectFiles({
      repoRoot: tmp,
      projectPath: project,
      prompt: 'Finish wiring uefn-mcp.\n',
    });
    assert.deepEqual(written, [installConnectPath(tmp), islandConnectPath(project)]);
    assert.equal(readFileSync(join(tmp, CONNECT_MD), 'utf8'), 'Finish wiring uefn-mcp.\n');
    assert.equal(readFileSync(join(project, ISLAND_CONNECT_MD), 'utf8'), 'Finish wiring uefn-mcp.\n');
    const { shortText, oneLiner } = renderShortMcpConfigOutput({
      connectFiles: written,
      mcpJsonPaths: [join(project, '.mcp.json')],
    });
    assert.match(shortText, /\.mcp\.json/);
    assert.match(shortText, /CONNECT\.md/);
    assert.equal(oneLiner, buildPasteOneLiner(written[0]));
    assert.match(oneLiner, /Read .+CONNECT\.md and configure UEFN-MCP according to those instructions\./);
    assert.doesNotMatch(shortText, /======== paste-to-agent/);
  });

  it('enableUeFnProjectToolsets is idempotent and preserves other keys', () => {
    const { project } = makeIsland();
    const projFile = findUeFnProjectFile(project);
    const first = enableUeFnProjectToolsets(projFile);
    const second = enableUeFnProjectToolsets(projFile);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    const json = JSON.parse(readFileSync(projFile, 'utf8'));
    assert.equal(json.dataSets.experimental.toolsets.bEnableToolsetsForProject, true);
    assert.equal(json.dataSets.experimental.pythonExperimental.bEnablePythonForProject, true);
    assert.ok(existsSync(`${projFile}.bak`));
  });

  it('enableUeFnProjectToolsets accepts a BOM-prefixed .uefnproject (Windows PowerShell 5.1 output)', () => {
    const { project } = makeIsland();
    const projFile = findUeFnProjectFile(project);
    writeFileSync(projFile, `﻿${readFileSync(projFile, 'utf8')}`, 'utf8');
    const res = enableUeFnProjectToolsets(projFile);
    assert.equal(res.ok, true, res.reason);
    const out = readFileSync(projFile, 'utf8');
    assert.notEqual(out.charCodeAt(0), 0xfeff);
    assert.equal(JSON.parse(out).dataSets.experimental.toolsets.bEnableToolsetsForProject, true);
  });

  it('setup.ps1 writes the .uefnproject without a BOM and bypasses the npm.ps1 shim', () => {
    const setup = readFileSync(join(ROOT, 'client', 'setup.ps1'), 'utf8');
    assert.doesNotMatch(setup, /Set-Content -LiteralPath \$projFile\.FullName -Encoding UTF8/);
    assert.match(setup, /UTF8Encoding \$false/);
    assert.match(setup, /& npm\.cmd install/);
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

  it('allows plain Git for public installs and retains authenticated gh as an option', () => {
    assert.match(ps1, /gh repo clone/);
    assert.match(ps1, /git fetch origin/);
    assert.match(ps1, /gh repo sync \./);
    assert.match(ps1, /gh auth status/);
    assert.match(ps1, /gh auth login/);
    assert.match(ps1, /public default repository does not require a GitHub login/);
    assert.doesNotMatch(ps1, /BizaNator\/uefn-mcp is a private GitHub repo/i);
    assert.match(ps1, /Remove-PartialCheckout/);
    assert.match(ps1, /Test-GitCanFetch/);
    assert.match(ps1, /does not leave a[\s\S]*partial install dir|removed incomplete checkout/);
    assert.doesNotMatch(ps1, /gh repo sync \$Dir/);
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
    assert.match(ps1, /--write/);
    assert.match(ps1, /EpicMcpUrl/);
    assert.match(ps1, /uefn-epic/);
    assert.match(ps1, /VerbosePaste/);
    assert.match(ps1, /CONNECT\.md/);
    assert.match(ps1, /UEFN-MCP-CONNECT\.md/);
    assert.match(ps1, /configure UEFN-MCP according to those instructions/);
    assert.match(ps1, /--verbose/);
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
    assert.match(ps1, /UEFN_CONTENT_ROOT/);
    assert.match(ps1, /UEFN_DIGEST_DIR/);
    assert.match(ps1, /Saved\\VerseProject/);
    assert.match(ps1, /uefn-epic/);
    assert.match(ps1, /8010\/mcp/);
    assert.match(ps1, /EditorPerProjectUserSettings/);
    assert.match(ps1, /do not hand-author/);
    assert.match(ps1, /Epic-enforced authored \/ import root/);
    assert.match(ps1, /not an Epic requirement/);
    assert.match(ps1, /Do not import assets into the Verse folder/);
    assert.match(ps1, /-Agents/);
    assert.match(ps1, /Get-DefaultAgentList/);
    assert.match(ps1, /codex mcp add uefn-mcp/);
    assert.match(ps1, /--env/);
    assert.match(ps1, /HOSTED_MCP_URL=/);
    assert.match(ps1, /UEFN_PROJECT_PATH=/);
    assert.match(ps1, /'--'/);
    assert.match(ps1, /merge-codex-mcp\.mjs/);
    assert.match(ps1, /\[mcp_servers\.uefn-mcp\]/);
    assert.match(ps1, /Do not remove other entries/);
  });

  it('does not tell testers to add a remote uefnmcp.com mcpServers entry', () => {
    assert.match(ps1, /Do not add a second mcpServers remote entry/);
  });
});

describe('setup.ps1 project-arm contract', () => {
  const setup = readFileSync(join(ROOT, 'client', 'setup.ps1'), 'utf8');

  it('merge-writes island .mcp.json and enables Epic toolsets', () => {
    assert.match(setup, /print-mcp-config\.mjs/);
    assert.match(setup, /--write/);
    assert.match(setup, /--quiet/);
    assert.match(setup, /bEnableToolsetsForProject/);
    assert.match(setup, /UEFN_CONTENT_ROOT/);
    assert.match(setup, /uefn-epic/);
    assert.match(setup, /EpicMcpUrl/);
    assert.match(setup, /8010\/mcp/);
    assert.match(setup, /\.cursor\\mcp\.json/);
    assert.match(setup, /Epic-enforced authored \/ import root/);
    assert.match(setup, /do not import assets into Verse/i);
    assert.match(setup, /Does not register ONSTART/);
    assert.doesNotMatch(setup, /schtasks[^\n]*ONSTART/);
    assert.match(setup, /EditorPerProjectUserSettings/);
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
      assert.match(text, /CONNECT\.md/);
      assert.match(text, /public repository/);
      assert.doesNotMatch(text, /gh auth login/);
    }
    assert.match(setup, /The site serves this repo's/);
    const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
    for (const text of [readme, setup, skill, agents]) {
      assert.match(text, /UEFN_CONTENT_ROOT/);
      assert.match(text, /Epic-enforced authored \/ import root/i);
      assert.match(text, /not an Epic requirement/i);
      assert.match(text, /[Dd]o not import assets into/i);
    }
    assert.match(agents, /Never treat the island root/);
    assert.match(agents, /[Dd]o not treat Verse as/i);
    assert.match(agents, /do not hand-author/i);
    assert.match(agents, /CONNECT\.md/);
    assert.match(agents, /uefn-epic/);
    assert.match(readme, /uefn-epic/);
    assert.match(skill, /do not hand-author|VERIFY those files/i);
    const installHeading = readme.indexOf('## Installation');
    const cloneByHand = readme.indexOf('cd C:/GameDev/tools/uefn-mcp');
    const rawGithub = readme.indexOf('raw.githubusercontent.com');
    assert.ok(installHeading >= 0);
    assert.ok(cloneByHand < 0, 'README should not lead testers to clone a hardcoded tools path');
    assert.ok(rawGithub < 0, 'raw.githubusercontent.com is private and must not be the documented fetch path');
  });
});
