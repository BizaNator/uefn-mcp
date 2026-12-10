// Bounded local layout discovery: island + one level of its Plugins folder.
import { readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';

const directory = path => { try { return statSync(path).isDirectory(); } catch { return false; } };
export function resolveProjectLayout({ projectPath, verseRoot, contentRoot, env = process.env } = {}) {
  projectPath ??= env.UEFN_PROJECT_PATH;
  verseRoot ??= env.UEFN_PROJECT_ROOT;
  contentRoot ??= env.UEFN_CONTENT_ROOT;
  const raw = String(projectPath || '').trim();
  verseRoot = String(verseRoot || '').trim();
  contentRoot = String(contentRoot || '').trim();
  const project = raw ? resolve(extname(raw).toLowerCase() === '.uefnproject' ? dirname(raw) : raw) : null;
  const content = contentRoot ? resolve(contentRoot) : project ? join(project, 'Content') : null;
  const base = { projectPath: project, contentRoot: content, candidates: [] };
  const resolved = (path, source) => ({ ...base, status: 'resolved', verseRoot: path, source, exists: directory(path) });
  if (verseRoot && String(verseRoot).trim()) return resolved(resolve(verseRoot), 'explicit_verse_root');
  if (contentRoot && String(contentRoot).trim()) return resolved(join(content, 'Verse'), 'explicit_content_root');
  if (!project) return { ...base, status: 'unconfigured', verseRoot: null, source: null };
  const standard = join(content, 'Verse');
  if (directory(standard)) return resolved(standard, 'standard');
  const plugins = join(project, 'Plugins');
  const candidates = [];
  try { if (directory(plugins)) for (const child of readdirSync(plugins, { withFileTypes: true })) {
    if (!child.isDirectory() || child.isSymbolicLink()) continue;
    const root = join(plugins, child.name);
    // A project-owned plugin has a local descriptor and its own Verse folder.
    if (directory(join(root, 'Content', 'Verse')) && readdirSync(root, { withFileTypes: true })
      .some(file => file.isFile() && file.name.toLowerCase().endsWith('.uplugin'))) candidates.push(join(root, 'Content', 'Verse'));
  } } catch (error) {
    return { ...base, status: 'unavailable', verseRoot: null, source: null, candidates,
      error: `Cannot inspect project plugin roots (${error.code || 'filesystem_error'}).` };
  }
  candidates.sort();
  if (candidates.length === 1) return { ...resolved(candidates[0], 'owned_plugin'),
    contentRoot: dirname(candidates[0]), candidates };
  if (candidates.length > 1) return { ...base, status: 'ambiguous', verseRoot: null, source: null, candidates,
    error: 'Multiple project-owned plugin Verse roots; set --verse-root or UEFN_PROJECT_ROOT explicitly.' };
  return resolved(standard, 'standard_fallback');
}

export function requireProjectLayout(options) {
  const layout = resolveProjectLayout(options);
  if (['ambiguous', 'unavailable'].includes(layout.status)) throw new Error(`${layout.error} Candidates: ${layout.candidates.join(', ')}`);
  return layout;
}
