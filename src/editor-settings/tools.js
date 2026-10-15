// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// MCP registration for the `editor-settings` toolset (off by default;
// enable_toolset('editor-settings')). Local only. Local skill:
// skills/uefn-editor-settings/SKILL.md.

import { z } from 'zod';
import { createEditorSettingsService } from './service.js';
import { CATEGORIES, EDITOR_SETTINGS } from './registry.js';

export const EDITOR_SETTINGS_TOOLS = Object.freeze([
  'editor_settings_list',
  'editor_settings_get',
  'editor_settings_preview',
  'editor_settings_apply',
  'editor_settings_restore',
]);

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

function result(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], structuredContent: obj, isError: obj.ok === false };
}

function wrap(fn) {
  return async (args) => {
    try {
      return result(await fn(args || {}));
    } catch (err) {
      return result({ ok: false, code: err.code || 'error', error: err.message, ...(err.known ? { known: err.known } : {}), ...(err.candidates ? { candidates: err.candidates } : {}) });
    }
  };
}

const ids = EDITOR_SETTINGS.map((s) => s.id).join(', ');
const settingArg = z.string().describe(`Registered setting: id (${ids}), property name, or "<section>:<property>"`);
const iniArg = z.string().optional().describe('Override the user INI path (an .ini file). Default: %LOCALAPPDATA%/UnrealEditorFortnite/Saved/Config/WindowsEditor/EditorPerProjectUserSettings.ini, or UEFN_EDITOR_SETTINGS_INI. Observed on UEFN 42.40; other versions or stock Unreal may use a different file.');
const projectArg = z.string().describe('Target project: island name, island folder, or .uefnproject path. Live mode checks it against the open editor. The INI itself is per user and shared by every project.');
const patchArg = z.array(z.object({
  setting: settingArg,
  value: z.boolean().describe('New typed value (all registered settings are bool)'),
  expected: z.boolean().nullable().optional().describe('Preimage: the value you expect before the change (null = not set). Use next.args from editor_settings_preview. Required in live mode.'),
})).min(1).max(10);
const modeArg = z.enum(['ini', 'live']).optional().describe('ini (default): closed-editor INI patch, persisted, refused while an editor runs. live: running editor only, not persisted.');
const versionArg = z.string().optional().describe('UEFN version, for example "42.40". Required for mode=ini when the editor is closed (otherwise read from the live editor).');

/**
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {{ runEditor?: (code:string)=>Promise<any>, service?: object }} deps
 */
export function registerEditorSettingsTools(server, deps = {}) {
  const svc = deps.service || createEditorSettingsService({ runEditor: deps.runEditor });

  server.registerTool('editor_settings_list', {
    description: `CLIENT (editor-settings toolset): registered UEFN editor preferences with search and category filter. Each row keeps three values apart: engine_default, effective_live (running editor via the relay; never starts one) and persisted (user INI; only registered keys are read). Also returns class/section, type, label, description, writable, support level (live read / live apply / INI patch), verified UEFN versions and restart note. discover=true lists reflected properties of the settings classes (names and types; values only for bool/int/float); discovered properties are read-only unless registered. Categories: ${CATEGORIES.join(', ')}. Skill: skills/uefn-editor-settings.`,
    inputSchema: {
      query: z.string().optional().describe('Substring over id, property, label, description, section'),
      category: z.string().optional().describe(`One of: ${CATEGORIES.join(', ')}`),
      include_live: z.boolean().optional().describe('Read the running editor too (default true; skipped quietly when the relay is not up)'),
      discover: z.boolean().optional().describe('Also list reflected properties of the registered classes (read-only)'),
      classes: z.array(z.string()).max(5).optional().describe('Extra /Script/Module.Class paths for discover (read-only)'),
      ini_path: iniArg,
    },
    annotations: READ,
  }, wrap((a) => svc.list(a)));

  server.registerTool('editor_settings_get', {
    description: 'CLIENT (editor-settings toolset): one registered setting with engine_default, effective_live and persisted values plus a drift note when live and persisted differ. Unknown settings are rejected with the list of known ids.',
    inputSchema: { setting: settingArg, include_live: z.boolean().optional(), ini_path: iniArg },
    annotations: READ,
  }, wrap((a) => svc.get(a)));

  server.registerTool('editor_settings_preview', {
    description: 'CLIENT (editor-settings toolset): dry run of a typed patch of registered settings for one project. Writes nothing. Returns before/after per setting, the exact INI diff (mode=ini), guard results (editor closed, project match, verified version, experimental live setter) and next.args with the preimage (expected values + expected_ini_sha256) to pass to editor_settings_apply.',
    inputSchema: {
      project: projectArg,
      mode: modeArg,
      patches: patchArg,
      uefn_version: versionArg,
      allow_unverified_version: z.boolean().optional(),
      allow_running_editor: z.boolean().optional(),
      allow_experimental_live: z.boolean().optional(),
      ini_path: iniArg,
    },
    annotations: READ,
  }, wrap((a) => svc.preview(a)));

  server.registerTool('editor_settings_apply', {
    description: 'CLIENT (editor-settings toolset): apply a previewed patch. mode=ini patches only the selected keys in their section, keeps every other byte, refuses a stale preimage (expected_ini_sha256 / expected), refuses while an editor runs (it may overwrite the INI on exit), writes a receipt + full-file backup, reads back, and returns a rollback receipt. Takes effect at the next editor start. mode=live sets the running editor only (not persisted) with a preimage check and readback; experimental for settings whose live setter is unverified (allow_experimental_live). Never saves assets, levels or packages; never starts or closes an editor. Unknown, read-only or unregistered settings and unverified UEFN versions are rejected.',
    inputSchema: {
      project: projectArg,
      mode: modeArg,
      patches: patchArg,
      expected_ini_sha256: z.string().optional().describe('From editor_settings_preview next.args (required for mode=ini)'),
      uefn_version: versionArg,
      allow_unverified_version: z.boolean().optional().describe('Proceed when the UEFN version is unknown or not in verified_versions (check the INI by hand first)'),
      allow_running_editor: z.boolean().optional().describe('mode=ini only: write even though an editor is running (it may undo the patch on exit)'),
      allow_experimental_live: z.boolean().optional().describe('mode=live only: allow settings whose live setter is unverified'),
      ini_path: iniArg,
    },
    annotations: WRITE,
  }, wrap((a) => svc.apply(a)));

  server.registerTool('editor_settings_restore', {
    description: 'CLIENT (editor-settings toolset): undo one editor_settings_apply by receipt_id. Default is a scoped restore: puts back only the keys that receipt wrote (or removes lines it added) after checking they still hold the written values, keeping every other byte; byte_identical_to_preimage reports whether the file matches its pre-apply hash. use_full_backup=true restores the full-file backup, only when the INI is unchanged since apply. Refused while an editor runs (ini receipts). Live receipts set the running editor back with a preimage check. Never saves assets.',
    inputSchema: {
      receipt_id: z.string().describe('receipt_id returned by editor_settings_apply'),
      project: projectArg,
      use_full_backup: z.boolean().optional(),
      force: z.boolean().optional().describe('Skip the stale check (overwrites a later change to these keys)'),
      allow_running_editor: z.boolean().optional(),
    },
    annotations: WRITE,
  }, wrap((a) => svc.restore(a)));
}
