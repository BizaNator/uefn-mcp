#!/usr/bin/env node
// Print the one-stdio mcpServers JSON + a self-contained paste-to-agent brief.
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

/** Slash-normalize without resolve() — safe for Windows LocalAppData on any host. */
export function jsonEnvPath(p) {
  return String(p).replace(/\\/g, '/').replace(/\/+$/, '');
}

export function defaultVerseRoot(projectPath) {
  return join(resolve(projectPath), 'Content', 'Verse');
}

/** Island folder basename — matches VerseProject/<name> and digest discovery. */
export function projectNameFromPath(projectPath) {
  if (!projectPath || !String(projectPath).trim()) return '';
  const segs = String(projectPath).replace(/[\/\\]+$/, '').split(/[\/\\]+/).filter(Boolean);
  return segs[segs.length - 1] || '';
}

export function defaultLocalAppData(env = process.env) {
  if (env.LOCALAPPDATA) return env.LOCALAPPDATA;
  if (env.USERPROFILE) return join(env.USERPROFILE, 'AppData', 'Local');
  return '';
}

/**
 * Conventional UEFN digest root for one island:
 *   %LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/<name>
 * Override UEFN_DIGEST_DIR when the editor uses a custom LocalAppData.
 */
export function defaultDigestDir(projectName, localAppData = defaultLocalAppData()) {
  if (!projectName || !localAppData) return '';
  return `${jsonEnvPath(localAppData)}/UnrealEditorFortnite/Saved/VerseProject/${projectName}`;
}

export function buildMcpServers({
  indexJs,
  projectPath = '',
  hostedUrl = DEFAULT_HOSTED_MCP_URL,
  localAppData,
} = {}) {
  if (!indexJs || !String(indexJs).trim()) {
    throw new Error('index.js path is required');
  }
  const env = { HOSTED_MCP_URL: hostedUrl || DEFAULT_HOSTED_MCP_URL };
  if (projectPath && String(projectPath).trim()) {
    env.UEFN_PROJECT_PATH = jsonPath(projectPath);
    env.UEFN_PROJECT_ROOT = jsonPath(defaultVerseRoot(projectPath));
    const name = projectNameFromPath(projectPath);
    if (name) env.UEFN_PROJECT_NAME = name;
    const digestDir = defaultDigestDir(name, localAppData ?? defaultLocalAppData());
    if (digestDir) env.UEFN_DIGEST_DIR = digestDir;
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
  localAppData,
} = {}) {
  const index = jsonPath(indexJs);
  const repo = repoRoot ? jsonPath(repoRoot) : jsonPath(dirname(indexJs));
  const setup = `${repo}/client/setup.ps1`.replace(/\\/g, '/');
  const hosted = hostedUrl || DEFAULT_HOSTED_MCP_URL;
  const hasProject = Boolean(projectPath && String(projectPath).trim());
  const projectAbs = hasProject ? jsonPath(projectPath) : '';
  const projectName = hasProject ? projectNameFromPath(projectPath) : '';
  const digestDir = hasProject
    ? defaultDigestDir(projectName, localAppData ?? defaultLocalAppData())
    : '';
  const projectLine = hasProject
    ? [
        `Installer --project path: ${projectAbs}`,
        'Use that path after the human confirms it is the folder that contains the .uefnproject (UEFN island, NOT an Unreal .uproject).',
        `Pin local digest discovery to this island: UEFN_PROJECT_NAME=${projectName}`
          + (digestDir ? ` and UEFN_DIGEST_DIR=${digestDir}` : ' and UEFN_DIGEST_DIR=%LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/' + projectName)
          + '. Override UEFN_DIGEST_DIR only if this editor’s Saved\\VerseProject is not under this machine’s LocalAppData.',
      ].join('\n')
    : [
        'UEFN project path is not set yet.',
        'STOP. Ask the human once for the absolute path to the folder that contains the .uefnproject (UEFN island). That is NOT an Unreal .uproject. Do not guess. After they answer, continue the numbered steps.',
        'After the island path is known, also set UEFN_PROJECT_NAME to that folder’s basename and UEFN_DIGEST_DIR to %LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/<name>. Override UEFN_DIGEST_DIR only if the editor uses a custom LocalAppData.',
      ].join('\n');
  const setupCmd = hasProject
    ? `powershell -NoProfile -ExecutionPolicy Bypass -File "${setup}" -ProjectPath "${projectAbs}"`
    : `powershell -NoProfile -ExecutionPolicy Bypass -File "${setup}" -ProjectPath "<absolute path to the folder that contains the .uefnproject>"`;

  return [
    'Finish wiring uefn-mcp on this Windows UEFN workstation. This brief is self-contained — follow it. Do not invent parallel "seat onboard" flows, do not load an onboard-uefn-seat skill, and do not guess paths. Stick to uefn-mcp setup / doctor.',
    '',
    `Checkout: ${repo}`,
    `Stdio entry: ${index}`,
    projectLine,
    '',
    'Rules:',
    '- ONE stdio server only (`uefn-mcp` in the JSON below). Do NOT add a second remote server for https://uefnmcp.com/mcp.',
    `- OAuth-first: HOSTED_MCP_URL is ${hosted}. First hosted call opens the system browser (OAuth). Do not set HOSTED_MCP_KEY unless this is CI.`,
    '- UEFN_PROJECT_PATH = the island folder (contains .uefnproject). UEFN_PROJECT_ROOT = that folder’s Content/Verse, or Plugins/<Plugin>/Content/Verse.',
    '- UEFN_PROJECT_NAME = that folder’s basename. UEFN_DIGEST_DIR = %LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/<name> so BuiltIn + Assets digests pin to this island, not the first folder under Saved\\VerseProject. Override UEFN_DIGEST_DIR if the editor uses a custom LocalAppData.',
    '',
    'Do this, in order:',
    '1. Project path: if missing, STOP and ask once for the absolute path to the folder that contains the .uefnproject (UEFN, not Unreal .uproject). If a path is printed above, confirm it, then continue. Do not invent a path.',
    '2. Write the mcpServers JSON at the bottom of this brief (fill UEFN_PROJECT_PATH, UEFN_PROJECT_ROOT, UEFN_PROJECT_NAME, and UEFN_DIGEST_DIR once the island path is known):',
    '   - Claude Code: project-root .mcp.json, or `claude mcp add` equivalent with the same env.',
    '   - Cursor: .cursor/mcp.json or user MCP settings — same JSON.',
    '3. After the project path is known, arm the in-editor Python relay + CU bridge:',
    `   ${setupCmd}`,
    '4. Tell the human to open that same project in UEFN so Python + relay arm on launch.',
    '5. Verify with the client_status tool, then a hosted search (search_hosted_kb). The first hosted call opens the browser for OAuth — that is expected. Optional: npm run doctor -- -ProjectPath <project>.',
    '',
    '----- mcpServers JSON (complete — write this; do not look for a separate installer printout) -----',
    json,
    '----- end mcpServers JSON -----',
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
