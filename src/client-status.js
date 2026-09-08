// Copyright BrainDead Guild.
//
// client_status — pack the setup skill's verification into an MCP tool.
// Read-only. Reports whether THIS machine can compile / inject / search
// local digests / reach the hosted MCP, and whether the git checkout is
// behind origin/main (VISL-444). Does not provision or pull anything.

import { createConnection } from 'net';
import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { CONFIG } from './config.js';
import { discoverDigests, digestProjectName } from './digest-db.js';
import {
  hostedMcpConfigured,
  hostedMcpKeyPresent,
  resolveHostedMcpUrl,
  DEFAULT_HOSTED_MCP_URL,
} from './hosted-mcp-client.js';
import { defaultTokenStorePath, oauthTokenPresent } from './hosted-mcp-oauth.js';
import { getUpdateStatus } from './client-update.js';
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

export async function clientStatus(opts = {}) {
  const project = opts.project || process.env.UEFN_PROJECT_PATH || '';
  const projectName = opts.projectName || digestProjectName();
  const contentRoot = opts.contentRoot
    || process.env.UEFN_CONTENT_ROOT
    || (project ? join(project, 'Content') : '');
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
    machine: {
      platform: process.platform,
      node: process.version,
    },
    channels: {
      verseWorkflow: { ...CONFIG.verseWorkflow, ...verse },
      relay: { ...CONFIG.relay, ...relay },
      cuBridge: { ...CONFIG.cuBridge, ...cu },
    },
    project: {
      path: project || null,
      name: projectName || null,
      contentRoot: contentRoot || null,
      verseRoot: process.env.UEFN_PROJECT_ROOT || (contentRoot ? join(contentRoot, 'Verse') : null),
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
      note: 'Cloud grounding rides on this stdio server. Sign in once via the system browser on the first hosted call (loopback http://127.0.0.1:<ephemeral-port>/callback). HOSTED_MCP_KEY is a CI/override. Do not add a second mcpServers entry. HOSTED_MCP_URL defaults to https://uefnmcp.com/mcp.',
    },
    clientWorker: {
      workerEnvPresent: workerEnv,
      brokerUrl: process.env.BROKER_URL || null,
      note: 'Local compile farm. Polls a broker OUTBOUND. Not a hosted tool pack.',
    },
    update: getUpdateStatus({ repoRoot: opts.repoRoot }),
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
