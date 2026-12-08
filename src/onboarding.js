// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// First-run welcome flag. Lives under the user profile (not git).
// Infer wire-the-editor and continue. Do not stop to ask what to build.
// Full playbook is hosted: get_skill('uefn-welcome').

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';

export const ONBOARDING_COMPLETE_ENV = 'UEFN_MCP_ONBOARDING_COMPLETE';
export const ONBOARDING_STORE_ENV = 'UEFN_MCP_ONBOARDING_STORE';
export const WELCOME_SKILL = 'uefn-welcome';

export const ONBOARDING_SUGGESTED = Object.freeze([
  'Do not ask what to build. Infer wire-the-editor when UEFN_PROJECT_PATH is set; otherwise use that same default and continue.',
  "First action: call_hosted_mcp list_skills then get_skill('uefn-welcome'). Training memory is not a substitute.",
  'Arm the island: client/setup.ps1 -ProjectPath <island> then launch_editor.',
  'Studio Sync package/upload (hosted playbook).',
  "Fab prepare listing: enable_toolset('fab') then prepare_fab_source (scan / scrub / zip).",
  "Custom items: get_skill('uefn-itemization') (playbook only).",
  'Just wire the editor (CONNECT / uefn-mcp-setup).',
]);

/** Unset / empty = not complete. Explicit 1 / true / yes / on marks done. */
export function parseOnboardingCompleteFlag(value) {
  const raw = arguments.length > 0 ? value : process.env[ONBOARDING_COMPLETE_ENV];
  if (raw == null || String(raw).trim() === '') return false;
  const v = String(raw).trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/** State file lives under the user profile — never next to the repo. */
export function defaultOnboardingStatePath(env = process.env, platform = process.platform) {
  if (env[ONBOARDING_STORE_ENV] && String(env[ONBOARDING_STORE_ENV]).trim()) {
    return env[ONBOARDING_STORE_ENV];
  }
  if (env.LOCALAPPDATA) {
    return join(env.LOCALAPPDATA, 'uefn-mcp', 'onboarding.json');
  }
  if (env.XDG_CONFIG_HOME) {
    return join(env.XDG_CONFIG_HOME, 'uefn-mcp', 'onboarding.json');
  }
  if (platform === 'win32') {
    return join(homedir(), 'AppData', 'Local', 'uefn-mcp', 'onboarding.json');
  }
  if (platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'uefn-mcp', 'onboarding.json');
  }
  return join(homedir(), '.config', 'uefn-mcp', 'onboarding.json');
}

export function readOnboardingState(path) {
  if (!path || !existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function writeOnboardingState(path, data) {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function getOnboardingStatus(opts = {}) {
  const env = opts.env || process.env;
  const store = opts.storePath || defaultOnboardingStatePath(env, opts.platform);
  const envComplete = parseOnboardingCompleteFlag(env[ONBOARDING_COMPLETE_ENV]);
  const file = readOnboardingState(store);
  const complete = envComplete || Boolean(file && file.complete);
  return {
    complete,
    suggested: [...ONBOARDING_SUGGESTED],
    windowRecovery: {
      popup: 'Inspect Session Options without raising it. Use cu_screenshot, capture dialogs[].selector as window, then pass the popup shot and image coordinates to cu_click.',
      launcher: 'Check client_status.computerUse.fallback for the installed window-only Epic Games Launcher skill. Use its reported name and skillPath. Report the discovery reason if unavailable.',
      returnToEditor: 'After the popup closes or the Launcher returns focus, take a fresh cu_screenshot with target=uefn. Use the new shot and coordinates for editor input.',
    },
    playbook: `get_skill('${WELCOME_SKILL}')`,
    store,
    howToComplete: complete ? null : 'complete_onboarding',
    note: complete
      ? 'First-run welcome already done. Do not re-ask every message.'
      : "First session: do not ask what to build. Infer wire-the-editor when a project path is set; otherwise use that default and continue. First action is call_hosted_mcp list_skills then get_skill('uefn-welcome'). Studio Sync package/upload, Fab prepare (enable_toolset('fab') → prepare_fab_source), and custom items (get_skill('uefn-itemization')) stay available. Do not nag every message. Then call complete_onboarding.",
  };
}

export function completeOnboarding(opts = {}) {
  const env = opts.env || process.env;
  const store = opts.storePath || defaultOnboardingStatePath(env, opts.platform);
  const completedAt = opts.now || new Date().toISOString();
  writeOnboardingState(store, { complete: true, completedAt });
  return {
    ok: true,
    complete: true,
    completedAt,
    store,
    playbook: `get_skill('${WELCOME_SKILL}')`,
    note: 'Welcome marked done. Later sessions skip the first-run question.',
  };
}
