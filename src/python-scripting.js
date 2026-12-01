// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Client guards for Epic's programmatic scripting and Execute Python.
// The playbook stays hosted (get_skill uefn-python-scripting). This module
// routes, rejects pre-v43 `def run()` scripts, and refuses the PCG Data View
// overlap Epic says freezes the editor. It does not call the editor.

import { asList } from './editor-dialogs.js';
import { planDialogResponse } from './dialog-autonomy.js';
import { wrapEditorTransaction } from './editor-prelude.js';
import { guardOwnedSceneGraphAdd } from './component-ownership-43.js';

/** Epic: await sleep(seconds) waits at most this long at a time. */
export const PROGRAMMATIC_SLEEP_LIMIT_SEC = 10;

/** Modules a programmatic script may import. `unreal` is not one of them. */
export const PROGRAMMATIC_IMPORTS = Object.freeze(['json', 'math', 'datetime', 'copy', 're', 'time']);

/** Setup keeps Epic's MCP on this port. Do not switch it back to 8000. */
export const EPIC_MCP_PORT = 8010;

export const PYTHON_SKILL_ID = 'uefn-python-scripting';

export const PYTHON_SKILL_ALIASES = Object.freeze([
  'python-scripting',
  'programmatic-scripting',
  'execute-python',
  'exec-python',
  'programmatictoolset',
  'pythonscriptingtools',
]);

export const OLD_DEF_RUN_MESSAGE =
  'This script uses the pre-v43.00 entry point `def run():`. Change it to `async def run():` and put `await` before each `execute_tool` call. ' +
  `\`await sleep(seconds)\` waits at most ${PROGRAMMATIC_SLEEP_LIMIT_SEC} seconds at a time. \`time.sleep\` does not work in programmatic scripts.`;

export const PCG_DATA_VIEW_FREEZE =
  'PCG Data View inspection is shared at the graph asset level. Call GetNodeDataView and ExecuteGraphInstance on only one actor at a time, and wait until each call finishes. ' +
  'Concurrent calls on actors that share a graph freeze the editor.';

/** set_actor_transform axes. Epic's Python toolsets use this XYZ, not Verse LUF. */
export const ACTOR_TRANSFORM_AXES =
  'Location is Unreal XYZ centimeters (X forward, Y right, Z up), the same XYZ Epic Python toolsets use, not Verse left-up-forward (LUF). ' +
  'Rotation is degrees: pitch around Y, yaw around Z, roll around X. Scale is a unitless multiplier (1 keeps the authored size).';

const LOCATION_LIMIT_CM = 10_000_000;
const ROTATION_LIMIT_DEG = 3600;
const SCALE_LIMIT = 1000;
const RELAY_CODE_LIMIT = 100_000;

const PROGRAMMATIC_TOOLSET = 'editor_toolset.toolsets.programmatic.ProgrammaticToolset';
const EXECUTE_TOOLSET = 'editor_toolset.toolsets.python_scripting.PythonScriptingTools';

let readMeSeen = false;
let executionEnvironmentSeen = false;
let pcgInFlight = false;

export function resetPythonGuards() {
  readMeSeen = false;
  executionEnvironmentSeen = false;
  pcgInFlight = false;
}

export function pythonGuardState() {
  return {
    readMe: readMeSeen,
    executionEnvironment: executionEnvironmentSeen,
    pcgInFlight,
  };
}

/** Drop comments but keep string contents, so a tool name inside execute_tool('...') still counts. */
export function stripPythonComments(source) {
  const s = String(source ?? '');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '#') {
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = s.slice(i, i + 3) === c.repeat(3);
      const q = triple ? c.repeat(3) : c;
      const start = i;
      i += q.length;
      while (i < s.length) {
        if (s[i] === '\\') {
          i += 2;
          continue;
        }
        if (s.slice(i, i + q.length) === q) {
          i += q.length;
          break;
        }
        i += 1;
      }
      out += s.slice(start, i);
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Drop comments and quoted text so a mention of `def run():` is not a script. */
export function stripPythonLiterals(source) {
  const s = String(source ?? '');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '#') {
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = s.slice(i, i + 3) === c.repeat(3);
      const q = triple ? c.repeat(3) : c;
      i += q.length;
      while (i < s.length) {
        if (s[i] === '\\') {
          i += 2;
          continue;
        }
        if (s.slice(i, i + q.length) === q) {
          i += q.length;
          break;
        }
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function entryPoints(code) {
  const stripped = stripPythonLiterals(code);
  const hits = [];
  const re = /(^|\n)[ \t]*(async[ \t]+)?def[ \t]+run[ \t]*\(/g;
  let match;
  while ((match = re.exec(stripped))) {
    hits.push({ async: Boolean(match[2]) });
  }
  return hits;
}

function importedModules(code) {
  const stripped = stripPythonLiterals(code);
  const found = [];
  const re = /(^|\n)[ \t]*(?:import[ \t]+([^\n]+)|from[ \t]+([A-Za-z_][A-Za-z0-9_.]*)[ \t]+import[ \t]+([^\n]+))/g;
  let match;
  while ((match = re.exec(stripped))) {
    if (match[2]) {
      for (const part of match[2].split(',')) {
        const name = part.trim().split(/\s+/)[0];
        if (name) found.push({ module: name.split('.')[0], names: [] });
      }
    } else if (match[3]) {
      const names = match[4].split(',').map((part) => part.trim().split(/\s+/)[0]).filter(Boolean);
      found.push({ module: match[3].split('.')[0], names });
    }
  }
  return found;
}

function sleepLiterals(code) {
  const stripped = stripPythonLiterals(code);
  const literals = [];
  const variables = [];
  const re = /await[ \t]+sleep[ \t]*\(([^\n)]*)\)/g;
  let match;
  while ((match = re.exec(stripped))) {
    const arg = match[1].trim();
    if (/^[0-9]+(?:\.[0-9]+)?$/.test(arg)) literals.push(Number(arg));
    else if (arg) variables.push(arg);
  }
  return { literals, variables, timeSleep: /\btime[ \t]*\.[ \t]*sleep\b/.test(stripped) || importedModules(code).some((item) => item.module === 'time' && item.names.includes('sleep')) };
}

/**
 * Rules for ProgrammaticToolset.execute_tool_script.
 * @returns {{ ok: boolean, errors: string[], warnings: string[] }}
 */
export function validateProgrammaticScript(code) {
  const errors = [];
  const warnings = [];
  const text = String(code ?? '');
  if (!text.trim()) {
    errors.push('Programmatic scripts must define `async def run():` and return a dictionary.');
    return { ok: false, errors, warnings };
  }
  const points = entryPoints(text);
  if (points.some((point) => !point.async)) errors.push(OLD_DEF_RUN_MESSAGE);
  if (!points.some((point) => point.async)) {
    errors.push('The script must define `async def run():` and return a dictionary. Call get_execution_environment once and read its instructions field before writing the script.');
  }
  const sleep = sleepLiterals(text);
  if (sleep.timeSleep) {
    errors.push('`time.sleep` does not work in a programmatic script and is rejected. Use `await sleep(seconds)`, at most ' +
      `${PROGRAMMATIC_SLEEP_LIMIT_SEC} seconds at a time.`);
  }
  for (const seconds of sleep.literals) {
    if (seconds > PROGRAMMATIC_SLEEP_LIMIT_SEC) {
      errors.push(`\`await sleep(${seconds})\` exceeds the ${PROGRAMMATIC_SLEEP_LIMIT_SEC} second limit. Wait in steps of at most ${PROGRAMMATIC_SLEEP_LIMIT_SEC} seconds.`);
    }
  }
  if (sleep.variables.length) {
    warnings.push(`\`await sleep\` is limited to ${PROGRAMMATIC_SLEEP_LIMIT_SEC} seconds at a time. A non-literal delay was not checked.`);
  }
  const stripped = stripPythonLiterals(text);
  if (/\bunreal\b/.test(stripped)) {
    errors.push('A programmatic script cannot use the unreal module. It can only import json, math, datetime, copy, re, and time, and it can only call MCP tools through execute_tool.');
  }
  for (const item of importedModules(text)) {
    if (!PROGRAMMATIC_IMPORTS.includes(item.module)) {
      errors.push(`Import \`${item.module}\` is not available to programmatic scripts. Allowed imports: ${PROGRAMMATIC_IMPORTS.join(', ')}.`);
    }
  }
  const withStrings = stripPythonComments(text);
  if (/\bRunPCGInstantGraph\b/.test(withStrings)) {
    errors.push('RunPCGInstantGraph is called directly with call_epic_mcp. It is not callable from a programmatic script. The relay port stays 8010.');
  }
  if (/\bGetNodeDataView\b/.test(withStrings) || /\bExecuteGraphInstance\b/.test(withStrings)) {
    warnings.push(PCG_DATA_VIEW_FREEZE);
  }
  return { ok: errors.length === 0, errors, warnings };
}

function looksProgrammatic(code) {
  const stripped = stripPythonLiterals(code);
  return /\bexecute_tool\s*\(/.test(stripped) || entryPoints(code).length > 0;
}

function looksUnreal(code) {
  const stripped = stripPythonLiterals(code);
  return /\bimport[ \t]+unreal\b/.test(stripped) || /\bunreal\s*\./.test(stripped);
}

function looksMutating(code) {
  return /\b(set_actor_|spawn_actor_|destroy_actor|delete_asset|rename_asset|set_editor_property|set_actor_location|set_actor_rotation|set_actor_scale)\b/.test(stripPythonLiterals(code));
}

function skillPointer() {
  return {
    skill: PYTHON_SKILL_ID,
    aliases: [...PYTHON_SKILL_ALIASES],
    epicPort: EPIC_MCP_PORT,
    sleepLimitSeconds: PROGRAMMATIC_SLEEP_LIMIT_SEC,
  };
}

/**
 * Read-only router. Does not execute the script.
 * One action → one tool. Small batches, or the editor must stay usable →
 * programmatic scripting. Large batches the user can wait on, or work with
 * no MCP tool → Execute Python after read_me.
 */
export function routePythonScript({ script, actionCount, needsUnreal = false, keepEditorUsable = false } = {}) {
  const hasScript = typeof script === 'string' && script.trim() !== '';
  const validation = hasScript ? validateProgrammaticScript(script) : null;
  const programmatic = hasScript && looksProgrammatic(script);
  const unreal = hasScript && looksUnreal(script);
  const count = Number.isFinite(actionCount) ? actionCount : null;
  const base = skillPointer();

  if (programmatic) {
    return {
      ok: validation.ok,
      path: 'programmatic',
      reason: validation.ok
        ? `Programmatic scripting runs MCP tools from async def run() on Epic's server at 127.0.0.1:${EPIC_MCP_PORT}. The editor stays usable. await sleep is at most ${PROGRAMMATIC_SLEEP_LIMIT_SEC} seconds at a time.`
        : validation.errors[0],
      errors: validation.errors,
      warnings: validation.warnings,
      next: [
        `get_skill('${PYTHON_SKILL_ID}')`,
        `call_epic_mcp action=call name=call_tool toolset_name=${PROGRAMMATIC_TOOLSET} tool_name=get_execution_environment`,
        'Then execute_tool_script with the same toolset. RunPCGInstantGraph stays a direct call.',
      ],
      ...base,
    };
  }

  if (needsUnreal || unreal) {
    const warnings = [];
    if (keepEditorUsable) {
      warnings.push('Execute Python freezes the editor until the script finishes. Programmatic scripting cannot use the unreal module. Split the work into MCP tool calls if the editor must stay usable.');
    }
    return {
      ok: true,
      path: 'execute_python',
      reason: `No MCP tool covers this unreal script. Call ${EXECUTE_TOOLSET}.read_me once, then execute_python. The editor freezes until it finishes. Keep the script short. Port ${EPIC_MCP_PORT}.`,
      errors: [],
      warnings,
      next: [
        `get_skill('${PYTHON_SKILL_ID}')`,
        `call_epic_mcp action=call name=call_tool toolset_name=${EXECUTE_TOOLSET} tool_name=read_me`,
        'Then tool_name=execute_python. Do not send the script before read_me returns.',
      ],
      ...base,
    };
  }

  if (count != null && count <= 1 && !hasScript) {
    return {
      ok: true,
      path: 'single_tool',
      reason: 'One action: call the single MCP or client tool. Do not write a script.',
      errors: [],
      warnings: [],
      next: [`get_skill('${PYTHON_SKILL_ID}')`, 'Use the one tool. set_actor_transform uses Unreal XYZ centimeters, not Verse LUF.'],
      ...base,
    };
  }

  if (keepEditorUsable || (count != null && count <= 50)) {
    return {
      ok: true,
      path: 'programmatic',
      reason: `About 2 to 50 actions, or the editor must stay usable: programmatic scripting. async def run() returns a dictionary. await sleep is at most ${PROGRAMMATIC_SLEEP_LIMIT_SEC} seconds at a time. Call get_execution_environment first.`,
      errors: [],
      warnings: [],
      next: [
        `get_skill('${PYTHON_SKILL_ID}')`,
        `call_epic_mcp toolset ${PROGRAMMATIC_TOOLSET} tool get_execution_environment, then execute_tool_script`,
      ],
      ...base,
    };
  }

  if (count != null && count > 50) {
    return {
      ok: true,
      path: 'execute_python',
      reason: 'A large batch finishes sooner with Execute Python, and the editor freezes until it returns. Call read_me first. If the editor must stay usable, use programmatic scripting instead and expect it to take longer.',
      errors: [],
      warnings: ['The editor cannot be used until Execute Python finishes. Split a long script.'],
      next: [
        `get_skill('${PYTHON_SKILL_ID}')`,
        `call_epic_mcp toolset ${EXECUTE_TOOLSET} tool read_me, then execute_python`,
      ],
      ...base,
    };
  }

  return {
    ok: true,
    path: 'choose',
    reason: `One action: a single MCP tool. About 2 to 50 actions, or the editor must stay usable: programmatic scripting (async def run, await sleep at most ${PROGRAMMATIC_SLEEP_LIMIT_SEC} seconds). Hundreds of actions and the user can wait: Execute Python after read_me (the editor freezes). No MCP tool: Execute Python. Port stays ${EPIC_MCP_PORT}. RunPCGInstantGraph is a direct call.`,
    errors: [],
    warnings: [],
    next: [`get_skill('${PYTHON_SKILL_ID}')`],
    ...base,
  };
}

/**
 * Prepare local-relay Python. Rejects Epic programmatic scripts and blocking
 * sleeps. Wraps a mutating snippet in one undo transaction.
 */
export function prepareRelayPython(code, { mutating } = {}) {
  const text = String(code ?? '');
  if (!text.trim()) return { ok: false, error: 'code is empty.' };
  if (text.includes('\0')) return { ok: false, error: 'code contains a null byte.' };
  if (text.length > RELAY_CODE_LIMIT) {
    return { ok: false, error: `code is ${text.length} characters. That is long enough to hitch the editor. Split it into shorter scripts.` };
  }
  if (looksProgrammatic(text)) {
    const validation = validateProgrammaticScript(text);
    const detail = validation.errors[0] || 'This is an Epic programmatic script.';
    return {
      ok: false,
      error: `${detail} Run it with call_epic_mcp ProgrammaticToolset.execute_tool_script after get_execution_environment (port ${EPIC_MCP_PORT}), not run_editor_python. get_skill('${PYTHON_SKILL_ID}').`,
    };
  }
  const stripped = stripPythonLiterals(text);
  if (/\btime\s*\.\s*sleep\b/.test(stripped) || /\bawait\s+sleep\s*\(/.test(stripped)) {
    return {
      ok: false,
      error: 'time.sleep and await sleep block or hitch the editor game thread. Epic rejects blocking waits. Split the work, or use programmatic await sleep of at most ' +
        `${PROGRAMMATIC_SLEEP_LIMIT_SEC} seconds via execute_tool_script.`,
    };
  }
  const shouldWrap = mutating === true || (mutating !== false && looksMutating(text));
  const wrapped = shouldWrap ? wrapEditorTransaction(text, 'run_editor_python') : text;
  return {
    ok: true,
    code: wrapped,
    transaction: wrapped !== text,
    guidance: wrapped !== text
      ? 'Wrapped in ScopedEditorTransaction so this edit is one undo step.'
      : 'Local relay Python is not Epic execute_python. Epic execute_python calls read_me first. Batch MCP tools with route_python_script.',
  };
}

export function epicCallTarget(mcpName, args) {
  const record = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const nested = record.arguments && typeof record.arguments === 'object' && !Array.isArray(record.arguments)
    ? record.arguments
    : null;
  if (mcpName === 'call_tool' || (typeof record.tool_name === 'string' && record.tool_name)) {
    const script = typeof nested?.script === 'string' ? nested.script : '';
    return {
      toolset: String(record.toolset_name || ''),
      tool: String(record.tool_name || ''),
      script,
      arguments: nested || {},
    };
  }
  const full = String(mcpName || '');
  const tool = full.includes('.') ? full.slice(full.lastIndexOf('.') + 1) : full;
  const script = typeof record.script === 'string' ? record.script : '';
  return {
    toolset: full.includes('.') ? full.slice(0, full.lastIndexOf('.')) : '',
    tool,
    script,
    arguments: record,
  };
}

function isExecutePython(target) {
  return target.tool === 'execute_python';
}

function isProgrammaticScript(target) {
  return target.tool === 'execute_tool_script';
}

export function isPcgInspectionTool(tool) {
  return tool === 'GetNodeDataView' || tool === 'ExecuteGraphInstance';
}

/**
 * Refuse a call Epic says is invalid, before it reaches the editor.
 * @returns {{ ok: true, warnings: string[] } | { ok: false, error: string, code: string }}
 */
export function guardBeforeEpicCall(target) {
  if (isProgrammaticScript(target)) {
    if (!executionEnvironmentSeen) {
      return {
        ok: false,
        code: 'needs_execution_environment',
        error: `Call ${PROGRAMMATIC_TOOLSET}.get_execution_environment once and read its instructions field before execute_tool_script. get_skill('${PYTHON_SKILL_ID}').`,
      };
    }
    const validation = validateProgrammaticScript(target.script);
    if (!validation.ok) return { ok: false, code: 'programmatic_script', error: validation.errors.join(' ') };
    return { ok: true, warnings: validation.warnings };
  }
  if (isExecutePython(target)) {
    if (!readMeSeen) {
      return {
        ok: false,
        code: 'needs_read_me',
        error: `Call ${EXECUTE_TOOLSET}.read_me once this session before execute_python. It explains the session rules, including whether spatial helpers exist. Do not send the script until read_me returns. get_skill('${PYTHON_SKILL_ID}').`,
      };
    }
    const text = String(target.script || '');
    if (!text.trim()) return { ok: false, code: 'empty_script', error: 'execute_python requires a script.' };
    if (entryPoints(text).some((point) => !point.async)) {
      return { ok: false, code: 'old_def_run', error: `${OLD_DEF_RUN_MESSAGE} That entry point belongs on execute_tool_script, not execute_python.` };
    }
    if (looksProgrammatic(text)) {
      return {
        ok: false,
        code: 'use_programmatic',
        error: 'This script is programmatic (async def run / execute_tool). Send it to execute_tool_script, not execute_python.',
      };
    }
    const stripped = stripPythonLiterals(text);
    if (/\btime\s*\.\s*sleep\b/.test(stripped)) {
      return { ok: false, code: 'blocking_sleep', error: 'Execute Python rejects time.sleep. It blocks the game thread and hitches the editor. Split the script.' };
    }
    return {
      ok: true,
      warnings: ['Execute Python has no safety checks and freezes the editor until the script finishes. Keep it short.'],
    };
  }
  const ownedComponent = guardOwnedSceneGraphAdd(target);
  if (ownedComponent) return ownedComponent;
  return { ok: true, warnings: [] };
}

export function noteEpicToolSuccess(tool) {
  if (tool === 'read_me') readMeSeen = true;
  if (tool === 'get_execution_environment') executionEnvironmentSeen = true;
}

/**
 * One in-flight Data View or graph execution. A second call is refused
 * because Epic says overlapping calls on a shared graph freeze the editor.
 */
export function beginPcgInspection(tool) {
  if (!isPcgInspectionTool(tool)) return { ok: true, applies: false, release() {} };
  if (pcgInFlight) return { ok: false, applies: true, error: PCG_DATA_VIEW_FREEZE, code: 'pcg_data_view_freeze' };
  pcgInFlight = true;
  let released = false;
  return {
    ok: true,
    applies: true,
    release() {
      if (released) return;
      released = true;
      pcgInFlight = false;
    },
  };
}

export function pythonTrustFromCheck(check) {
  return asList(check?.dialogs).find((dialog) => dialog && dialog.id === 'python-script-trust') || null;
}

export function pythonTrustPayload(check) {
  const dialog = pythonTrustFromCheck(check);
  if (!dialog) return null;
  const plan = planDialogResponse(dialog);
  return {
    ok: false,
    code: 'python_script_trust',
    dialogSeen: plan.dialogSeen,
    plan,
    dialogs: asList(check.dialogs),
    waiting: true,
    note: plan.note,
  };
}

export async function pythonTrustPreflight(dialogCheck) {
  if (typeof dialogCheck !== 'function') return null;
  try {
    const check = await dialogCheck();
    return pythonTrustPayload(check);
  } catch {
    return null;
  }
}

export function watchPythonTrustDialog({ dialogCheck, intervalMs = 1500 } = {}) {
  let stopped = false;
  let timer;
  let resolveHit;
  const promise = new Promise((resolve) => {
    resolveHit = resolve;
  });
  const poll = async () => {
    if (stopped) return;
    try {
      const check = await dialogCheck();
      const hit = pythonTrustPayload(check);
      if (hit && !stopped) {
        stopped = true;
        resolveHit(hit);
        return;
      }
    } catch { /* a failed dialog check is not a trust dialog */ }
    if (!stopped) timer = setTimeout(poll, intervalMs);
  };
  timer = setTimeout(poll, 400);
  return {
    promise,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/**
 * Run `work` unless a Python trust dialog is already up or appears while
 * the call is in flight. The editor call is left running when the dialog
 * appears: the user has to answer it, and a second script must not be sent.
 */
export async function racePythonTrust(work, { dialogCheck, enabled = false } = {}) {
  if (!enabled || typeof dialogCheck !== 'function') return { value: await work() };
  const preflight = await pythonTrustPreflight(dialogCheck);
  if (preflight) return { trust: { ...preflight, waiting: false } };
  const watch = watchPythonTrustDialog({ dialogCheck });
  const job = Promise.resolve().then(work).then(
    (value) => ({ kind: 'value', value }),
    (error) => ({ kind: 'error', error }),
  );
  try {
    const outcome = await Promise.race([
      job,
      watch.promise.then((hit) => ({ kind: 'trust', hit })),
    ]);
    if (outcome.kind === 'trust' && outcome.hit) return { trust: outcome.hit };
    if (outcome.kind === 'error') throw outcome.error;
    return { value: outcome.value };
  } finally {
    watch.stop();
  }
}

const AXIS_NAMES = Object.freeze(['x', 'y', 'z']);

function finiteTriple(value, label) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length !== 3) return `${label} must be three numbers. ${ACTOR_TRANSFORM_AXES}`;
  for (let i = 0; i < 3; i += 1) {
    const number = value[i];
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      return `${label}.${AXIS_NAMES[i]} must be a finite number. ${ACTOR_TRANSFORM_AXES}`;
    }
  }
  return null;
}

/** Reject a transform that is not Unreal XYZ centimeters / degrees. */
export function actorTransformIssue({ location, rotation, scale } = {}) {
  const locationError = finiteTriple(location, 'location');
  if (locationError) return locationError;
  if (Array.isArray(location) && location.some((number) => Math.abs(number) > LOCATION_LIMIT_CM)) {
    return `location is outside ±${LOCATION_LIMIT_CM} centimeters. ${ACTOR_TRANSFORM_AXES}`;
  }
  const rotationError = finiteTriple(rotation, 'rotation');
  if (rotationError) return rotationError;
  if (Array.isArray(rotation) && rotation.some((number) => Math.abs(number) > ROTATION_LIMIT_DEG)) {
    return `rotation is outside ±${ROTATION_LIMIT_DEG} degrees. ${ACTOR_TRANSFORM_AXES}`;
  }
  const scaleError = finiteTriple(scale, 'scale');
  if (scaleError) return scaleError;
  if (Array.isArray(scale) && scale.some((number) => Math.abs(number) > SCALE_LIMIT)) {
    return `scale magnitude is above ${SCALE_LIMIT}. ${ACTOR_TRANSFORM_AXES}`;
  }
  return null;
}

/**
 * Read Epic's bundled AgentSkill assets (ListSkills / GetSkills only).
 * `epic.callToolset(toolset, tool, args)` returns the tool's returnValue.
 */
export async function readEpicSkill({ name, skillPath, epic } = {}) {
  if (!epic || typeof epic.callToolset !== 'function') {
    throw new Error('read_epic_skill needs Epic MCP. It only calls ListSkills and GetSkills.');
  }
  const toolset = 'ToolsetRegistry.AgentSkillToolset';
  const listed = await epic.callToolset(toolset, 'ListSkills', {});
  const summaries = listed && typeof listed === 'object' && !Array.isArray(listed) ? listed : {};
  const entries = Object.entries(summaries).filter(([path]) => typeof path === 'string');
  const query = String(skillPath || name || '').trim();
  if (!query) {
    return {
      ok: true,
      mode: 'list',
      skills: entries.map(([path, description]) => ({ path, description: typeof description === 'string' ? description : '' })),
      note: 'Pass name or skill_path to read one skill. This tool does not create or update skills.',
    };
  }
  const needle = query.toLowerCase();
  const matches = skillPath
    ? entries.filter(([path]) => path === skillPath)
    : entries.filter(([path, description]) => {
      const leaf = path.split('/').pop().split('.')[0].toLowerCase();
      return leaf === needle || path.toLowerCase().includes(needle) || String(description || '').toLowerCase().includes(needle);
    });
  if (matches.length === 0) {
    return {
      ok: false,
      error: `No bundled AgentSkill matched ${query}.`,
      skills: entries.map(([path, description]) => ({ path, description: typeof description === 'string' ? description : '' })),
    };
  }
  if (matches.length > 1 && !skillPath) {
    return {
      ok: false,
      error: `More than one AgentSkill matched ${query}. Pass skill_path.`,
      skills: matches.map(([path, description]) => ({ path, description: typeof description === 'string' ? description : '' })),
    };
  }
  const path = matches[0][0];
  const details = await epic.callToolset(toolset, 'GetSkills', { skillPaths: [path] });
  const record = details && typeof details === 'object' ? details[path] : null;
  const instructions = record && typeof record.instructions === 'string' ? record.instructions : '';
  return {
    ok: true,
    mode: 'read',
    path,
    description: typeof matches[0][1] === 'string' ? matches[0][1] : '',
    instructions,
    note: 'Read-only. CreateSkill and UpdateSkill are not called.',
  };
}
