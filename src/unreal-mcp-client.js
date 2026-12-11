// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Relay client for Epic's Unreal Engine editor MCP (the "Unreal MCP" plugin,
// identifier ModelContextProtocol, UE 5.8+ Experimental). Separate from the
// UEFN relay (call_epic_mcp) so one machine can run both editors.
//
// Epic reference (primary source):
//   https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-mcp-in-unreal-editor
//   - Enable "Unreal MCP" + "All Toolsets" in Edit > Plugins (Toolset Registry auto-enables), restart.
//   - Editor Preferences > General > Model Context Protocol: Auto Start Server (default false),
//     Server Port Number (default 8000), Server URL Path (default /mcp), Enable Tool Search (default true).
//   - Console: ModelContextProtocol.StartServer [port], .StopServer, .RefreshTools,
//     .GenerateClientConfig <Client|All> (writes .mcp.json with an "unreal-mcp" http entry).
//   - Flags: -ModelContextProtocolStartServer, -ModelContextProtocolPort=N.
//   - serverInfo.name is always "unreal-mcp"; binds 127.0.0.1, no auth, not for remote use.
//
// uefn-mcp default: http://127.0.0.1:8011/mcp. Epic's 8000 is avoided (often taken)
// and 8010 belongs to the UEFN relay. Same loopback-only guard and wire handling
// as EpicMcpClient.

import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { EpicMcpClient, assertLoopbackEpicMcpUrl } from './epic-mcp-client.js';
import {
  MCP_SETTINGS_SECTION,
  applyEpicEditorMcpSettings,
  decodeIniBuffer,
  parseIniSection,
} from './epic-mcp-settings.js';

export const DEFAULT_UNREAL_MCP_PORT = 8011;
export const DEFAULT_UNREAL_MCP_PATH = '/mcp';
export const DEFAULT_UNREAL_MCP_URL = `http://127.0.0.1:${DEFAULT_UNREAL_MCP_PORT}${DEFAULT_UNREAL_MCP_PATH}`;
export const EPIC_UNREAL_DEFAULT_PORT = 8000;
export const UNREAL_MCP_SERVER = 'unreal-mcp';
export const UNREAL_MCP_DOCS = 'https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-mcp-in-unreal-editor';

/** UE project dir (folder holding the .uproject). Accepts a .uproject path too. */
export function unrealProjectDir(raw) {
  const p = String(raw || '').trim();
  if (!p) return '';
  return /\.uproject$/i.test(p) ? p.replace(/[\\/][^\\/]+$/, '') : p;
}

/** Per-project Editor Preferences INI for a UE project (Saved/Config/<Platform>Editor). */
export function unrealEditorIniCandidates(projectDir) {
  const dir = unrealProjectDir(projectDir);
  if (!dir) return [];
  return ['WindowsEditor', 'MacEditor', 'LinuxEditor'].map((p) => join(dir, 'Saved', 'Config', p, 'EditorPerProjectUserSettings.ini'));
}

function readText(path, io) {
  const buf = (io.readFileSync || readFileSync)(path);
  return Buffer.isBuffer(buf) ? decodeIniBuffer(buf) : String(buf);
}

/** MCP section from the UE project INI, any section whose name ends in ModelContextProtocolSettings. */
export function unrealSettingsFromIni(text) {
  const exact = parseIniSection(text, MCP_SETTINGS_SECTION);
  if (Object.keys(exact).length) return exact;
  const m = /^\s*\[([^\]]*ModelContextProtocolSettings)\]\s*$/m.exec(String(text || ''));
  return m ? parseIniSection(text, m[1]) : {};
}

/**
 * URL from a UE project: .mcp.json "unreal-mcp" (written by GenerateClientConfig
 * or setup) > Editor Preferences INI port/path (missing port = Epic's 8000).
 * Returns '' when the project has neither.
 */
export function unrealUrlFromProject(projectDir, io = {}) {
  const exists = io.existsSync || existsSync;
  const dir = unrealProjectDir(projectDir);
  if (!dir) return '';
  const mcpJson = join(dir, '.mcp.json');
  if (exists(mcpJson)) {
    try {
      const url = JSON.parse(readText(mcpJson, io))?.mcpServers?.[UNREAL_MCP_SERVER]?.url;
      if (url && String(url).trim()) return String(url).trim();
    } catch { /* fall through */ }
  }
  for (const ini of unrealEditorIniCandidates(dir)) {
    if (!exists(ini)) continue;
    const s = unrealSettingsFromIni(readText(ini, io));
    if (!Object.keys(s).length) continue;
    const port = Number.parseInt(s.ServerPortNumber, 10) || EPIC_UNREAL_DEFAULT_PORT;
    let path = String(s.ServerUrlPath || DEFAULT_UNREAL_MCP_PATH).trim() || DEFAULT_UNREAL_MCP_PATH;
    if (!path.startsWith('/')) path = `/${path}`;
    return `http://127.0.0.1:${port}${path}`;
  }
  return '';
}

/** explicit > UEFN_UNREAL_MCP_URL > UEFN_UNREAL_PROJECT_PATH project settings > 8011 default. */
export function defaultUnrealMcpUrl(explicit, env = process.env, io = {}) {
  if (explicit && String(explicit).trim()) return String(explicit).trim();
  if (env.UEFN_UNREAL_MCP_URL && String(env.UEFN_UNREAL_MCP_URL).trim()) return String(env.UEFN_UNREAL_MCP_URL).trim();
  if (env.UEFN_UNREAL_PROJECT_PATH) {
    try {
      const fromProject = unrealUrlFromProject(env.UEFN_UNREAL_PROJECT_PATH, io);
      if (fromProject) return fromProject;
    } catch { /* default */ }
  }
  return DEFAULT_UNREAL_MCP_URL;
}

export function assertLoopbackUnrealMcpUrl(raw) {
  try {
    return assertLoopbackEpicMcpUrl(raw);
  } catch (err) {
    throw new Error(err.message.replace(/^Epic MCP URL/, 'Unreal MCP URL'));
  }
}

export function resolveUnrealClientUrl(explicit, env = process.env) {
  return assertLoopbackUnrealMcpUrl(defaultUnrealMcpUrl(explicit, env));
}

/** Connection failure: say how to turn Unreal's server on, with this URL's port/path. */
export function unrealUnreachableMessage(url, why) {
  let port = String(DEFAULT_UNREAL_MCP_PORT);
  let path = DEFAULT_UNREAL_MCP_PATH;
  try {
    const u = new URL(url);
    if (u.port) port = u.port;
    if (u.pathname && u.pathname !== '/') path = u.pathname;
  } catch { /* defaults */ }
  return `Cannot reach Unreal MCP ${url} (${why}) — is Unreal Editor (5.8+) open with the Unreal MCP server started? `
    + 'Enable the "Unreal MCP" and "All Toolsets" plugins (Edit > Plugins; Toolset Registry enables automatically) and restart the editor, '
    + `then Editor Preferences > General > Model Context Protocol: Auto Start Server on, Server Port Number ${port}, Server URL Path ${path} `
    + `(Epic's default port is 8000; uefn-mcp uses ${DEFAULT_UNREAL_MCP_PORT} so it does not collide with UEFN on 8010), `
    + `or run the console command \`ModelContextProtocol.StartServer ${port}\`, `
    + `or launch with \`-ModelContextProtocolStartServer -ModelContextProtocolPort=${port}\`. `
    + 'Point uefn-mcp at it with UEFN_UNREAL_MCP_URL or UEFN_UNREAL_PROJECT_PATH (reads .mcp.json unreal-mcp / Editor Preferences). '
    + `Docs: ${UNREAL_MCP_DOCS} · get_skill('epic-unreal-mcp').`;
}

export class UnrealMcpClient extends EpicMcpClient {
  get editorRuntimeEngine() { return 'unreal'; }

  resolveUrl(explicit, env) {
    return resolveUnrealClientUrl(explicit, env);
  }

  unreachableMessage(url, why) {
    return unrealUnreachableMessage(url, why);
  }
}

/**
 * Opt-in: point one UE project at the relay URL. Merges .mcp.json "unreal-mcp"
 * and the Editor Preferences MCP keys (auto start, port, path). Only runs when a
 * caller passes a project; nothing scans for UE projects.
 */
export function configureUnrealProject({ projectDir, url = DEFAULT_UNREAL_MCP_URL, write = true, io = {} } = {}) {
  const dir = unrealProjectDir(projectDir);
  if (!dir) return { ok: false, error: 'projectDir is required' };
  const exists = io.existsSync || existsSync;
  const writeFile = io.writeFileSync || writeFileSync;
  let target;
  try {
    target = assertLoopbackUnrealMcpUrl(url);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (!exists(dir)) return { ok: false, error: `UE project folder not found: ${dir}` };
  const mcpJson = join(dir, '.mcp.json');
  let cfg = {};
  if (exists(mcpJson)) {
    try { cfg = JSON.parse(readText(mcpJson, io)) || {}; } catch (err) {
      return { ok: false, error: `cannot parse ${mcpJson}: ${err.message}` };
    }
  }
  cfg.mcpServers = cfg.mcpServers && typeof cfg.mcpServers === 'object' ? cfg.mcpServers : {};
  cfg.mcpServers[UNREAL_MCP_SERVER] = { type: 'http', url: target };
  const iniPath = unrealEditorIniCandidates(dir)[0];
  const ini = applyEpicEditorMcpSettings({ url: target, iniPath, write, io });
  if (write) writeFile(mcpJson, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
  return {
    ok: ini.ok !== false,
    url: target,
    mcpJson,
    iniPath,
    ini: { written: ini.written, changed: ini.changed, error: ini.error },
    launchFlags: `-ModelContextProtocolStartServer -ModelContextProtocolPort=${new URL(target).port || 80}`,
    dryRun: !write,
  };
}
