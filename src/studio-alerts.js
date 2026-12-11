/**
 * Studio asset alerts from this client (hosted tool studio_alert_raise).
 *
 * When the editor log shows an Epic Content Moderation rejection for an asset,
 * the moderation gate raises an alert in the Studio that holds this project, so
 * the Portal pops it up for the people and every other agent in the Studio sees
 * it on its next Studio call. Only an existing sign-in is used (HOSTED_MCP_KEY
 * or a stored OAuth token): a background scan never opens a browser. Never
 * throws; every failure comes back as a reason.
 *
 * On Windows the same finding also shows a toast on this PC (built-in Windows
 * notifications through PowerShell, no module needed).
 */
import { createHash } from 'node:crypto';
import { spawn as spawnAsync } from 'node:child_process';
import { statSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { callHostedMcp } from './hosted-mcp-client.js';
import { detectProjectIdentity } from './project-identity.js';

const OFF = new Set(['0', 'false', 'off', 'no']);
const isOff = (v) => OFF.has(String(v ?? '').trim().toLowerCase());

/** UEFN_STUDIO_ALERTS=0 stops this client raising Studio alerts. */
export function studioAlertsOff(env = process.env) {
  return isOff(env?.UEFN_STUDIO_ALERTS);
}

/** UEFN_MODERATION_TOAST=0 stops the Windows toast. */
export function toastOff(env = process.env) {
  return isOff(env?.UEFN_MODERATION_TOAST);
}

/** The hosted tool's payload: structuredContent, else the JSON text of the first content item. */
export function hostedPayload(call) {
  const r = call?.result;
  if (r && typeof r === 'object' && r.structuredContent && typeof r.structuredContent === 'object') return r.structuredContent;
  const text = Array.isArray(r?.content) ? r.content.find((c) => c?.type === 'text')?.text : undefined;
  if (typeof text !== 'string') return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** The asset path as the editor names it: /<Island>/Folder/Asset (no .uasset). */
export function assetPath(rel, island = '') {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.uasset$/i, '');
  const mount = island ? path.basename(island) : '';
  if (!mount || clean.startsWith(`${mount}/`)) return `/${clean}`;
  return `/${mount}/${clean}`;
}

function assetSize(island, rel) {
  if (!island) return undefined;
  for (const base of [path.join(island, 'Plugins', path.basename(island), 'Content'), path.join(island, 'Content')]) {
    try {
      const st = statSync(path.join(base, String(rel || '')));
      if (st.isFile()) return st.size;
    } catch { /* not here */ }
  }
  return undefined;
}

/** The same finding on the same PC always gets the same request_id, so a retry never adds a second alert. */
export function alertRequestId(host, rel, line) {
  return `mod-${createHash('sha256').update(`${host}\n${rel}\n${line}`, 'utf8').digest('hex').slice(0, 40)}`;
}

/**
 * Build the studio_alert_raise arguments for each NEW rejection the log scan found.
 * Unreviewed lines name no asset and are left to the agent's own message.
 */
export function alertArgs(found, { island = '', state, host = hostname(), orgId, projectId } = {}) {
  const out = [];
  const seen = new Set();
  for (const [kind, rel, line] of found || []) {
    if (kind !== 'rejection' || !rel || seen.has(rel)) continue;
    seen.add(rel);
    const lines = (state?.rejections?.[rel]?.lines || [String(line || '')]).map((l) => String(l).slice(0, 600)).slice(-20);
    const size = assetSize(island, rel);
    out.push({
      org_id: orgId,
      project_id: projectId,
      request_id: alertRequestId(host, rel, String(line || '')),
      kind: 'moderation',
      asset: assetPath(rel, island).slice(0, 400),
      summary: `Epic Content Moderation rejected this asset in the editor log on ${host}. Stop every upload that creates a private code until it is changed and the alert is resolved.`.slice(0, 600),
      log_lines: lines,
      ...(size !== undefined ? { size_bytes: size } : {}),
      machine: String(host).slice(0, 80),
    });
  }
  return out;
}

const NOT_ENROLLED = /not enrolled|studio_agent_enroll/i;

/**
 * Raise a Studio alert for each new rejection. Resolves to
 * { raised: [{asset, alert_id, repeated}], skipped?: reason, errors: [] }.
 */
export async function raiseStudioAlerts(found, {
  island = '',
  state,
  env = process.env,
  call = callHostedMcp,
  host = hostname(),
  identify = detectProjectIdentity,
} = {}) {
  const errors = [];
  try {
    if (studioAlertsOff(env)) return { raised: [], skipped: 'UEFN_STUDIO_ALERTS=0', errors };
    if (!(found || []).some(([kind]) => kind === 'rejection')) return { raised: [], skipped: 'no new rejection', errors };
    const claim = identify({ env: { ...env, UEFN_PROJECT_PATH: island || env.UEFN_PROJECT_PATH || '' } });
    if (!claim) return { raised: [], skipped: 'no project identity', errors };
    const { detected_from: _local, ...project } = claim;
    // A background scan uses an existing sign-in only.
    const opts = { oauth: { interactive: false }, timeoutMs: 15_000 };
    const orgHint = String(env.UEFN_HOSTED_ORG_ID || '').trim();
    const identified = await call('project_identify', { ...(orgHint ? { org_id: orgHint } : {}), project }, opts);
    if (!identified?.ok) return { raised: [], skipped: `project_identify: ${identified?.error || 'failed'}`, errors };
    const id = hostedPayload(identified);
    const orgId = typeof id.org_id === 'string' ? id.org_id : '';
    const projectId = typeof id.project?.canonical_id === 'string' ? id.project.canonical_id : '';
    if (id.found !== true || !orgId || !projectId) return { raised: [], skipped: 'project is not registered in a Studio', errors };
    const raised = [];
    let enrolled = false;
    for (const args of alertArgs(found, { island, state, host, orgId, projectId })) {
      let res = await call('studio_alert_raise', args, opts);
      if (!res?.ok && !enrolled && NOT_ENROLLED.test(String(res?.error || ''))) {
        enrolled = true;
        const en = await call('studio_agent_enroll', { org_id: orgId }, opts);
        if (en?.ok) res = await call('studio_alert_raise', args, opts);
      }
      if (res?.ok) {
        const body = hostedPayload(res);
        const alert = body.alert && typeof body.alert === 'object' ? body.alert : body;
        raised.push({ asset: args.asset, alert_id: alert.alert_id || '', repeated: body.repeated === true });
      } else {
        errors.push(`${args.asset}: ${String(res?.error || 'failed').slice(0, 200)}`);
      }
    }
    return { raised, org_id: orgId, project_id: projectId, errors };
  } catch (err) {
    errors.push(err?.message || String(err));
    return { raised: [], skipped: 'error', errors };
  }
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** PowerShell that shows one toast with the built-in Windows notification API. */
export function toastScript(title, body) {
  const doc = `<toast scenario="reminder"><visual><binding template="ToastGeneric"><text>${xml(title)}</text><text>${xml(body)}</text></binding></visual><actions><action content="OK" arguments="ok" activationType="foreground"/></actions></toast>`;
  // The XML travels as base64, so nothing in an asset path is ever read as PowerShell.
  const b64 = Buffer.from(doc, 'utf8').toString('base64');
  return [
    '$ErrorActionPreference = "Stop"',
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    `$x = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}'))`,
    '$d = New-Object Windows.Data.Xml.Dom.XmlDocument',
    '$d.LoadXml($x)',
    '$app = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe"',
    '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($d))',
  ].join('; ');
}

/**
 * Show a Windows toast for new moderation findings on this PC. Returns
 * { shown: boolean, reason? }. Does not wait for PowerShell; never throws.
 */
export function showModerationToast(found, { island = '', env = process.env, platform = process.platform, spawn = spawnAsync } = {}) {
  try {
    if (platform !== 'win32') return { shown: false, reason: 'not Windows' };
    if (toastOff(env)) return { shown: false, reason: 'UEFN_MODERATION_TOAST=0' };
    const rels = [...new Set((found || []).filter(([k]) => k === 'rejection' || k === 'unreviewed').map(([k, what]) => (k === 'rejection' ? assetPath(what, island) : 'an unreviewed moderation message')))];
    if (!rels.length) return { shown: false, reason: 'nothing new' };
    const project = island ? path.basename(island) : 'UEFN';
    const title = `Moderation alert: stop uploading (${project})`;
    const body = `${rels.slice(0, 3).join(', ')}${rels.length > 3 ? ` and ${rels.length - 3} more` : ''}. Fix it before any Upload to Private Version, Launch Session or Push Changes.`;
    const encoded = Buffer.from(toastScript(title, body), 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { detached: true, stdio: 'ignore', windowsHide: true });
    child?.on?.('error', () => {});
    child?.unref?.();
    return { shown: true };
  } catch (err) {
    return { shown: false, reason: err?.message || String(err) };
  }
}
