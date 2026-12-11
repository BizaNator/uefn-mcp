// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// client_status — pack the setup skill's verification into an MCP tool.
// Read-only. Reports whether THIS machine can compile / inject / search
// local digests / reach the hosted MCP, and whether the git checkout is
// behind origin/main (VISL-444). Does not provision or pull anything.

import { createConnection } from 'net';
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { CONFIG } from './config.js';
import { resolveProjectLayout } from './project-layout.js';
import { bridgeHealth, discoverComputerUseFallback } from './computer-use.js';
import { discoverDigests, digestProjectName } from './digest-db.js';
import {
  hostedMcpConfigured,
  hostedMcpKeyPresent,
  resolveHostedMcpUrl,
  DEFAULT_HOSTED_MCP_URL,
  describeHostedStatus,
} from './hosted-mcp-client.js';
import { defaultTokenStorePath, oauthTokenPresent } from './hosted-mcp-oauth.js';
import { lanStatus } from './lan-server.js';
import { getUpdateStatus } from './client-update.js';
import { getOnboardingStatus } from './onboarding.js';
import { readPendingRetries } from './pending-retries.js';
import {
  DEFAULT_EPIC_MCP_URL,
  desiredEpicEditorSettings,
  epicUrlFromMcpJson,
  epicUrlUsesPort8000,
  parseEpicMcpUrl,
  readEpicEditorMcpSettings,
  resolveEpicMcpUrl,
  settingsMatch,
} from './epic-mcp-settings.js';

function ping(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = createConnection(port, host);
    const timer = setTimeout(() => { sock.destroy(); resolve({ open: false, reason: 'timeout' }); }, timeoutMs);
    sock.on('connect', () => { clearTimeout(timer); sock.destroy(); resolve({ open: true }); });
    sock.on('error', (e) => { clearTimeout(timer); resolve({ open: false, reason: e.code || e.message }); });
  });
}

/** BRIDGE_VERSION of the bridge script shipped in this checkout (null if unreadable). */
export function shippedBridgeVersion(repoRoot) {
  try {
    const root = repoRoot || join(dirname(fileURLToPath(import.meta.url)), '..');
    const m = /^BRIDGE_VERSION\s*=\s*(\d+)/m.exec(readFileSync(join(root, 'client', 'uefn_cu_bridge.py'), 'utf8'));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * A listening :8766 proves nothing: a bridge that cannot import its dependencies
 * (v1 without pyautogui) still binds the port. Ask it, and compare its version with
 * the script in this checkout -- the running bridge is only as new as the last
 * setup.ps1 run + editor bounce, while the checkout auto-updates.
 */
export function describeBridge(health, shipped) {
  const out = { usable: health.usable, version: health.version, shippedVersion: shipped };
  if (!health.reachable) return out;
  if (!health.usable) out.problem = health.problem;
  if (shipped && health.version && health.version < shipped) {
    out.stale = true;
    out.howToUpdate = 'Running bridge is older than this checkout. Re-run client/setup.ps1 -ProjectPath <project>, then bounce UEFN (init_unreal.py replaces the old bridge).';
  }
  return out;
}

/**
 * The desktop app is about to save and close UEFN for an update. Present only before the deadline
 * and for two minutes after, so a stale file never reads as a live warning.
 */
export function pendingRestartNotice({ env = process.env, now = Date.now(), read = readFileSync } = {}) {
  try {
    const notice = JSON.parse(read(join(env.LOCALAPPDATA || homedir(), 'uefn-mcp', 'update-notice.json'), 'utf8'));
    const deadline = Number(notice?.deadline_ms);
    if (!Number.isFinite(deadline) || now > deadline + 120_000) return {};
    return { pendingRestart: { kind: 'desktop_update', seconds_left: Math.max(0, Math.round((deadline - now) / 1000)),
      agentAction: 'UEFN saves and closes on this PC when this reaches 0 and reopens after the update. Finish or pause editor work now. Do not start a session, push, sync or long editor call. Carry on after UEFN is back.' } };
  } catch {
    return {};
  }
}

export async function clientStatus(opts = {}) {
  const layout = resolveProjectLayout({ projectPath: opts.project || process.env.UEFN_PROJECT_PATH,
    contentRoot: opts.contentRoot, verseRoot: opts.verseRoot });
  const project = layout.projectPath || '';
  const projectName = opts.projectName || digestProjectName();
  const contentRoot = layout.contentRoot || '';
  const pythonScripts = project
    ? ['uefn_pyrelay.py', 'uefn_cu_bridge.py', 'init_unreal.py'].map((f) => ({
      file: f,
      path: join(contentRoot || join(project, 'Content'), 'Python', f),
      present: existsSync(join(contentRoot || join(project, 'Content'), 'Python', f)),
    }))
    : [];

  const workerEnv = existsSync(join(process.cwd(), 'client', 'worker.env'))
    || existsSync(join(homedir(), 'client', 'worker.env'));

  let digests = null;
  try {
    digests = await discoverDigests({
      project: projectName,
      digestDir: opts.digestDir || process.env.UEFN_DIGEST_DIR,
      verseProjectDir: opts.verseProjectDir || process.env.UEFN_VERSE_PROJECT_DIR,
    });
  } catch (err) {
    digests = { error: err.message };
  }

  const [relay, cu, verse] = await Promise.all([
    ping(CONFIG.relay.host, CONFIG.relay.port),
    ping(CONFIG.cuBridge.host, CONFIG.cuBridge.port),
    ping(CONFIG.verseWorkflow.host, CONFIG.verseWorkflow.port),
  ]);

  const bridge = cu.open
    ? describeBridge(await (opts.bridgeHealth || bridgeHealth)(), shippedBridgeVersion(opts.repoRoot))
    : {};

  const hostedUrl = resolveHostedMcpUrl();

  const mcpJsonPath = project ? join(project, '.mcp.json') : '';
  const epicUrl = resolveEpicMcpUrl(
    opts.epicUrl || epicUrlFromMcpJson(mcpJsonPath) || DEFAULT_EPIC_MCP_URL,
  );
  let epicParsed = null;
  try {
    epicParsed = parseEpicMcpUrl(epicUrl);
  } catch (err) {
    epicParsed = { error: err.message, url: epicUrl };
  }
  const iniReport = readEpicEditorMcpSettings({ env: process.env, iniPath: opts.epicIniPath });
  const desired = epicParsed && !epicParsed.error
    ? desiredEpicEditorSettings(epicUrl)
    : null;
  const epicPort = epicParsed && !epicParsed.error
    ? await ping(epicParsed.host || '127.0.0.1', epicParsed.port)
    : { open: false, reason: epicParsed?.error || 'unparsed' };

  return {
    role: 'client',
    ...pendingRestartNotice(opts),
    machine: {
      platform: process.platform,
      node: process.version,
    },
    channels: {
      verseWorkflow: { ...CONFIG.verseWorkflow, ...verse },
      relay: { ...CONFIG.relay, ...relay },
      cuBridge: { ...CONFIG.cuBridge, ...cu, ...bridge },
    },
    computerUse: {
      captureTargets: ['uefn', 'fortnite'],
      windowOnly: true,
      fallback: discoverComputerUseFallback({ env: opts.env || process.env }),
    },
    project: {
      path: project || null,
      name: projectName || null,
      contentRoot: contentRoot || null,
      verseRoot: layout.verseRoot,
      layout,
      pythonScripts,
    },
    digest: digests,
    hostedMcp: {
      configured: hostedMcpConfigured(hostedUrl),
      url: hostedUrl || null,
      keyPresent: hostedMcpKeyPresent(),
      oauthTokenPresent: oauthTokenPresent(),
      oauthStore: defaultTokenStorePath(),
      defaultUrl: DEFAULT_HOSTED_MCP_URL,
      note: 'Cloud grounding rides on this stdio server. Sign in once via the system browser on the first hosted call (loopback http://127.0.0.1:<ephemeral-port>/callback). HOSTED_MCP_KEY is a CI/override. Do not add a second mcpServers entry. HOSTED_MCP_URL defaults to https://uefnmcp.com/mcp. Read hosted.hint — training memory is not a substitute for list_skills / get_skill / search_hosted_kb.',
    },
    hosted: describeHostedStatus(),
    lanMode: {
      ...lanStatus(),
      ownerSignedIn: hostedMcpKeyPresent() || oauthTokenPresent(),
    },
    clientWorker: {
      workerEnvPresent: workerEnv,
      brokerUrl: process.env.BROKER_URL || null,
      note: 'Local compile farm. Polls a broker OUTBOUND. Not a hosted tool pack.',
    },
    update: getUpdateStatus({ repoRoot: opts.repoRoot }),
    onboarding: getOnboardingStatus({
      env: opts.env || process.env,
      storePath: opts.onboardingStore,
      platform: opts.platform,
    }),
    pendingRetries: readPendingRetries(opts.pendingRetryStore),
    epicMcp: {
      url: epicUrl,
      mcpJsonPath: mcpJsonPath || null,
      iniPath: iniReport.path || null,
      iniExists: Boolean(iniReport.exists),
      settings: iniReport.settings || {},
      matchesJson: desired ? settingsMatch(iniReport.settings, desired) : false,
      portTrap: epicUrlUsesPort8000(epicUrl),
      listen: epicParsed && !epicParsed.error
        ? { host: epicParsed.host, port: epicParsed.port, path: epicParsed.path, ...epicPort }
        : epicPort,
      note: 'Official Epic/Valkyrie HTTP MCP (uefn-epic). Setup and launch_editor merge-write EditorPerProjectUserSettings.ini (ServerPortNumber + ServerUrlPath) to match .mcp.json. Port 8000 is the trap. -ModelContextProtocolPort does not override the INI.',
    },
  };
}
