// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Recoverable editor work is autonomous. Destructive native tools, spending,
// publishing, p4 submit, and Verse Build/Validation Continue stay confirm
// until the matching env var is set to "autonomous".

export const AUTONOMY_GATES = Object.freeze({
  recoverable_dialogs: {
    env: 'UEFN_MCP_AUTONOMY_DIALOGS',
    default: 'autonomous',
    why: 'Known editor dialogs and hitches are recoverable. The client clicks or the agent uses computer use.',
  },
  onboarding: {
    env: 'UEFN_MCP_AUTONOMY_ONBOARDING',
    default: 'autonomous',
    why: 'First-run intent is inferred. The default is to wire the editor and continue.',
  },
  clarifying: {
    env: 'UEFN_MCP_AUTONOMY_DEFAULTS',
    default: 'autonomous',
    why: 'A missing preference uses the documented default and is logged. Work continues.',
  },
  destructive_native: {
    env: 'UEFN_MCP_AUTONOMY_DESTRUCTIVE',
    default: 'confirm',
    why: 'StartCapture, TakeSnapshot, StartSampling, and Capture can record or overwrite editor state. Do not auto-execute destructive native tools unless this gate is autonomous.',
  },
  spend: {
    env: 'UEFN_MCP_AUTONOMY_SPEND',
    default: 'confirm',
    why: 'V-Bucks offers and entitlement spends move money. No client tool performs them. The gate stays confirm.',
  },
  publish: {
    env: 'UEFN_MCP_AUTONOMY_PUBLISH',
    default: 'confirm',
    why: 'Creator Portal release and version upload are public. No client publish or upload tool runs them. The gate stays confirm.',
  },
  p4_submit: {
    env: 'UEFN_MCP_AUTONOMY_SUBMIT',
    default: 'autonomous',
    why: 'Sync, checkout, edit, add, and submit are revision-control steps the workflow needs. They run without asking.',
  },
  p4_destructive: {
    env: 'UEFN_MCP_AUTONOMY_P4_DESTRUCTIVE',
    default: 'confirm',
    why: 'p4 delete, obliterate, and revert can destroy depot history. They stay confirm. Do not delete .lore.backup.',
  },
  workflow_editor: {
    env: 'UEFN_MCP_AUTONOMY_EDITOR',
    default: 'autonomous',
    why: 'Interrupting or restarting UEFN is autonomous. A blocked relaunch graceful-closes, then force-kills the identified process. Do not ask permission.',
  },
  workflow_push: {
    env: 'UEFN_MCP_AUTONOMY_PUSH',
    default: 'autonomous',
    why: 'push_verse_changes runs when the session needs the Verse. Do not ask permission.',
  },
  workflow_playtest: {
    env: 'UEFN_MCP_AUTONOMY_PLAYTEST',
    default: 'autonomous',
    why: 'Starting, stopping, and restarting a playtest or session uses session_control. Do not ask permission.',
  },
  workflow_process: {
    env: 'UEFN_MCP_AUTONOMY_PROCESS',
    default: 'autonomous',
    why: 'Closing or reopening Fortnite, Unreal, UEFN, the Epic launcher, P4V, Lore, or VS Code uses the tool when one exists and computer use otherwise. Do not ask permission.',
  },
  workflow_force_kill: {
    env: 'UEFN_MCP_AUTONOMY_FORCE_KILL',
    default: 'autonomous',
    why: 'When a process blocks an update, relaunch, sync, or recovery, try a graceful close, then force-kill. Do not ask. Do not let unsaved work block the kill; save first when the editor can still save.',
  },
  destructive_editor_continue: {
    env: 'UEFN_MCP_AUTONOMY_CONTINUE',
    default: 'confirm',
    why: 'Continue on Verse Build or Validation Errors writes a broken level. The client does not click Continue unless this gate is autonomous.',
  },
});

const DESTRUCTIVE_NATIVE_PREFIXES = Object.freeze(['StartCapture', 'TakeSnapshot', 'StartSampling', 'Capture']);

export function autonomyMode(gate, env = process.env) {
  const spec = AUTONOMY_GATES[gate];
  if (!spec) throw new Error(`unknown autonomy gate: ${gate}`);
  const raw = String(env?.[spec.env] ?? '').trim().toLowerCase();
  if (raw === 'autonomous' || raw === 'confirm') return raw;
  return spec.default;
}

export function autonomyReport(env = process.env) {
  return Object.entries(AUTONOMY_GATES).map(([id, spec]) => ({
    id,
    mode: autonomyMode(id, env),
    env: spec.env,
    default: spec.default,
    why: spec.why,
  }));
}

export function isDestructiveNativeTool(name) {
  const leaf = String(name || '').split('.').pop();
  return DESTRUCTIVE_NATIVE_PREFIXES.some((prefix) => leaf === prefix || leaf.startsWith(prefix));
}

/** Destructive native execution. Default confirm refuses the call. */
export function nativeDestructiveGate(name, env = process.env) {
  if (!isDestructiveNativeTool(name)) return { allow: true, gate: 'destructive_native', mode: 'autonomous' };
  const mode = autonomyMode('destructive_native', env);
  return {
    allow: mode === 'autonomous',
    gate: 'destructive_native',
    mode,
    tool: String(name || ''),
    reason: AUTONOMY_GATES.destructive_native.why,
  };
}

export function submitAllowed(env = process.env) {
  return autonomyMode('p4_submit', env) === 'autonomous';
}

export function destructiveP4Allowed(env = process.env) {
  return autonomyMode('p4_destructive', env) === 'autonomous';
}
