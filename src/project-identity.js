// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Canonical project identity for hosted calls.
//
// Agents must never invent a project name or use their own client name
// ("uefn-mcp", a chat app, "smoke") as one. This module reads the open
// island instead and the hosted client sends the result on every call in the
// x-uefnmcp-project header. The hosted side dedupes aliases and keys
// per-project usage and studio/project skills off it.
//
// Detection order (first hit per field wins):
//   1. User overrides: UEFN_PROJECT_GUID, UEFN_ISLAND_CODE, UEFN_PROJECT_DISPLAY_NAME
//      (set by the person, e.g. the island code copied from Creator Portal).
//   2. The .uefnproject file (UEFN_PROJECT_PATH, or the project_dir the live
//      editor reported through get_project_info): GUID-like id, title/name,
//      island code if present.
//   3. The live editor's project name (content root of the open world).
//   4. The .uefnproject file name / island folder name.
// Nothing is sent when nothing is found. No paths are ever sent.
//
// UEFN team (epic_team): UEFN logs, each time a project opens,
//   LogValkyrie: Ensuring project <Name> (id: <projectId>) in team [<team>]
// where <projectId> equals bindings.projectId in the .uefnproject. The newest
// such line for this project gives the team. `[None]` (a personal project,
// also a Perforce-shared one) sends nothing. UEFN_EPIC_TEAM /
// UEFN_EPIC_TEAM_NAME override it, for example so a Perforce crew whose seats
// each own a copy can share one label. The team is an organizing rule, not a
// permission: the hosted side files a new project into a Studio this account
// owns or edits that groups the team, else adds the team as a group to the
// account's default (or only) Studio, else makes a Studio for the account.
// A team never adds this account to anyone's Studio; that takes an invite.

import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'fs';
import { basename, extname, join, resolve } from 'path';

export const PROJECT_HEADER = 'x-uefnmcp-project';

const ID_KEYS = ['projectguid', 'projectid', 'guid', 'id', 'uefnprojectid'];
const NAME_KEYS = ['title', 'projectname', 'friendlyname', 'displayname', 'name'];
const CODE_KEYS = ['islandcode', 'mnemonic', 'linkcode', 'code'];

const BOGUS = /^(?:uefn-?mcp(?:[-_ ].*)?|uefnmcp(?:[-_ ].*)?|grok(?:[-_ ].*)?|claude(?:[-_ ]?(?:code|desktop|ai))?|cursor|chatgpt|openai|codex|copilot|gemini|windsurf|cline|mcp(?:[-_ ]?client)?|client|agent|smoke(?:[-_ ]?test)?|test|default|untitled|project|fortnitegame)$/i;

export function isBogusProjectLabel(raw) {
  const s = String(raw ?? '').trim();
  return !s || BOGUS.test(s) || /(?:^|[-_ ])smoke(?:$|[-_ ])/i.test(s);
}

export function normalizeGuid(raw) {
  const hex = String(raw ?? '').toLowerCase().replace(/[{}\-\s]/g, '');
  return /^[0-9a-f]{32}$/.test(hex) && !/^0+$/.test(hex) ? hex : '';
}

export function normalizeIslandCode(raw) {
  const m = /(\d{4})[-\s]?(\d{4})[-\s]?(\d{4})/.exec(String(raw ?? ''));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

function cleanName(raw) {
  let s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (/[\\/]/.test(s) || /^[a-z]:/i.test(s)) s = s.split(/[\\/]+/).filter(Boolean).pop() || '';
  return s.replace(/\.(uefnproject|uproject)$/i, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** Case-insensitive, shallow-then-one-level-deep field lookup in parsed JSON. */
function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';
  const scan = (o) => {
    for (const [k, v] of Object.entries(o)) {
      if (keys.includes(k.toLowerCase().replace(/[_\s-]/g, '')) && (typeof v === 'string' || typeof v === 'number')) return String(v);
    }
    return '';
  };
  const top = scan(obj);
  if (top) return top;
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const hit = scan(v);
      if (hit) return hit;
    }
  }
  return '';
}

/** Find the single .uefnproject for a folder or file path. Null when ambiguous or missing. */
export function findProjectFile(projectPath, io = {}) {
  const exists = io.existsSync || existsSync;
  const readdir = io.readdirSync || readdirSync;
  const stat = io.statSync || statSync;
  if (!projectPath || !String(projectPath).trim()) return null;
  const raw = resolve(String(projectPath).trim());
  try {
    if (!exists(raw)) return null;
    if (!stat(raw).isDirectory()) return extname(raw).toLowerCase() === '.uefnproject' ? raw : null;
    const files = readdir(raw).filter((f) => String(f).toLowerCase().endsWith('.uefnproject'));
    return files.length === 1 ? join(raw, files[0]) : null;
  } catch {
    return null;
  }
}

/** Parse a .uefnproject body. UEFN writes JSON; unknown shapes fall back to the file name. */
export function parseProjectFile(text, fileName = '') {
  let json = null;
  try { json = JSON.parse(String(text || '')); } catch { json = null; }
  const out = { source: 'uefnproject' };
  if (json) {
    const guid = normalizeGuid(pick(json, ID_KEYS));
    if (guid) out.uefn_project_id = guid;
    const name = cleanName(pick(json, NAME_KEYS));
    if (name && !isBogusProjectLabel(name)) out.name = name;
    const code = normalizeIslandCode(pick(json, CODE_KEYS));
    if (code) out.island_code = code;
  }
  if (!out.name && fileName) {
    const n = cleanName(basename(fileName));
    if (n && !isBogusProjectLabel(n)) { out.name = n; if (!out.uefn_project_id) out.source = 'folder'; }
  }
  return out;
}

const TEAM_LINE_RE = /Ensuring project .*? \(id: \{?([0-9a-fA-F-]{32,36})\}?\) in team \[([^\]\r\n]*)\]/g;
const GUID_IN_RE = /\{?([0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12})\}?/;
const TEAM_TAIL_BYTES = 8 * 1024 * 1024;

/** Turn the text inside `in team [...]` into { epic_team, epic_team_name }; '' fields for None. */
export function parseTeamLabel(raw) {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s || /^(?:none|null|n\/a|-)$/i.test(s)) return { epic_team: '', epic_team_name: '' };
  const g = GUID_IN_RE.exec(s);
  if (g) {
    const name = s.replace(g[0], '').replace(/[()\[\]:,|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    return { epic_team: normalizeGuid(g[1]), epic_team_name: name };
  }
  return { epic_team: s.slice(0, 96), epic_team_name: '' };
}

/**
 * Newest `in team [...]` for this project id in the given log text.
 * Returns null when the text never mentions the project.
 */
export function teamFromLogText(text, projectId) {
  const want = normalizeGuid(projectId);
  if (!want) return null;
  let hit = null;
  TEAM_LINE_RE.lastIndex = 0;
  for (let m; (m = TEAM_LINE_RE.exec(String(text || ''))); ) {
    if (normalizeGuid(m[1]) === want) hit = parseTeamLabel(m[2]);
  }
  return hit;
}

function editorLogsDir(env) {
  if (env?.UEFN_LOG_DIR) return env.UEFN_LOG_DIR;
  return env?.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'UnrealEditorFortnite', 'Saved', 'Logs') : '';
}

function readTail(file, io) {
  if (io.readFileSync) return String(io.readFileSync(file, 'utf8'));
  const size = statSync(file).size;
  const start = Math.max(0, size - TEAM_TAIL_BYTES);
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Team for a project from the newest editor logs (newest first, up to 6 files). */
export function teamFromEditorLogs(projectId, { env = process.env, io = {} } = {}) {
  const dir = editorLogsDir(env);
  if (!dir || !normalizeGuid(projectId)) return null;
  const readdir = io.readdirSync || readdirSync;
  const stat = io.statSync || statSync;
  let files = [];
  try {
    files = readdir(dir)
      .filter((n) => /^UnrealEditorFortnite.*\.log$/i.test(String(n)))
      .map((n) => { const f = join(dir, n); let t = 0; try { t = stat(f).mtimeMs || 0; } catch { t = 0; } return { f, t }; })
      .sort((a, b) => b.t - a.t)
      .slice(0, 6);
  } catch {
    return null;
  }
  for (const { f } of files) {
    let text = '';
    try { text = readTail(f, io); } catch { continue; }
    const hit = teamFromLogText(text, projectId);
    if (hit) return hit;
  }
  return null;
}

let editorHint = null; // { project_dir, project_name } from get_project_info
let cache = null;

export function noteEditorProjectInfo(info) {
  if (!info || typeof info !== 'object') return;
  const next = { project_dir: String(info.project_dir || ''), project_name: String(info.project_name || '') };
  if (!editorHint || editorHint.project_dir !== next.project_dir || editorHint.project_name !== next.project_name) {
    editorHint = next;
    cache = null;
  }
}

/** Project folder the live editor last reported (get_project_info), or ''. */
export function editorProjectDir() {
  return editorHint?.project_dir || '';
}

export function resetProjectIdentity() {
  editorHint = null;
  cache = null;
}

export function detectProjectIdentity({ env = process.env, io = {}, editor = editorHint } = {}) {
  const read = io.readFileSync || readFileSync;
  const claim = {};
  const sources = [];
  const file = findProjectFile(env.UEFN_PROJECT_PATH, io) || (editor?.project_dir ? findProjectFile(editor.project_dir, io) : null);
  if (file) {
    let text = '';
    try { text = read(file, 'utf8'); } catch { text = ''; }
    const parsed = parseProjectFile(text, file);
    Object.assign(claim, Object.fromEntries(Object.entries(parsed).filter(([k]) => k !== 'source')));
    claim.source = parsed.source;
    sources.push(parsed.source);
  }
  if (!claim.name && editor?.project_name && !isBogusProjectLabel(editor.project_name)) {
    claim.name = cleanName(editor.project_name);
    claim.source = claim.source || 'editor';
    sources.push('editor');
  }
  const guid = normalizeGuid(env.UEFN_PROJECT_GUID);
  if (guid) { claim.uefn_project_id = guid; sources.push('env'); }
  const code = normalizeIslandCode(env.UEFN_ISLAND_CODE);
  if (code) { claim.island_code = code; sources.push('env'); }
  const display = cleanName(env.UEFN_PROJECT_DISPLAY_NAME);
  if (display && !isBogusProjectLabel(display)) { claim.name = display; claim.source = 'creator_portal'; sources.push('env'); }
  if (!claim.uefn_project_id && !claim.island_code && !claim.name) return null;
  const envTeam = parseTeamLabel(env.UEFN_EPIC_TEAM);
  if (envTeam.epic_team) {
    claim.epic_team = envTeam.epic_team;
    const n = cleanName(env.UEFN_EPIC_TEAM_NAME) || envTeam.epic_team_name;
    if (n) claim.epic_team_name = n;
    sources.push('env');
  } else if (claim.uefn_project_id) {
    const logTeam = teamFromEditorLogs(claim.uefn_project_id, { env, io });
    if (logTeam?.epic_team) {
      claim.epic_team = logTeam.epic_team;
      if (logTeam.epic_team_name) claim.epic_team_name = logTeam.epic_team_name;
      sources.push('editor_log');
    }
  }
  return { ...claim, detected_from: [...new Set(sources)] };
}

/** Cached claim for this process (cleared when the editor reports a different project). */
let cacheAt = 0;
const TEAM_RECHECK_MS = 60_000;

export function currentProjectIdentity(opts) {
  // The team line is logged when the project opens, which can be after this
  // process first looked. A cached claim without a team is re-read once a minute.
  const stale = cache && !cache.epic_team && cache.uefn_project_id && Date.now() - cacheAt > TEAM_RECHECK_MS;
  if (cache === null || opts || stale) {
    const found = detectProjectIdentity(opts);
    if (opts) return found;
    cache = found || false;
    cacheAt = Date.now();
  }
  return cache || null;
}

/** Header value: URL-encoded JSON without the local-only detected_from list. */
export function projectHeaderValue(claim = currentProjectIdentity()) {
  if (!claim) return '';
  const { detected_from: _ignored, ...wire } = claim;
  return encodeURIComponent(JSON.stringify(wire));
}
