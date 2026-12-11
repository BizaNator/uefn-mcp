#!/usr/bin/env node
// Merge-write [mcp_servers.uefn-mcp] into a Codex config.toml.
//
// Codex CLI (stdio): codex mcp add <name> --env KEY=VALUE -- <command> [args...]
// Codex CLI (HTTP):  codex mcp add <name> --url <url>
// When `codex mcp add` is missing or its flags do not fit, install.ps1 calls
// this script. Other tables and other mcp_servers entries are left in place.
//
//   node scripts/merge-codex-mcp.mjs --index <index.js> --hosted-url <url> [--project <path>] [--config <file>]

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { homedir } from 'os';
import { fileURLToPath } from 'url';

export const CODEX_SERVER_NAME = 'uefn-mcp';

export function slashPath(p) {
  return String(p).replace(/\\/g, '/');
}

export function tomlBasicString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function tomlStringArray(values) {
  return `[${values.map((v) => tomlBasicString(v)).join(', ')}]`;
}

/** argv after `codex`, matching current `codex mcp add` (env pairs, then -- command). */
export function buildCodexMcpAddArgs({
  name = CODEX_SERVER_NAME,
  indexJs,
  hostedUrl,
  projectPath = '',
} = {}) {
  if (!indexJs || !String(indexJs).trim()) throw new Error('index.js path is required');
  if (!hostedUrl || !String(hostedUrl).trim()) throw new Error('HOSTED_MCP_URL is required');
  const args = ['mcp', 'add', name, '--env', 'UEFN_MCP_TOOLSETS=all', '--env', `HOSTED_MCP_URL=${hostedUrl}`];
  if (projectPath && String(projectPath).trim()) {
    args.push('--env', `UEFN_PROJECT_PATH=${slashPath(projectPath)}`);
  }
  args.push('--', 'node', slashPath(indexJs));
  return args;
}

function tableHeaderName(line) {
  const m = String(line).match(/^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/);
  return m ? m[1].trim() : null;
}

function assignmentKey(line) {
  const m = String(line).match(/^\s*([A-Za-z0-9_.-]+)\s*=/);
  return m ? m[1] : null;
}

function splitToml(text) {
  const normalized = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const newline = normalized.includes('\r\n') ? '\r\n' : '\n';
  const lines = normalized.split(/\r?\n/);
  const trailingNewline = normalized.endsWith('\n');
  // Drop the empty token produced by a trailing newline so we do not invent a blank section.
  if (trailingNewline && lines.length && lines[lines.length - 1] === '') lines.pop();
  const sections = [];
  let current = { name: null, lines: [] };
  for (const line of lines) {
    if (/^\s*\[\[[^\]]+\]\]/.test(line)) {
      throw new Error('config.toml array-of-tables is not merged automatically');
    }
    const name = tableHeaderName(line);
    if (name != null) {
      sections.push(current);
      current = { name, lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);
  return { sections, newline, trailingNewline: true };
}

function renderSections(sections, newline) {
  const chunks = [];
  for (const section of sections) {
    if (section.name == null) {
      if (section.lines.length) chunks.push(section.lines.join(newline));
      continue;
    }
    const body = section.lines.join(newline);
    chunks.push(body ? `[${section.name}]${newline}${body}` : `[${section.name}]`);
  }
  const text = chunks.filter((c) => c !== '').join(newline + newline);
  return text.endsWith('\n') ? text : `${text}${newline}`;
}

function upsertKey(lines, key, literal) {
  let found = false;
  const out = lines.map((line) => {
    if (assignmentKey(line) === key) {
      found = true;
      return `${key} = ${literal}`;
    }
    return line;
  });
  if (!found) out.push(`${key} = ${literal}`);
  return out;
}

function serverTableLines(existingLines, { indexJs }) {
  let lines = existingLines.filter((line) => {
    const key = assignmentKey(line);
    return !(key && key.startsWith('env.'));
  });
  lines = upsertKey(lines, 'command', tomlBasicString('node'));
  lines = upsertKey(lines, 'args', tomlStringArray([slashPath(indexJs)]));
  return lines;
}

function envTableLines(existingLines, { hostedUrl, projectPath }) {
  let lines = upsertKey(existingLines, 'HOSTED_MCP_URL', tomlBasicString(hostedUrl));
  lines = upsertKey(lines, 'UEFN_MCP_TOOLSETS', tomlBasicString('all'));
  if (projectPath && String(projectPath).trim()) {
    lines = upsertKey(lines, 'UEFN_PROJECT_PATH', tomlBasicString(slashPath(projectPath)));
  }
  return lines;
}

/**
 * Merge the uefn-mcp stdio server into a Codex config.toml string.
 * Other tables stay. Extra keys on this server (timeouts, enabled) stay.
 * Extra env keys stay. UEFN_PROJECT_PATH is written only when projectPath is set.
 */
export function mergeCodexConfigToml(existing, {
  indexJs,
  hostedUrl,
  projectPath = '',
  serverName = CODEX_SERVER_NAME,
} = {}) {
  if (!indexJs || !String(indexJs).trim()) throw new Error('index.js path is required');
  if (!hostedUrl || !String(hostedUrl).trim()) throw new Error('HOSTED_MCP_URL is required');
  const serverTable = `mcp_servers.${serverName}`;
  const envTable = `${serverTable}.env`;
  const { sections, newline } = splitToml(existing || '');
  let server = sections.find((s) => s.name === serverTable);
  if (!server) {
    server = { name: serverTable, lines: [] };
    sections.push(server);
  }
  server.lines = serverTableLines(server.lines, { indexJs });
  let env = sections.find((s) => s.name === envTable);
  if (!env) {
    env = { name: envTable, lines: [] };
    const serverIdx = sections.indexOf(server);
    sections.splice(serverIdx + 1, 0, env);
  }
  env.lines = envTableLines(env.lines, { hostedUrl, projectPath });
  return renderSections(sections, newline);
}

export function defaultCodexConfigPath(env = process.env) {
  const root = env.CODEX_HOME
    || (env.USERPROFILE ? join(env.USERPROFILE, '.codex') : '')
    || (env.HOME ? join(env.HOME, '.codex') : join(homedir(), '.codex'));
  return join(root, 'config.toml');
}

export function parseMergeCodexArgs(argv) {
  const out = { index: '', hostedUrl: '', project: '', config: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--index' && next) { out.index = next; i++; }
    else if ((a === '--hosted-url' || a === '--hosted-mcp-url') && next) { out.hostedUrl = next; i++; }
    else if (a === '--project' && next) { out.project = next; i++; }
    else if (a === '--config' && next) { out.config = next; i++; }
  }
  return out;
}

export function mergeCodexConfigFile({
  configPath,
  indexJs,
  hostedUrl,
  projectPath = '',
} = {}) {
  const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
  const next = mergeCodexConfigToml(existing, { indexJs, hostedUrl, projectPath });
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, next, 'utf8');
  return { path: configPath, toml: next };
}

export function main(argv = process.argv.slice(2)) {
  const parsed = parseMergeCodexArgs(argv);
  if (!parsed.index || !parsed.hostedUrl) {
    console.error('usage: merge-codex-mcp.mjs --index <index.js> --hosted-url <url> [--project <path>] [--config <file>]');
    process.exit(1);
  }
  const configPath = parsed.config || defaultCodexConfigPath();
  const result = mergeCodexConfigFile({
    configPath,
    indexJs: parsed.index,
    hostedUrl: parsed.hostedUrl,
    projectPath: parsed.project,
  });
  process.stdout.write(`Wrote ${result.path}\n`);
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
