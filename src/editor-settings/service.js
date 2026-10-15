// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// editor_settings_* service: typed, registry-gated access to UEFN editor
// preferences. Keeps three values apart for every setting:
//
//   engine_default  what the engine ships (when known)
//   effective_live  the running editor's value (relay; never starts an editor)
//   persisted       the value in the user INI (only the registered keys are read)
//
// Writes go one of two ways:
//   mode=ini   closed-editor patch of the validated keys only, byte-preserving,
//              with a sha256 preimage check, a scoped receipt + full-file backup,
//              readback and an in-memory revert self-check before writing.
//              Refused while the editor runs: an open editor can write its own
//              copy of this INI when it exits and silently undo the patch.
//   mode=live  set_editor_property on the settings default object through the
//              relay with a per-key preimage and readback. Not persisted.
//              Experimental for settings whose live setter is unverified.
//
// Nothing here saves assets, levels or packages, and nothing starts or closes
// an editor.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { execFile } from 'child_process';
import { homedir } from 'os';
import { basename, dirname, extname, join, resolve } from 'path';
import { randomBytes } from 'crypto';
import { CONFIG } from '../config.js';
import { defaultEditorMcpIniPath } from '../epic-mcp-settings.js';
import { pingPort } from '../launch-editor.js';
import {
  EDITOR_SETTINGS,
  CATEGORIES,
  SUPPORT,
  describeEntry,
  parseUefnVersion,
  pythonNameFor,
  resolveSetting,
  versionSupported,
} from './registry.js';
import {
  IniPatchError,
  applyPatch,
  binaryToBuffer,
  bufferToBinary,
  formatTyped,
  parseTyped,
  readKeys,
  revertPatch,
  sha256,
} from './ini-patch.js';
import { buildLiveReadPython, buildLiveSetPython } from './live.js';

export const EDITOR_PROCESS = 'UnrealEditorFortnite-Win64-Shipping.exe';
const MAX_PATCHES = 10;
const MAX_DISCOVER_CLASSES = 5;
const RECEIPT_ID = /^es-[0-9a-z]+-[0-9a-f]{8}$/;

function fail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function localAppData(env) {
  return env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
}

export function defaultStateDir(env = process.env) {
  if (env.UEFN_EDITOR_SETTINGS_DIR) return resolve(env.UEFN_EDITOR_SETTINGS_DIR);
  return join(localAppData(env), 'uefn-mcp', 'editor-settings');
}

/** User INI that holds these settings. Override with ini_path or UEFN_EDITOR_SETTINGS_INI. */
export function resolveIniPath(override, env = process.env) {
  const raw = String(override || env.UEFN_EDITOR_SETTINGS_INI || '').trim();
  if (raw) {
    if (extname(raw).toLowerCase() !== '.ini') {
      throw new IniPatchError('invalid_ini_path', `ini_path must be an .ini file (got ${basename(raw)})`);
    }
    return resolve(raw);
  }
  const p = defaultEditorMcpIniPath(env);
  if (!p) throw new IniPatchError('no_ini_path', 'no INI path: set LOCALAPPDATA, UEFN_EDITOR_SETTINGS_INI or pass ini_path');
  return p;
}

function tasklistHas(exe) {
  return new Promise((res) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return res(null);
      res(String(stdout || '').toLowerCase().includes(exe.toLowerCase()));
    });
  });
}

/** Is an editor running? Never starts or stops one. */
export async function defaultDetectRunning({ platform = process.platform } = {}) {
  const signals = {};
  signals.process = platform === 'win32' ? await tasklistHas(EDITOR_PROCESS) : null;
  signals.relay = await pingPort(CONFIG.relay.host, CONFIG.relay.port, 600);
  if (signals.process === true || signals.relay === true) return { running: true, signals };
  if (signals.process === false) return { running: false, signals };
  return { running: 'unknown', signals };
}

export function projectNameOf(project) {
  const raw = String(project ?? '').trim().replace(/[\\/]+$/, '');
  if (!raw) return '';
  const base = raw.split(/[\\/]/).pop();
  return base.replace(/\.uefnproject$/i, '');
}

function liveProjectNames(info = {}) {
  const names = [];
  if (info.project_name) names.push(String(info.project_name));
  if (info.project_dir) {
    const b = projectNameOf(info.project_dir);
    if (b) names.push(b);
  }
  return names;
}

export function createEditorSettingsService(deps = {}) {
  const env = deps.env || process.env;
  const fs = {
    existsSync: deps.fs?.existsSync || existsSync,
    readFileSync: deps.fs?.readFileSync || readFileSync,
    writeFileSync: deps.fs?.writeFileSync || writeFileSync,
    mkdirSync: deps.fs?.mkdirSync || mkdirSync,
    renameSync: deps.fs?.renameSync || renameSync,
  };
  const runEditor = deps.runEditor || null;
  const detectRunning = deps.detectRunning || (() => defaultDetectRunning({ platform: deps.platform || process.platform }));
  const now = deps.now || (() => new Date());
  const stateDir = deps.stateDir || defaultStateDir(env);

  function readIni(iniPath) {
    if (!fs.existsSync(iniPath)) return { path: iniPath, exists: false, bin: '', sha256: sha256('') };
    const bin = bufferToBinary(fs.readFileSync(iniPath));
    return { path: iniPath, exists: true, bin, sha256: sha256(bin) };
  }

  function persistedFor(entries, ini) {
    const out = new Map();
    const bySection = new Map();
    for (const e of entries) {
      if (!bySection.has(e.section)) bySection.set(e.section, []);
      bySection.get(e.section).push(e);
    }
    for (const [section, list] of bySection) {
      let r;
      try {
        r = readKeys(ini.bin, section, list.map((e) => e.property));
      } catch (err) {
        for (const e of list) out.set(e.id, { status: 'error', code: err.code, error: err.message });
        continue;
      }
      for (const e of list) {
        const v = r.values[e.property];
        if (!ini.exists) out.set(e.id, { status: 'no_ini', value: null, section_exists: false });
        else if (!v.present) out.set(e.id, { status: 'not_set', value: null, section_exists: r.section_exists });
        else {
          const t = parseTyped(e.type, v.raw);
          out.set(e.id, t.ok
            ? { status: 'set', value: t.value, raw: v.raw, section_exists: true }
            : { status: 'unparseable', value: null, raw: v.raw.slice(0, 40), section_exists: true });
        }
      }
    }
    return out;
  }

  async function liveRead(entries, discoverClasses = []) {
    if (!runEditor) return { available: false, reason: 'no editor relay configured' };
    let out;
    try {
      out = await runEditor(buildLiveReadPython(entries, discoverClasses));
    } catch (err) {
      return { available: false, reason: err.message };
    }
    if (!out || out.ok === false || !out.result) {
      return { available: false, reason: out?.error || 'relay returned no result' };
    }
    const map = new Map();
    for (const v of out.result.values || []) map.set(`${v.class_path}|${v.property}`, v);
    return { available: true, map, info: out.result.info || {}, discovered: out.result.discovered || [] };
  }

  function view(entry, persisted, live) {
    const p = persisted.get(entry.id) || { status: 'unknown', value: null };
    let liveVal = { status: 'unavailable', value: null, reason: live.reason };
    if (live.available) {
      const v = live.map.get(`${entry.class_path}|${entry.property}`);
      if (v && v.ok) liveVal = { status: 'read', value: v.value, python_type: v.python_type, support: entry.live_read };
      else liveVal = { status: 'error', value: null, error: v?.error || 'not returned', support: entry.live_read };
    }
    const values = {
      engine_default: entry.engine_default,
      engine_default_source: entry.engine_default_source,
      effective_live: liveVal,
      persisted: p,
    };
    let drift = null;
    if (liveVal.status === 'read' && p.status === 'set' && liveVal.value !== p.value) {
      drift = 'live value differs from the persisted INI value (an unpersisted live change, or the INI was edited after the editor started)';
    }
    return { ...describeEntry(entry), values, drift };
  }

  function filterEntries({ query, category } = {}) {
    const q = String(query || '').trim().toLowerCase();
    const c = String(category || '').trim().toLowerCase();
    return EDITOR_SETTINGS.filter((e) => {
      if (c && e.category !== c) return false;
      if (!q) return true;
      return [e.id, e.property, e.label, e.description, e.section, e.category].some((f) => String(f).toLowerCase().includes(q));
    });
  }

  function resolveVersion(argVersion, liveInfo) {
    if (argVersion) return { version: parseUefnVersion(argVersion), source: 'argument', raw: String(argVersion) };
    if (liveInfo?.engine_version) return { version: parseUefnVersion(liveInfo.engine_version), source: 'live editor', raw: liveInfo.engine_version };
    return { version: '', source: 'unknown' };
  }

  function validatePatches(patches) {
    if (!Array.isArray(patches) || patches.length === 0) {
      throw new IniPatchError('invalid_patch', 'patches must be a non-empty array of { setting, value }');
    }
    if (patches.length > MAX_PATCHES) throw new IniPatchError('invalid_patch', `at most ${MAX_PATCHES} patches per call`);
    const seen = new Set();
    return patches.map((p) => {
      const r = resolveSetting(p?.setting);
      if (r.error) throw new IniPatchError(r.code, r.error, { setting: p?.setting, known: r.known, candidates: r.candidates });
      const e = r.entry;
      if (!e.writable) throw new IniPatchError('read_only', `${e.id} is registered read-only`, { setting: e.id });
      if (seen.has(e.id)) throw new IniPatchError('invalid_patch', `${e.id} is patched twice`);
      seen.add(e.id);
      const raw = formatTyped(e.type, p.value, e.property);
      const hasExpected = Object.prototype.hasOwnProperty.call(p, 'expected');
      if (hasExpected && p.expected !== null && typeof p.expected !== 'boolean') {
        throw new IniPatchError('type_mismatch', `expected for ${e.id} must be true, false or null`);
      }
      return { entry: e, value: p.value, raw, hasExpected, expected: hasExpected ? p.expected : undefined };
    });
  }

  async function evaluate(args, { forApply = false } = {}) {
    const mode = args.mode || 'ini';
    if (!['ini', 'live'].includes(mode)) throw new IniPatchError('invalid_mode', 'mode must be ini or live');
    const project = String(args.project || '').trim();
    if (!project) throw new IniPatchError('project_required', 'project is required: the island name, folder or .uefnproject this change targets');
    const items = validatePatches(args.patches);
    const iniPath = resolveIniPath(args.ini_path, env);
    const ini = readIni(iniPath);
    const entries = items.map((i) => i.entry);
    const persisted = persistedFor(entries, ini);
    const live = await liveRead(entries);
    const running = await detectRunning();
    const ver = resolveVersion(args.uefn_version, live.info);
    const guards = [];
    const block = (check, code, detail) => guards.push({ check, status: 'block', code, detail });
    const warn = (check, detail) => guards.push({ check, status: 'warn', detail });
    const pass = (check, detail) => guards.push({ check, status: 'pass', detail });

    for (const i of items) {
      const p = persisted.get(i.entry.id);
      if (p?.status === 'error') block('ini-syntax', p.code, p.error);
    }

    // Version
    for (const i of items) {
      const vs = versionSupported(i.entry, ver.version);
      if (vs.status === 'verified') pass('version', `${i.entry.id} verified on ${vs.version} (${ver.source})`);
      else if (args.allow_unverified_version) {
        warn('version', `${i.entry.id} is verified on ${i.entry.verified_versions.join(', ')} only; target version is ${vs.version || 'unknown'}. Proceeding because allow_unverified_version=true.`);
      } else if (vs.status === 'mismatch') {
        block('version', 'version_mismatch', `${i.entry.id} is verified on ${i.entry.verified_versions.join(', ')}, not ${vs.version}. The section or key may differ on this version. Pass allow_unverified_version=true only after checking the INI by hand.`);
      } else {
        block('version', 'version_unknown', `UEFN version unknown (editor not reachable and no uefn_version given). Pass uefn_version (for example "42.40"), or allow_unverified_version=true.`);
      }
    }

    if (mode === 'ini') {
      if (running.running === true) {
        if (args.allow_running_editor) warn('editor-closed', 'an editor is running; it may overwrite this INI when it exits and undo the patch. Close the editor and re-check after the next start.');
        else block('editor-closed', 'editor_running', 'an editor is running. A running editor can write its own copy of this INI on exit and silently undo an external patch. Close the editor first, or use mode=live for the running session (not persisted).');
      } else if (running.running === 'unknown') {
        warn('editor-closed', 'could not tell whether an editor is running on this machine. Make sure it is closed before applying.');
      } else pass('editor-closed', 'no editor process found');
    } else {
      if (!live.available) block('live-editor', 'editor_unreachable', `live mode needs the editor relay: ${live.reason}`);
      else {
        const names = liveProjectNames(live.info);
        const wanted = projectNameOf(project);
        if (!names.length) block('project', 'project_unverified', 'the live editor did not report a project name; cannot confirm the target project');
        else if (!names.some((n) => n.toLowerCase() === wanted.toLowerCase())) block('project', 'project_mismatch', `the live editor has ${names[0]} open, not ${wanted}`);
        else pass('project', `live editor project is ${wanted}`);
      }
      for (const i of items) {
        if (i.entry.live_apply === SUPPORT.unsupported) block('live-apply', 'live_unsupported', `${i.entry.id} has no live apply path; use mode=ini with the editor closed`);
        else if (i.entry.live_apply === SUPPORT.experimental) {
          if (args.allow_experimental_live) warn('live-apply', `${i.entry.id} live apply is experimental (setter unverified); result is checked by readback only`);
          else block('live-apply', 'experimental_live', `${i.entry.id} live apply is experimental (setter unverified). Pass allow_experimental_live=true, or use mode=ini with the editor closed.`);
        }
      }
    }

    const rows = items.map((i) => {
      const p = persisted.get(i.entry.id) || { status: 'unknown', value: null };
      const lv = live.available ? live.map.get(`${i.entry.class_path}|${i.entry.property}`) : null;
      const liveValue = lv && lv.ok ? lv.value : null;
      const before = mode === 'ini' ? p.value : liveValue;
      return {
        setting: i.entry.id,
        section: i.entry.section,
        property: i.entry.property,
        type: i.entry.type,
        engine_default: i.entry.engine_default,
        persisted_before: p.value,
        persisted_status: p.status,
        live_before: liveValue,
        before,
        after: i.value,
        change: before === i.value ? 'none' : `${before === null ? '(not set)' : before} -> ${i.value}`,
        diff: mode === 'ini'
          ? (p.status === 'set' && p.value === i.value
            ? null
            : `[${i.entry.section}] ${i.entry.property}=${p.status === 'set' ? p.raw : '(absent)'} -> ${i.entry.property}=${i.raw}`)
          : `${i.entry.class_path}:${i.entry.property} live ${liveValue} -> ${i.value} (not persisted)`,
        experimental: mode === 'live' ? i.entry.live_apply !== SUPPORT.verified : i.entry.ini_patch !== SUPPORT.verified,
      };
    });

    return { mode, project, items, iniPath, ini, persisted, live, running, ver, guards, rows, forApply };
  }

  function guardFailure(ev) {
    const b = ev.guards.find((g) => g.status === 'block');
    return b ? fail(b.code, b.detail, { guards: ev.guards }) : null;
  }

  function newReceiptId() {
    const t = now().getTime().toString(36);
    return `es-${t}-${randomBytes(4).toString('hex')}`;
  }

  function receiptsDir() {
    return join(stateDir, 'receipts');
  }

  function writeJson(path, obj) {
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  }

  function writeIniAtomic(path, bin) {
    fs.mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.uefn-mcp-tmp`;
    fs.writeFileSync(tmp, binaryToBuffer(bin));
    fs.renameSync(tmp, path);
  }

  function loadReceipt(id) {
    if (!RECEIPT_ID.test(String(id || ''))) throw new IniPatchError('invalid_receipt', 'receipt_id is not a valid editor_settings receipt id');
    const path = join(receiptsDir(), `${id}.json`);
    if (!fs.existsSync(path)) throw new IniPatchError('receipt_not_found', `no receipt ${id} under ${receiptsDir()}`);
    return { path, receipt: JSON.parse(String(fs.readFileSync(path, 'utf8'))) };
  }

  return {
    async list(args = {}) {
      const entries = filterEntries(args);
      if (args.category && !CATEGORIES.includes(String(args.category).toLowerCase())) {
        return fail('unknown_category', `unknown category ${args.category}`, { categories: CATEGORIES });
      }
      const iniPath = resolveIniPath(args.ini_path, env);
      const ini = readIni(iniPath);
      const persisted = persistedFor(entries, ini);
      let discoverClasses = [];
      if (args.discover) {
        const extra = Array.isArray(args.classes) ? args.classes.map(String) : [];
        for (const c of extra) {
          if (!/^\/Script\/[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/.test(c)) return fail('invalid_class', `class must look like /Script/Module.Class (got ${c})`);
        }
        discoverClasses = [...new Set([...EDITOR_SETTINGS.map((e) => e.class_path), ...extra])].slice(0, MAX_DISCOVER_CLASSES);
      }
      const live = args.include_live === false && !args.discover
        ? { available: false, reason: 'include_live=false' }
        : await liveRead(entries, discoverClasses);
      const out = {
        ok: true,
        ini: { path: ini.path, exists: ini.exists, note: 'Only registered keys are read from this file; nothing else is returned.' },
        live_editor: live.available
          ? { available: true, uefn_version: parseUefnVersion(live.info.engine_version) || null, project: live.info.project_name || null }
          : { available: false, reason: live.reason },
        categories: CATEGORIES,
        settings: entries.map((e) => view(e, persisted, live)),
      };
      if (args.discover) {
        out.discovered = live.available
          ? (live.discovered || []).map((d) => ({
            class_path: d.class_path,
            error: d.error,
            truncated: d.truncated,
            properties: (d.properties || []).map((p) => {
              const reg = EDITOR_SETTINGS.find((e) => e.class_path === d.class_path && pythonNameFor(e.property) === p.python_name);
              return { ...p, registered: Boolean(reg), setting: reg ? reg.id : null, writable: Boolean(reg && reg.writable) };
            }),
          }))
          : { available: false, reason: live.reason };
        out.discovery_note = 'Reflected discovery lists Python-visible properties of the default object. Values are shown only for bool / int / float. Unregistered properties are read-only and cannot be applied; register and verify one first.';
      }
      return out;
    },

    async get(args = {}) {
      const r = resolveSetting(args.setting);
      if (r.error) return fail(r.code, r.error, { known: r.known, candidates: r.candidates });
      const iniPath = resolveIniPath(args.ini_path, env);
      const ini = readIni(iniPath);
      const persisted = persistedFor([r.entry], ini);
      const live = args.include_live === false ? { available: false, reason: 'include_live=false' } : await liveRead([r.entry]);
      return {
        ok: true,
        ini: { path: ini.path, exists: ini.exists },
        live_editor: live.available
          ? { available: true, uefn_version: parseUefnVersion(live.info.engine_version) || null, project: live.info.project_name || null }
          : { available: false, reason: live.reason },
        setting: view(r.entry, persisted, live),
      };
    },

    async preview(args = {}) {
      const ev = await evaluate(args);
      const blocked = ev.guards.some((g) => g.status === 'block');
      const nextPatches = ev.items.map((i, idx) => ({
        setting: i.entry.id,
        value: i.value,
        expected: ev.rows[idx].before,
      }));
      const next = {
        mode: ev.mode,
        project: ev.project,
        patches: nextPatches,
        ...(ev.mode === 'ini' ? { expected_ini_sha256: ev.ini.sha256 } : {}),
        ...(args.uefn_version ? { uefn_version: args.uefn_version } : {}),
        ...(args.ini_path ? { ini_path: args.ini_path } : {}),
      };
      return {
        ok: true,
        dry_run: true,
        would_apply: !blocked,
        mode: ev.mode,
        project: ev.project,
        uefn_version: ev.ver.version || null,
        uefn_version_source: ev.ver.source,
        editor_running: ev.running.running,
        ini: { path: ev.ini.path, exists: ev.ini.exists, sha256: ev.ini.sha256 },
        changes: ev.rows,
        guards: ev.guards,
        next: blocked ? null : { tool: 'editor_settings_apply', args: next },
        note: ev.mode === 'ini'
          ? 'Nothing written. Apply patches only these keys, keeps every other byte, and is refused if the INI changes after this preview (expected_ini_sha256). The INI is shared by every project this user opens.'
          : 'Nothing changed. Live apply sets the running editor only; it is not persisted and never saves assets.',
      };
    },

    async apply(args = {}) {
      const ev = await evaluate(args, { forApply: true });
      const blocked = guardFailure(ev);
      if (blocked) return blocked;
      const warnings = ev.guards.filter((g) => g.status === 'warn').map((g) => g.detail);
      const receiptId = newReceiptId();
      const receiptPath = join(receiptsDir(), `${receiptId}.json`);

      if (ev.mode === 'live') {
        const missing = ev.items.filter((i) => !i.hasExpected || i.expected === null);
        if (missing.length) return fail('preimage_required', `live apply needs patches[].expected (the live value from editor_settings_preview) for ${missing.map((i) => i.entry.id).join(', ')}`);
        const toSet = ev.items.map((i) => ({ class_path: i.entry.class_path, property: i.entry.property, value: i.value, expected: i.expected }));
        let out;
        try {
          out = await runEditor(buildLiveSetPython(toSet));
        } catch (err) {
          return fail('editor_unreachable', err.message);
        }
        const res = out?.result;
        if (!out || out.ok === false || !res) return fail('live_error', out?.error || 'relay returned no result');
        if (!res.ok) return fail(res.code || 'live_error', res.code === 'stale_preimage' ? 'live value changed since preview; nothing was set' : (res.error || 'live apply failed'), { stale: res.stale });
        const receipt = {
          id: receiptId,
          kind: 'editor_settings',
          version: 1,
          mode: 'live',
          created_at: now().toISOString(),
          project: ev.project,
          uefn_version: ev.ver.version || null,
          items: res.results.map((r, idx) => ({ setting: ev.items[idx].entry.id, class_path: r.class_path, property: r.property, before: r.before, after: r.readback })),
          status: 'applied',
        };
        writeJson(receiptPath, receipt);
        const unverified = res.results.filter((r) => !r.verified);
        return {
          ok: unverified.length === 0,
          code: unverified.length ? 'readback_mismatch' : undefined,
          mode: 'live',
          project: ev.project,
          receipt_id: receiptId,
          receipt_path: receiptPath,
          results: res.results.map((r, idx) => ({ ...r, setting: ev.items[idx].entry.id, experimental: ev.items[idx].entry.live_apply !== SUPPORT.verified })),
          persisted: 'unchanged. Live apply is not persisted; to persist, close the editor and use mode=ini.',
          saved_assets: false,
          warnings,
          rollback: { tool: 'editor_settings_restore', args: { receipt_id: receiptId, project: ev.project } },
        };
      }

      // mode=ini
      const expectedSha = String(args.expected_ini_sha256 || '').trim().toLowerCase();
      if (!expectedSha) return fail('preimage_required', 'expected_ini_sha256 is required; call editor_settings_preview and pass its next.args');
      if (expectedSha !== ev.ini.sha256) {
        return fail('stale_preimage', 'the INI changed since the preview (sha256 differs); nothing was written. Preview again.', { current_sha256: ev.ini.sha256 });
      }
      for (const i of ev.items) {
        if (!i.hasExpected) continue;
        const p = ev.persisted.get(i.entry.id);
        if ((p?.value ?? null) !== i.expected) {
          return fail('stale_preimage', `${i.entry.id} persisted value is ${p?.value ?? null}, not the expected ${i.expected}; nothing was written`);
        }
      }
      const changes = ev.items
        .filter((i) => {
          const p = ev.persisted.get(i.entry.id);
          return !(p?.status === 'set' && p.value === i.value);
        })
        .map((i) => ({ section: i.entry.section, key: i.entry.property, raw: i.raw }));
      if (!changes.length) {
        return { ok: true, mode: 'ini', project: ev.project, changed: false, note: 'every setting already has the requested persisted value; nothing written', ini: { path: ev.ini.path, sha256: ev.ini.sha256 }, warnings };
      }
      let patched;
      try {
        patched = applyPatch(ev.ini.bin, changes);
        const back = revertPatch(patched.text, patched.edits);
        if (back.text !== ev.ini.bin) throw new IniPatchError('self_check_failed', 'revert self-check did not reproduce the original bytes; nothing was written');
      } catch (err) {
        return fail(err.code || 'patch_error', err.message);
      }
      const afterSha = sha256(patched.text);
      const backupPath = ev.ini.exists ? join(receiptsDir(), `${receiptId}.ini.bak`) : null;
      const receipt = {
        id: receiptId,
        kind: 'editor_settings',
        version: 1,
        mode: 'ini',
        created_at: now().toISOString(),
        project: ev.project,
        uefn_version: ev.ver.version || null,
        ini: { path: ev.ini.path, existed: ev.ini.exists, before_sha256: ev.ini.sha256, after_sha256: afterSha },
        edits: patched.edits,
        backup_path: backupPath,
        status: 'pending',
      };
      try {
        writeJson(receiptPath, receipt);
        if (backupPath) {
          fs.writeFileSync(backupPath, binaryToBuffer(ev.ini.bin));
        }
        writeIniAtomic(ev.ini.path, patched.text);
        receipt.status = 'applied';
        writeJson(receiptPath, receipt);
      } catch (err) {
        return fail('write_failed', err.message, { receipt_id: receiptId });
      }
      const re = readIni(ev.ini.path);
      const rb = persistedFor(ev.items.map((i) => i.entry), re);
      const readback = ev.items.map((i) => {
        const p = rb.get(i.entry.id);
        return { setting: i.entry.id, persisted: p?.value ?? null, verified: p?.status === 'set' && p.value === i.value };
      });
      const allVerified = readback.every((r) => r.verified) && re.sha256 === afterSha;
      return {
        ok: allVerified,
        code: allVerified ? undefined : 'readback_mismatch',
        mode: 'ini',
        project: ev.project,
        changed: true,
        receipt_id: receiptId,
        receipt_path: receiptPath,
        backup_path: backupPath,
        ini: { path: ev.ini.path, before_sha256: ev.ini.sha256, after_sha256: re.sha256 },
        diff: ev.rows.map((r) => r.diff).filter(Boolean),
        readback,
        saved_assets: false,
        takes_effect: 'at the next editor start',
        warnings,
        rollback: { tool: 'editor_settings_restore', args: { receipt_id: receiptId, project: ev.project } },
      };
    },

    async restore(args = {}) {
      let loaded;
      try {
        loaded = loadReceipt(args.receipt_id);
      } catch (err) {
        return fail(err.code || 'invalid_receipt', err.message);
      }
      const { path: receiptPath, receipt } = loaded;
      const project = String(args.project || '').trim();
      if (!project) return fail('project_required', 'project is required and must match the receipt');
      if (projectNameOf(project).toLowerCase() !== projectNameOf(receipt.project).toLowerCase()) {
        return fail('project_mismatch', `receipt ${receipt.id} targets ${projectNameOf(receipt.project)}, not ${projectNameOf(project)}`);
      }
      if (receipt.status === 'restored' && !args.force) return fail('already_restored', `receipt ${receipt.id} was already restored at ${receipt.restored_at}`);
      if (receipt.status !== 'applied' && receipt.status !== 'restored' && !args.force) return fail('receipt_incomplete', `receipt ${receipt.id} status is ${receipt.status}; inspect the backup by hand or pass force=true`);

      if (receipt.mode === 'live') {
        if (!runEditor) return fail('editor_unreachable', 'no editor relay configured');
        const live = await liveRead([]);
        if (!live.available) return fail('editor_unreachable', live.reason);
        const names = liveProjectNames(live.info);
        if (!names.some((n) => n.toLowerCase() === projectNameOf(receipt.project).toLowerCase())) {
          return fail('project_mismatch', `the live editor has ${names[0] || 'an unknown project'} open, not ${projectNameOf(receipt.project)}`);
        }
        const toSet = receipt.items.map((i) => ({ class_path: i.class_path, property: i.property, value: i.before, expected: i.after }));
        let out;
        try {
          out = await runEditor(buildLiveSetPython(toSet));
        } catch (err) {
          return fail('editor_unreachable', err.message);
        }
        const res = out?.result;
        if (!out || out.ok === false || !res) return fail('live_error', out?.error || 'relay returned no result');
        if (!res.ok) return fail(res.code || 'live_error', res.code === 'stale_preimage' ? 'live value changed since apply; nothing was restored' : (res.error || 'live restore failed'), { stale: res.stale });
        receipt.status = 'restored';
        receipt.restored_at = now().toISOString();
        writeJson(receiptPath, receipt);
        return { ok: res.results.every((r) => r.verified), mode: 'live', receipt_id: receipt.id, results: res.results, saved_assets: false };
      }

      const running = await detectRunning();
      if (running.running === true && !args.allow_running_editor) {
        return fail('editor_running', 'an editor is running; it can overwrite this INI on exit. Close it first, or pass allow_running_editor=true.');
      }
      let cur;
      try {
        cur = readIni(receipt.ini.path);
      } catch (err) {
        return fail(err.code || 'read_failed', err.message);
      }
      let nextBin;
      if (args.use_full_backup) {
        if (!receipt.backup_path || !fs.existsSync(receipt.backup_path)) return fail('no_backup', 'this receipt has no full-file backup (the INI did not exist before apply)');
        if (cur.sha256 !== receipt.ini.after_sha256 && !args.force) {
          return fail('stale_preimage', 'the INI changed after apply; a full-file restore would discard those changes. Use the scoped restore (default), or force=true.');
        }
        nextBin = bufferToBinary(fs.readFileSync(receipt.backup_path));
      } else {
        try {
          nextBin = revertPatch(cur.bin, receipt.edits, { force: Boolean(args.force) }).text;
        } catch (err) {
          return fail(err.code || 'restore_error', err.message);
        }
      }
      const preRestore = join(receiptsDir(), `${receipt.id}.pre-restore.ini.bak`);
      try {
        if (cur.exists) fs.writeFileSync(preRestore, binaryToBuffer(cur.bin));
        writeIniAtomic(receipt.ini.path, nextBin);
      } catch (err) {
        return fail('write_failed', err.message);
      }
      const re = readIni(receipt.ini.path);
      const readback = receipt.edits.map((ed) => {
        const r = readKeys(re.bin, ed.section, [ed.key]).values[ed.key];
        const ok = ed.before.present ? (r.present && r.raw === ed.before.raw) : !r.present;
        return { section: ed.section, key: ed.key, restored_to: ed.before.present ? ed.before.raw : '(absent)', verified: ok };
      });
      receipt.status = 'restored';
      receipt.restored_at = now().toISOString();
      writeJson(receiptPath, receipt);
      return {
        ok: readback.every((r) => r.verified),
        mode: 'ini',
        receipt_id: receipt.id,
        ini: { path: receipt.ini.path, sha256: re.sha256 },
        byte_identical_to_preimage: re.sha256 === receipt.ini.before_sha256,
        pre_restore_backup: cur.exists ? preRestore : null,
        readback,
        saved_assets: false,
        takes_effect: 'at the next editor start',
      };
    },
  };
}
