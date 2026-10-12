#!/usr/bin/env node
// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Apply Epic/Valkyrie in-editor MCP Editor Preferences so they match the
// island `.mcp.json` `uefn-epic` URL.
//
// Target (exported 2026-09-08 from Editor Preferences → Plugins → Model
// Context Protocol):
//
//   [/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]
//   ServerUrlPath=/mcp
//   ServerPortNumber=8010
//   bAutoStartServer=True   (we override the export's False so uefn-epic starts with the editor)
//   bEnableToolSearch=True
//
// File (UEFN, measured UTF-8, no BOM):
//   %LOCALAPPDATA%\UnrealEditorFortnite\Saved\Config\WindowsEditor\
//     EditorPerProjectUserSettings.ini
//
// GConfig: if UnrealEditorFortnite is running it can flush this INI on exit
// and overwrite our write. Setup (`print-mcp-config --write`) applies when
// arming a project. `relaunch_editor.ps1` applies AFTER kill and BEFORE
// start — that is the reliable launch path. Do not treat
// -ModelContextProtocolPort as a substitute; it does not override this INI.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

export const DEFAULT_EPIC_MCP_URL = 'http://127.0.0.1:8010/mcp';
export const DEFAULT_EPIC_MCP_PORT = 8010;
export const DEFAULT_EPIC_MCP_PATH = '/mcp';
export const MCP_SETTINGS_SECTION = '/Script/ModelContextProtocolEngine.ModelContextProtocolSettings';
export const UEFN_EPIC_SERVER = 'uefn-epic';
export const INI_METADATA = ';METADATA=(Diff=true, UseCommands=true)';

const MANAGED_KEYS = [
  'ServerUrlPath',
  'ServerPortNumber',
  'bAutoStartServer',
  'bEnableToolSearch',
];

export function defaultLocalAppData(env = process.env) {
  if (env.UEFN_LOCALAPPDATA) return env.UEFN_LOCALAPPDATA;
  if (env.LOCALAPPDATA) return env.LOCALAPPDATA;
  if (env.USERPROFILE) return join(env.USERPROFILE, 'AppData', 'Local');
  return '';
}

/** Editor Preferences INI that owns the MCP bind. Override with UEFN_EDITOR_MCP_INI. */
export function defaultEditorMcpIniPath(env = process.env) {
  if (env.UEFN_EDITOR_MCP_INI && String(env.UEFN_EDITOR_MCP_INI).trim()) {
    return resolve(String(env.UEFN_EDITOR_MCP_INI).trim());
  }
  const local = defaultLocalAppData(env);
  if (!local) return '';
  return join(
    local,
    'UnrealEditorFortnite',
    'Saved',
    'Config',
    'WindowsEditor',
    'EditorPerProjectUserSettings.ini',
  );
}

export function resolveEpicMcpUrl(epicUrl) {
  const raw = epicUrl == null ? '' : String(epicUrl).trim();
  return raw || DEFAULT_EPIC_MCP_URL;
}

export function epicUrlUsesPort8000(epicUrl) {
  return /:8000(?:\/|$)/.test(resolveEpicMcpUrl(epicUrl));
}

/**
 * Parse the HTTP URL written as uefn-epic. A missing port is 8010, not 80 —
 * http://127.0.0.1/mcp must not bind Epic's trap default.
 */
export function parseEpicMcpUrl(epicUrl) {
  const url = resolveEpicMcpUrl(epicUrl);
  let parsed;
  try {
    parsed = new URL(url);
  } catch (err) {
    throw new Error(`invalid Epic MCP URL ${JSON.stringify(url)}: ${err.message}`);
  }
  const explicitPort = parsed.port !== '';
  const port = explicitPort
    ? Number.parseInt(parsed.port, 10)
    : DEFAULT_EPIC_MCP_PORT;
  if (!Number.isFinite(port) || port < 1 || port > 65535) {
    throw new Error(`invalid Epic MCP port in ${JSON.stringify(url)}`);
  }
  let path = parsed.pathname || '';
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  if (!path || path === '/') path = DEFAULT_EPIC_MCP_PATH;
  return {
    url,
    protocol: parsed.protocol.replace(/:$/, ''),
    host: parsed.hostname,
    port,
    path,
    explicitPort,
  };
}

export function desiredEpicEditorSettings(epicUrl) {
  const parsed = parseEpicMcpUrl(epicUrl);
  return {
    ServerUrlPath: parsed.path,
    ServerPortNumber: String(parsed.port),
    bAutoStartServer: 'True',
    bEnableToolSearch: 'True',
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function epicUrlFromMcpConfig(config) {
  const url = config?.mcpServers?.[UEFN_EPIC_SERVER]?.url;
  if (url == null || !String(url).trim()) return '';
  return String(url).trim();
}

export function epicUrlFromMcpJson(mcpJsonPath, io = {}) {
  const read = io.readFileSync || readFileSync;
  const exists = io.existsSync || existsSync;
  if (!mcpJsonPath || !exists(mcpJsonPath)) return '';
  let json;
  try {
    json = JSON.parse(read(mcpJsonPath, 'utf8'));
  } catch {
    return '';
  }
  return epicUrlFromMcpConfig(json);
}

export function detectNewline(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function decodeIniBuffer(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    return buf.slice(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return buf.slice(3).toString('utf8');
  }
  return buf.toString('utf8');
}

function isSectionHeader(line) {
  return /^\s*\[[^\]]+\]\s*$/.test(line);
}

function sectionNameFromHeader(line) {
  const m = /^\s*\[([^\]]+)\]\s*$/.exec(line);
  return m ? m[1] : '';
}

/**
 * Merge `keys` into `[section]`. Other sections and unknown keys in this
 * section stay. Does not wipe the file.
 */
export function upsertIniSection(text, sectionName, keys) {
  const incoming = keys && typeof keys === 'object' ? keys : {};
  const hadText = text != null && String(text).length > 0;
  const src = hadText ? String(text) : '';
  const nl = hadText ? detectNewline(src) : '\r\n';
  const lines = src.length ? src.split(/\r?\n/) : [];
  // split() keeps a trailing empty line when the file ends in a newline.
  const trailingNewline = src.endsWith('\n');
  if (trailingNewline && lines.length && lines[lines.length - 1] === '') {
    lines.pop();
  }

  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (sectionNameFromHeader(lines[i]) === sectionName) {
      start = i;
      break;
    }
  }

  const keyLines = Object.entries(incoming).map(([k, v]) => `${k}=${v}`);

  if (start < 0) {
    const out = [...lines];
    if (!out.some((l) => l.startsWith(';METADATA='))) {
      if (out.length === 0 || (out.length === 1 && out[0] === '')) {
        out.length = 0;
        out.push(INI_METADATA);
      } else {
        out.unshift(INI_METADATA);
      }
    }
    if (out.length && out[out.length - 1].trim() !== '') out.push('');
    out.push(`[${sectionName}]`, ...keyLines);
    return `${out.join(nl)}${nl}`;
  }

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (isSectionHeader(lines[i])) {
      end = i;
      break;
    }
  }

  const remaining = { ...incoming };
  const rebuilt = [`[${sectionName}]`];
  for (let i = start + 1; i < end; i++) {
    const line = lines[i];
    const m = /^([^;=][^=]*?)=(.*)$/.exec(line);
    if (m) {
      const k = m[1].trim();
      if (Object.prototype.hasOwnProperty.call(remaining, k)) {
        rebuilt.push(`${k}=${remaining[k]}`);
        delete remaining[k];
        continue;
      }
    }
    rebuilt.push(line);
  }
  while (rebuilt.length > 1 && rebuilt[rebuilt.length - 1].trim() === '') {
    rebuilt.pop();
  }
  for (const [k, v] of Object.entries(remaining)) {
    rebuilt.push(`${k}=${v}`);
  }

  const out = [...lines.slice(0, start), ...rebuilt, ...lines.slice(end)];
  return `${out.join(nl)}${nl}`;
}

export function parseIniSection(text, sectionName) {
  const src = text == null ? '' : String(text);
  const lines = src.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (sectionNameFromHeader(lines[i]) === sectionName) {
      start = i;
      break;
    }
  }
  if (start < 0) return {};
  const out = {};
  for (let i = start + 1; i < lines.length; i++) {
    if (isSectionHeader(lines[i])) break;
    const line = lines[i];
    if (!line || line.trim().startsWith(';')) continue;
    const m = /^([^;=][^=]*?)=(.*)$/.exec(line);
    if (!m) continue;
    out[m[1].trim()] = m[2];
  }
  return out;
}

export function settingsMatch(current, desired) {
  if (!isPlainObject(current) || !isPlainObject(desired)) return false;
  for (const k of MANAGED_KEYS) {
    if (String(current[k] ?? '') !== String(desired[k] ?? '')) return false;
  }
  return true;
}

export function readEpicEditorMcpSettings({ iniPath, env = process.env, io = {} } = {}) {
  const exists = io.existsSync || existsSync;
  const read = io.readFileSync || readFileSync;
  const path = iniPath || defaultEditorMcpIniPath(env);
  if (!path) {
    return { ok: false, error: 'no EditorPerProjectUserSettings.ini path (set LOCALAPPDATA or UEFN_EDITOR_MCP_INI)', path: '', settings: {}, exists: false };
  }
  if (!exists(path)) {
    return { ok: true, path, settings: {}, exists: false, text: '' };
  }
  const buf = read(path);
  const text = Buffer.isBuffer(buf) ? decodeIniBuffer(buf) : String(buf);
  const settings = parseIniSection(text, MCP_SETTINGS_SECTION);
  return { ok: true, path, settings, exists: true, text };
}

/**
 * Merge the four MCP Editor Preference keys into the UEFN INI.
 * Unknown keys in the same section are kept. First write backs up to *.bak.
 *
 * @param {object} opts
 * @param {string} [opts.url] Epic HTTP URL (uefn-epic). Falls back to mcp.json then default.
 * @param {string} [opts.mcpJsonPath] Island `.mcp.json` to read uefn-epic.url from.
 * @param {string} [opts.iniPath]
 * @param {boolean} [opts.write=true] false = dry-run / report only
 * @param {boolean} [opts.backup=true]
 */
export function applyEpicEditorMcpSettings(opts = {}) {
  const env = opts.env || process.env;
  const io = opts.io || {};
  const exists = io.existsSync || existsSync;
  const read = io.readFileSync || readFileSync;
  const write = io.writeFileSync || writeFileSync;
  const mkdir = io.mkdirSync || mkdirSync;

  const fromJson = opts.url
    ? ''
    : epicUrlFromMcpJson(opts.mcpJsonPath, { existsSync: exists, readFileSync: read });
  let url;
  try {
    url = resolveEpicMcpUrl(opts.url || fromJson || DEFAULT_EPIC_MCP_URL);
  } catch (err) {
    return { ok: false, error: err.message };
  }

  let desired;
  try {
    desired = desiredEpicEditorSettings(url);
  } catch (err) {
    return { ok: false, error: err.message, url };
  }

  const path = opts.iniPath || defaultEditorMcpIniPath(env);
  if (!path) {
    return { ok: false, error: 'no EditorPerProjectUserSettings.ini path (set LOCALAPPDATA or UEFN_EDITOR_MCP_INI)', url, settings: desired };
  }

  let existingText = '';
  let existed = false;
  if (exists(path)) {
    existed = true;
    const buf = read(path);
    existingText = Buffer.isBuffer(buf) ? decodeIniBuffer(buf) : String(buf);
  }

  const current = parseIniSection(existingText, MCP_SETTINGS_SECTION);
  const nextText = upsertIniSection(existingText, MCP_SETTINGS_SECTION, desired);
  const matched = settingsMatch(current, desired);
  const changed = nextText !== existingText;
  const writeEnabled = opts.write !== false;
  const result = {
    ok: true,
    path,
    url,
    parsed: parseEpicMcpUrl(url),
    settings: desired,
    previous: current,
    matched,
    changed,
    written: false,
    existed,
    backedUp: false,
    portTrap: epicUrlUsesPort8000(url),
    note: epicUrlUsesPort8000(url)
      ? 'Port 8000 is the measured trap (another process often owns it; the editor log still looks healthy). Prefer a free port in uefn-epic / --epic-url.'
      : 'Editor Preferences INI merged to match uefn-epic. -ModelContextProtocolPort on the editor command line does not override this file. If the editor was running, GConfig may flush on exit — relaunch_editor applies this AFTER kill.',
  };

  if (!writeEnabled) {
    result.dryRun = true;
    return result;
  }
  if (!changed && matched) {
    return result;
  }

  try {
    mkdir(dirname(path), { recursive: true });
    if (opts.backup !== false && existed) {
      const bak = `${path}.bak`;
      if (!exists(bak)) {
        write(bak, existingText, 'utf8');
        result.backedUp = true;
        result.bakPath = bak;
      }
    }
    write(path, nextText, 'utf8');
    result.written = true;
    result.changed = true;
    return result;
  } catch (err) {
    return { ...result, ok: false, error: err.message, written: false };
  }
}

export function parseEpicSettingsArgs(argv) {
  const out = {
    apply: false,
    url: '',
    mcpJson: '',
    ini: '',
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--apply') {
      out.apply = true;
    } else if ((a === '--url' || a === '--epic-url') && next) {
      out.url = next;
      i++;
    } else if ((a === '--mcp-json' || a === '--mcp-json-path') && next) {
      out.mcpJson = next;
      i++;
    } else if ((a === '--ini' || a === '--editor-ini') && next) {
      out.ini = next;
      i++;
    } else if (a === '--dry-run' || a === '--no-write') {
      out.dryRun = true;
    }
  }
  return out;
}

export function main(argv = process.argv.slice(2)) {
  const parsed = parseEpicSettingsArgs(argv);
  if (!parsed.apply) {
    process.stderr.write(
      'usage: node src/epic-mcp-settings.js --apply [--url URL] [--mcp-json PATH] [--ini PATH] [--dry-run]\n',
    );
    process.exit(2);
  }
  const result = applyEpicEditorMcpSettings({
    url: parsed.url,
    mcpJsonPath: parsed.mcpJson,
    iniPath: parsed.ini,
    write: !parsed.dryRun,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.ok ? 0 : 1);
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main();
}
