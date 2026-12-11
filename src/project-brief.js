import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { callHostedMcp } from './hosted-mcp-client.js';
import { currentProjectIdentity } from './project-identity.js';
import { resolveProjectLayout } from './project-layout.js';

const MAX_DIGEST_BYTES = 1536;

function versionedBrief(value) {
  return value && Number.isSafeInteger(value.version) && value.version >= 0
    && typeof value.scope === 'string' && value.scope.length > 0 && value.scope.length <= 160
    && typeof value.digest === 'string' && Buffer.byteLength(value.digest) <= MAX_DIGEST_BYTES;
}

async function safeStat(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function resultRecord(call) {
  const structured = call?.result?.structuredContent;
  if (structured) return structured;
  const text = call?.result?.content?.find(block => block.type === 'text')?.text;
  try { return JSON.parse(text); } catch { return null; }
}

/** Check once per client boot, using existing authentication without opening a login. */
export async function syncProjectBrief({ env = process.env, identity = currentProjectIdentity, call = callHostedMcp } = {}) {
  const root = resolveProjectLayout({ env }).projectPath;
  if (!root) return { status: 'unconfigured' };
  const claim = identity({ env });
  const projectId = env.UEFN_HOSTED_PROJECT_ID || claim?.uefn_project_id || claim?.island_code || claim?.name;
  if (!projectId) return { status: 'unconfigured' };
  const orgId = env.UEFN_HOSTED_ORG_ID;
  const dir = join(root, '.uefn-mcp');
  const file = join(dir, 'brief.json');
  const dirStat = await safeStat(dir);
  if (dirStat && !dirStat.isDirectory()) return { status: 'unavailable' };
  const fileStat = await safeStat(file);
  if (fileStat && !fileStat.isFile()) return { status: 'unavailable' };
  let prior;
  if (fileStat && fileStat.size <= 4096) {
    try { prior = JSON.parse(await readFile(file, 'utf8')); }
    catch { /* Replace an invalid cache on the next successful read. */ }
  }
  const previous = versionedBrief(prior) ? { if_version: prior.version, if_scope: prior.scope } : {};
  const result = await call('studio_brief_get', {
    project_id: projectId, ...(orgId ? { org_id: orgId } : {}), ...previous,
  }, { oauth: { interactive: false }, timeoutMs: 5000 });
  if (!result.ok) return { status: 'unavailable' };
  const value = resultRecord(result);
  if (value?.status === 'unchanged' && prior && value.scope === prior.scope && value.version === prior.version) {
    return { status: 'unchanged' };
  }
  if (value?.status !== 'ok' || !versionedBrief(value)) return { status: 'unavailable' };
  if (!dirStat) await mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (!(await safeStat(dir))?.isDirectory()) return { status: 'unavailable' };
  const temp = join(dir, `brief.${randomUUID()}.tmp`);
  try {
    const { scope, version, digest } = value;
    await writeFile(temp, JSON.stringify({ scope, version, digest }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  return { status: 'updated' };
}
