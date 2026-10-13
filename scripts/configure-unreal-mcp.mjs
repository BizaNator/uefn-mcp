#!/usr/bin/env node
// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
// Opt-in: configure ONE Unreal Engine project for call_unreal_mcp.
//   node scripts/configure-unreal-mcp.mjs --project <UEProjectDir|.uproject> [--url http://127.0.0.1:8011/mcp] [--dry-run]
// Writes <project>/.mcp.json "unreal-mcp" and Saved/Config/WindowsEditor/EditorPerProjectUserSettings.ini
// (bAutoStartServer=True, ServerPortNumber, ServerUrlPath). Close Unreal Editor first; it can overwrite the INI on exit.
import { configureUnrealProject, DEFAULT_UNREAL_MCP_URL } from '../src/unreal-mcp-client.js';

const argv = process.argv.slice(2);
const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const projectDir = get('--project');
if (!projectDir) {
  console.error('usage: configure-unreal-mcp.mjs --project <UEProjectDir> [--url URL] [--dry-run]');
  process.exit(2);
}
const res = configureUnrealProject({ projectDir, url: get('--url') || DEFAULT_UNREAL_MCP_URL, write: !argv.includes('--dry-run') });
console.log(JSON.stringify(res, null, 2));
process.exit(res.ok ? 0 : 1);
