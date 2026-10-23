// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Studio skill sync: write the caller's studio + project skills (hosted
// studio_skill_sync manifest) into the Claude Code and Codex skill folders so
// they show up as native skills, labeled by studio/project.
//
// Safety:
// - Only folders that carry our marker file (.uefnmcp-studio.json) are ever
//   rewritten or removed. A folder with the same name but no marker is left
//   alone and reported as a conflict.
// - Folders for a studio are removed when the hosted manifest stops listing
//   them (deleted/revoked) or when the hosted side reports the org revoked.
// - Nothing studio-specific ships in this package; content comes from the
//   signed-in account at sync time.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join, resolve, sep } from 'path';

export const MARKER = '.uefnmcp-studio.json';
export const DESCRIPTION_MAX = 500; // Codex 500, Claude Code 1024
export const DIR_RE = /^uefnmcp-(studio|project)-[a-z0-9-]{1,56}$/;

/** Default skill roots. UEFNMCP_STUDIO_SKILL_TARGETS=claude,codex,<abs path> overrides. */
export function resolveTargets(raw = process.env.UEFNMCP_STUDIO_SKILL_TARGETS, env = process.env) {
  const claude = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills');
  const codex = join(env.CODEX_HOME || join(homedir(), '.codex'), 'skills');
  const list = String(raw ?? 'claude,codex').split(',').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const t of list) {
    if (t === 'claude') out.push({ client: 'claude', root: claude });
    else if (t === 'codex') out.push({ client: 'codex', root: codex });
    else if (t === 'none' || t === '0') return [];
    else out.push({ client: 'custom', root: resolve(t) });
  }
  return out;
}

function yamlString(s) {
  return JSON.stringify(String(s ?? '').replace(/[\r\n]+/g, ' ').trim());
}

/** SKILL.md text for one manifest entry. Core safety preamble always leads. */
export function renderSkillMd(entry, manifest) {
  const preamble = manifest.safety_preamble || 'Core uefnmcp safety rules apply first and win on conflict.';
  const members = Array.isArray(entry.members) && entry.members.length
    ? `\n\nBundle members (load each): ${entry.members.map((m) => `\`${m}\``).join(', ')}\n` : '';
  return [
    '---',
    `name: ${entry.dir}`,
    `description: ${yamlString(String(entry.description || `[${entry.label}] ${entry.title || entry.key}`).replace(/[\r\n]+/g, ' ').trim().slice(0, DESCRIPTION_MAX))}`,
    '---',
    '',
    `> ${preamble}`,
    '',
    `# [${entry.label}] ${entry.title || entry.key}`,
    '',
    String(entry.body || '').trim() + members,
    '',
    '---',
    `Managed by uefn-mcp (studio skill \`${entry.key}\`, ${entry.scope === 'studio' ? 'studio' : 'project'} scope, v${entry.version}). ` +
      'Local edits are overwritten on the next sync. Change it with studio_skill_upsert (dry_run first) or in the uefnmcp portal; private to this studio.',
    '',
  ].join('\n');
}

function readMarker(dir) {
  try { return JSON.parse(readFileSync(join(dir, MARKER), 'utf8')); } catch { return null; }
}

/** Existing folders in one root: [{dir, marker|null}] for names that look like ours. */
export function scanRoot(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('uefnmcp-'))
    .map((d) => ({ dir: d.name, marker: readMarker(join(root, d.name)) }));
}

/** Pure plan: what to write, keep, remove, and which names conflict with unmanaged folders. */
export function planSync(manifest, existing) {
  const byDir = new Map(existing.map((e) => [e.dir, e]));
  const wanted = new Map();
  for (const s of manifest.skills || []) if (DIR_RE.test(String(s.dir || ''))) wanted.set(s.dir, s);
  const revoked = new Set(manifest.revoked_orgs || []);
  const write = [], keep = [], conflicts = [], remove = [];
  const dropped = (manifest.skills || []).filter((s) => !DIR_RE.test(String(s.dir || ''))).map((s) => ({ key: s.key, scope: s.scope, dir: s.dir, reason: 'unsafe folder name' }));
  for (const [dir, s] of wanted) {
    const have = byDir.get(dir);
    if (have && !have.marker) { conflicts.push(dir); continue; }
    if (have?.marker && have.marker.org_id !== manifest.org_id) { conflicts.push(dir); continue; }
    if (have?.marker?.sha256 === s.sha256 && have.marker.version === s.version) keep.push(dir);
    else write.push(s);
  }
  for (const e of existing) {
    if (!e.marker || wanted.has(e.dir)) continue;
    if (e.marker.org_id === manifest.org_id || revoked.has(e.marker.org_id)) remove.push(e.dir);
  }
  return { write, keep, remove, conflicts, dropped };
}

function safeChild(root, dir) {
  if (!DIR_RE.test(dir)) throw new Error(`refusing unsafe skill folder name: ${dir}`);
  const p = resolve(root, dir);
  if (!p.startsWith(resolve(root) + sep)) throw new Error(`refusing path outside skills root: ${dir}`);
  return p;
}

export function applyPlan(root, plan, manifest, { dryRun = false, now = new Date().toISOString() } = {}) {
  if (dryRun) return;
  for (const s of plan.write) {
    const p = safeChild(root, s.dir);
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, 'SKILL.md'), renderSkillMd(s, manifest));
    writeFileSync(join(p, MARKER), JSON.stringify({ org_id: manifest.org_id, studio: manifest.studio, key: s.key, scope: s.scope, kind: s.kind, version: s.version, sha256: s.sha256, synced_at: now }, null, 2));
  }
  for (const dir of plan.remove) {
    const p = safeChild(root, dir);
    if (readMarker(p)) rmSync(p, { recursive: true, force: true });
  }
}

/** Unwrap a callHostedMcp result: MCP content text → dispatcher JSON → .result. */
export function manifestFromHosted(hosted) {
  if (!hosted?.ok) return { error: hosted?.error || 'hosted call failed', hint: hosted?.hint };
  const text = hosted.result?.content?.find?.((c) => c.type === 'text')?.text;
  let parsed;
  try { parsed = typeof text === 'string' ? JSON.parse(text) : hosted.result; } catch { return { error: 'hosted manifest was not JSON' }; }
  if (parsed?.error) return { error: parsed.error?.message || String(parsed.error) };
  const m = parsed?.result ?? parsed;
  if (!m || !Array.isArray(m.skills) || !m.org_id) return { error: 'hosted manifest missing skills/org_id (server too old?)' };
  return { manifest: m };
}

/**
 * Sync once. `callHosted(tool, args)` is callHostedMcp. Returns a per-target report.
 */
export async function syncStudioSkills({ callHosted, targets = resolveTargets(), dryRun = false, orgId } = {}) {
  if (!targets.length) return { ok: true, skipped: 'no targets (UEFNMCP_STUDIO_SKILL_TARGETS=none)' };
  const known = new Set();
  for (const t of targets) for (const e of scanRoot(t.root)) if (e.marker?.org_id) known.add(e.marker.org_id);
  const first = manifestFromHosted(await callHosted('studio_skill_sync', { known_orgs: [...known], ...(orgId ? { org_id: orgId } : {}) }));
  if (!first.manifest) return { ok: false, error: first.error, hint: first.hint };
  // Every studio the user belongs to, not only the default one (unless one was asked for).
  const manifests = [first.manifest];
  const errors = [];
  if (!orgId) {
    for (const o of first.manifest.member_orgs || []) {
      if (!o?.org_id || o.org_id === first.manifest.org_id) continue;
      const r = manifestFromHosted(await callHosted('studio_skill_sync', { org_id: o.org_id, known_orgs: [...known] }));
      if (r.manifest) manifests.push(r.manifest); else errors.push({ org_id: o.org_id, error: r.error });
    }
  }
  const studios = [];
  for (const manifest of manifests) {
    const report = [];
    for (const t of targets) {
      const plan = planSync(manifest, scanRoot(t.root));
      applyPlan(t.root, plan, manifest, { dryRun });
      report.push({ client: t.client, root: t.root, written: plan.write.map((s) => s.dir), unchanged: plan.keep.length, removed: plan.remove, conflicts: plan.conflicts, dropped: plan.dropped });
    }
    studios.push({ studio: manifest.studio, org_id: manifest.org_id, role: manifest.role,
      project: manifest.project?.display_name || null, skills: manifest.skills.length,
      studio_tools: (manifest.tools || []).map((x) => x.name), targets: report });
  }
  return {
    ok: true, dry_run: dryRun, ...studios[0], studios, errors,
    note: 'Claude Code and Codex pick up new skill folders on the next session (or /skills reload). Studio tools come from the hosted MCP tools/list as studio__<name>. Only published versions sync; proposals never do.',
  };
}

/**
 * Background sync at client start ("agent refresh"). Never prompts a sign-in:
 * only runs when a stored OAuth token or HOSTED_MCP_KEY already exists.
 */
export async function startupStudioSkillSync({ env = process.env, signedIn, callHosted, log = (m) => process.stderr.write(`${m}\n`) } = {}) {
  if (env.UEFNMCP_STUDIO_SKILL_SYNC === '0' || env.HOSTED_MCP_URL === '') return { ok: true, skipped: 'disabled' };
  if (!signedIn()) return { ok: true, skipped: 'not signed in' };
  try {
    const r = await syncStudioSkills({ callHosted });
    if (r.ok && r.targets) {
      for (const st of r.studios || []) {
        const n = st.targets.reduce((a, t) => a + t.written.length + t.removed.length + t.dropped.length, 0);
        if (n) log(`uefn-mcp: studio skills synced (${st.studio}): ${st.targets.map((t) => `${t.client} +${t.written.length} -${t.removed.length}${t.dropped.length ? ` dropped ${t.dropped.length}` : ''}`).join(', ')}`);
      }
    }
    return r;
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}
