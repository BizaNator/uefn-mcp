#!/usr/bin/env node
// Print the one-stdio mcpServers JSON + a short paste-to-agent prompt.
// Used by install.ps1 after bootstrap so testers get a real index.js path.
//
//   node scripts/print-mcp-config.mjs
//   node scripts/print-mcp-config.mjs --index C:\Users\dev\AppData\Local\uefn-mcp\index.js
//   node scripts/print-mcp-config.mjs --index <abs> --project <abs> --hosted-url https://uefnmcp.com/mcp

import { existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

export const DEFAULT_HOSTED_MCP_URL = 'https://uefnmcp.com/mcp';
export const DEFAULT_INSTALL_DIR_WIN = '%LOCALAPPDATA%\\uefn-mcp';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

export function parsePrintMcpArgs(argv) {
  const out = {
    index: '',
    project: '',
    hostedUrl: DEFAULT_HOSTED_MCP_URL,
    repo: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--index' && next) {
      out.index = next;
      i++;
    } else if (a === '--project' && next) {
      out.project = next;
      i++;
    } else if (a === '--hosted-url' && next) {
      out.hostedUrl = next;
      i++;
    } else if (a === '--repo' && next) {
      out.repo = next;
      i++;
    }
  }
  return out;
}

/** Absolute path with forward slashes — valid JSON and valid on Windows node. */
export function jsonPath(p) {
  return resolve(p).replace(/\\/g, '/');
}

export function defaultVerseRoot(projectPath) {
  return join(resolve(projectPath), 'Content', 'Verse');
}

export function buildMcpServers({
  indexJs,
  projectPath = '',
  hostedUrl = DEFAULT_HOSTED_MCP_URL,
} = {}) {
  if (!indexJs || !String(indexJs).trim()) {
    throw new Error('index.js path is required');
  }
  const env = { HOSTED_MCP_URL: hostedUrl || DEFAULT_HOSTED_MCP_URL };
  if (projectPath && String(projectPath).trim()) {
    env.UEFN_PROJECT_PATH = jsonPath(projectPath);
    env.UEFN_PROJECT_ROOT = jsonPath(defaultVerseRoot(projectPath));
  }
  return {
    mcpServers: {
      'uefn-mcp': {
        command: 'node',
        args: [jsonPath(indexJs)],
        env,
      },
    },
  };
}

export function formatMcpServersJson(config) {
  return JSON.stringify(config, null, 2);
}

export function buildPasteToAgent({
  indexJs,
  projectPath = '',
  hostedUrl = DEFAULT_HOSTED_MCP_URL,
  repoRoot = '',
  json = '',
} = {}) {
  const index = jsonPath(indexJs);
  const repo = repoRoot ? jsonPath(repoRoot) : jsonPath(dirname(indexJs));
  const setup = `${repo}/client/setup.ps1`.replace(/\\/g, '/');
  const projectLine = projectPath
    ? `UEFN project (from the installer): ${jsonPath(projectPath)}`
    : 'UEFN project path is not set yet — ask me for the folder that contains the .uefnproject.';
  const setupCmd = projectPath
    ? `powershell -NoProfile -ExecutionPolicy Bypass -File "${setup}" -ProjectPath "${jsonPath(projectPath)}"`
    : `powershell -NoProfile -ExecutionPolicy Bypass -File "${setup}" -ProjectPath <UEFN project root>`;

  return [
    'I just installed the uefn-mcp stdio server on this Windows UEFN workstation.',
    '',
    `Checkout: ${repo}`,
    `Stdio entry: ${index}`,
    projectLine,
    '',
    'Please finish wiring:',
    '1. Add the mcpServers JSON below to Cursor/Claude — ONE stdio server only.',
    '   Do NOT add a second remote server for https://uefnmcp.com/mcp.',
    `2. HOSTED_MCP_URL is ${hostedUrl || DEFAULT_HOSTED_MCP_URL}. First hosted call opens the system browser (OAuth). Do not set HOSTED_MCP_KEY unless this is CI.`,
    '3. If UEFN_PROJECT_PATH is missing, set it to my project root and UEFN_PROJECT_ROOT to Content/Verse (or Plugins/<Plugin>/Content/Verse).',
    '4. To arm the in-editor relay + CU bridge, run:',
    `   ${setupCmd}`,
    '5. Verify with the client_status tool (or npm run doctor -- -ProjectPath <project>).',
    '',
    json,
  ].join('\n');
}

export function renderMcpConfigOutput(opts) {
  const config = buildMcpServers(opts);
  const json = formatMcpServersJson(config);
  const prompt = buildPasteToAgent({ ...opts, json });
  const lines = [
    '======== mcpServers JSON (one stdio server — paste into Cursor / Claude) ========',
    json,
    '======== paste-to-agent (copy into Cursor / Claude) ========',
    prompt,
    '======== end ========',
  ];
  return { config, json, prompt, text: lines.join('\n') };
}

function main(argv = process.argv.slice(2)) {
  const parsed = parsePrintMcpArgs(argv);
  const repoRoot = parsed.repo ? resolve(parsed.repo) : REPO_ROOT;
  const indexJs = parsed.index
    ? resolve(parsed.index)
    : join(repoRoot, 'index.js');
  const projectPath = parsed.project ? resolve(parsed.project) : '';
  if (!existsSync(indexJs)) {
    console.error(`index.js not found: ${indexJs}`);
    process.exit(1);
  }
  const { text } = renderMcpConfigOutput({
    indexJs,
    projectPath,
    hostedUrl: parsed.hostedUrl || DEFAULT_HOSTED_MCP_URL,
    repoRoot,
  });
  process.stdout.write(`${text}\n`);
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main();
}
