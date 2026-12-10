#!/usr/bin/env node
// Claude Code PreToolUse hook: run moderation_gate for uploads that uefn-mcp's server does not see.
//  - Epic's own UEFN MCP: call_tool StartSession / PushChanges, Execute Python that calls them.
//  - OS input from other computer-use servers (Windows-MCP Click / Type / Shortcut, a `computer`
//    tool): Upload to Private Version and Launch Memory Calculation are editor-menu actions with
//    no API, so while the gate blocks, input is refused when an upload dialog is open (Esc passes).
// uefn-mcp's own tools, cu_* included, are gated inside the server, which knows the open project.
//
// Works for any project: the project is UEFN_PROJECT_PATH, else the one .uefnproject in the
// session folder, an ancestor of it, or up to two levels below it. The matcher is broad so those
// calls are seen. Anything else prints nothing (allow), including a tool whose name merely matches
// the regex. An upload the gate blocks is denied, and so is OS input while an upload dialog is
// open on that blocked path. A crash or a bad path allows the call: failing closed would wedge
// every tool the matcher sees. UEFN_MODERATION_GATE=0 disables, =strict blocks a project with no
// ledger until the sanctions page is synced.
//
// Install: the uefn-mcp Claude plugin registers it (plugins/uefn-mcp/hooks/hooks.json). Without
// the plugin, add to ~/.claude/settings.json. The command reads LOCALAPPDATA inside node so cmd,
// PowerShell, and Git Bash all resolve the Windows install path; a missing install exits 0.
//   "PreToolUse": [{ "matcher": "mcp__.*([Uu][Ee][Ff][Nn]|[Ee]pic|[Vv]alkyrie|[Ff]ortnite|[Ww]indows|[Cc]omputer).*",
//     "hooks": [{ "type": "command", "command": "node --input-type=module -e \"import { spawnSync } from 'node:child_process'; import path from 'node:path'; const root = process.env.UEFN_MCP_HOME || (process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'uefn-mcp')); if (!root) process.exit(0); const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'upload-gate-hook.mjs')], { stdio: 'inherit' }); process.exit(r.status ?? 0);\"", "timeout": 30 }] }]
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { epicTargetUploads, guardUpload, moderationGateOptOut } from '../src/moderation-gate.js';
import { guardUiInput, isCancelKey } from '../src/upload-windows.js';

const SKIP_DIRS = new Set(['node_modules', 'intermediate', 'saved', 'content', 'deriveddatacache']);

function entries(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

function projectFiles(dir) {
  return entries(dir).filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.uefnproject')).map((e) => path.join(dir, e.name));
}

function subdirs(dir) {
  return entries(dir).filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name.toLowerCase())).map((e) => path.join(dir, e.name));
}

/**
 * .uefnproject files for a session folder: the nearest one in the folder or an ancestor, else every
 * one up to two levels below it (a depot root holding UEFN/<island>/). Bounded: no recursive walk.
 */
export function findUefnProjects(start) {
  if (!start) return [];
  let dir = path.resolve(start);
  for (;;) {
    const here = projectFiles(dir);
    if (here.length) return here;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const found = [];
  for (const a of subdirs(path.resolve(start))) {
    found.push(...projectFiles(a));
    for (const b of subdirs(a)) found.push(...projectFiles(b));
  }
  return found;
}

const CLICK_ACTIONS = new Set(['left_click', 'right_click', 'double_click', 'triple_click', 'middle_click', 'left_click_drag', 'type', 'key']);
// Leaves that execute Python. An unrelated tool that merely has a code/script field is not one of these.
const PYTHON_LEAVES = new Set(['executepython', 'execpython', 'executetoolscript', 'runpython', 'python', 'runeditorpython']);

function leafKey(leaf) {
  return String(leaf || '').replace(/[_-]/g, '').toLowerCase();
}

/** True for OS input (click, typing, key) from a computer-use server that is not uefn-mcp. Esc never counts. */
export function uiInputCall(toolName, input) {
  const name = String(toolName || '');
  const cut = name.lastIndexOf('__');
  if (!name.startsWith('mcp__') || cut < 5) return false;
  const server = name.slice(5, cut);
  const leaf = name.slice(cut + 2);
  if (/uefn-?mcp$/i.test(server)) return false; // cu_* are gated in the server
  const data = input && typeof input === 'object' ? input : {};
  if (/windows/i.test(server)) {
    if (leaf === 'Shortcut') return !isCancelKey(data.shortcut ?? data.keys ?? data.key);
    return leaf === 'Click' || leaf === 'Type';
  }
  if (leaf === 'computer') {
    if (data.action === 'key') return !isCancelKey(data.text ?? data.key);
    return CLICK_ACTIONS.has(String(data.action || ''));
  }
  return false;
}

/** True when this MCP call uploads the project and uefn-mcp is not the server handling it.
 * A code/script/python field counts only on call/call_tool and on a Python-exec leaf.
 * Any other tool is not an upload, even when that field contains StartSession(. */
export function uploadCall(toolName, input) {
  const name = String(toolName || '');
  const cut = name.lastIndexOf('__');
  if (!name.startsWith('mcp__') || cut < 5) return false;
  const server = name.slice(5, cut);
  const leaf = name.slice(cut + 2);
  if (/uefn-?mcp$/i.test(server)) return false; // gated in the uefn-mcp server itself
  const data = input && typeof input === 'object' ? input : {};
  const args = data.arguments && typeof data.arguments === 'object' ? data.arguments : {};
  const scriptOf = (obj) => obj.script ?? obj.code ?? obj.python;
  if (/^call(_tool)?$/.test(leaf)) {
    const tool = data.tool_name ?? data.tool ?? args.tool_name ?? args.tool ?? data.name;
    const script = scriptOf(args) ?? scriptOf(data);
    return epicTargetUploads({ tool, arguments: args, ...(script !== undefined ? { script } : {}) });
  }
  if (PYTHON_LEAVES.has(leafKey(leaf))) {
    const script = scriptOf(data) ?? scriptOf(args);
    return epicTargetUploads({ tool: leaf, arguments: data, ...(script !== undefined ? { script } : {}) });
  }
  return epicTargetUploads({ tool: leaf });
}

function deny(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

function allowOnError(toolName, err) {
  process.stderr.write(`[uefn-mcp upload gate] could not judge ${toolName || 'a tool'} (${err?.message || err}); allowing the call.\n`);
  return null;
}

/** The hook decision for one PreToolUse payload: null (say nothing, allow) or a deny.
 * Errors allow. Only an upload call, or OS input into an open upload dialog while the gate
 * blocks, is denied. */
export function decide(payload, { env = process.env, now = new Date(), titles } = {}) {
  const toolName = payload?.tool_name;
  try {
    const upload = uploadCall(toolName, payload?.tool_input);
    const ui = !upload && uiInputCall(toolName, payload?.tool_input);
    if (!upload && !ui) return null;
    if (moderationGateOptOut(env)) return null;
    let projectPath = String(env.UEFN_PROJECT_PATH || '').trim();
    let candidates = [];
    if (!projectPath) {
      candidates = findUefnProjects(payload?.cwd || env.CLAUDE_PROJECT_DIR || process.cwd());
      if (candidates.length === 1) projectPath = candidates[0];
    }
    if (ui) {
      const g = guardUiInput({ projectPath, env, now, ...(titles ? { titles } : {}) });
      return g.ok ? null : deny(`${g.error} (uefn-mcp upload gate hook.)`);
    }
    const guard = guardUpload({ projectPath, env, now, log: () => {} });
    if (guard.ok) return null;
    const which = projectPath
      ? ` Project: ${projectPath}.`
      : candidates.length > 1
        ? ` Several projects under the session folder (${candidates.join(', ')}): set UEFN_PROJECT_PATH to the one open in the editor.`
        : ' No .uefnproject found from the session folder: set UEFN_PROJECT_PATH.';
    return deny(`${guard.error}${which} (uefn-mcp upload gate hook; skill uefn-upload-moderation-gate.)`);
  } catch (err) {
    return allowOnError(toolName, err);
  }
}

export async function runHook({ stdin = process.stdin, stdout = process.stdout, env = process.env } = {}) {
  try {
    let raw = '';
    for await (const chunk of stdin) raw += chunk;
    let payload;
    try { payload = JSON.parse(raw); } catch { return; }
    const out = decide(payload, { env });
    if (out) stdout.write(JSON.stringify(out) + '\n');
  } catch (err) {
    allowOnError('', err);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runHook().then(() => process.exit(0), (err) => {
    allowOnError('', err);
    process.exit(0);
  });
}
