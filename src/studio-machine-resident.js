import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { decodePowerShellOutput, powershellExe } from './epic-update-state.js';
import { DEFAULT_HOSTED_MCP_URL, resolveHostedAccessToken, STUDIO_UNREAD_ORG_ID } from './hosted-mcp-client.js';
import { defaultTokenStorePath } from './hosted-mcp-oauth.js';
import { fetchWhoami, whoamiUrlFor } from './lan-auth.js';
import { PlaytestHostedClient } from './playtest-hosted.js';

const CHECKIN_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const CLIENT_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const execFileAsync = promisify(execFile);

// The unattended process owns a separate grant. Chat clients and the resident
// can refresh independently without racing to replace the same rotating token.
export const machineOauthStorePath = join(dirname(defaultTokenStorePath({
  ...process.env, HOSTED_MCP_OAUTH_STORE: '',
})), 'studio-machine-oauth.json');

export async function isUefnRunning() {
  const { stdout } = await execFileAsync(powershellExe(), [
    '-NoProfile', '-NonInteractive', '-Command',
    "$session = (Get-Process -Id $PID -ErrorAction Stop).SessionId; " +
    "$editors = @(Get-Process -Name 'UnrealEditorFortnite-Win64-Shipping' -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session); " +
    '[int]($editors.Count -gt 0)',
  ], { windowsHide: true, timeout: 5_000, encoding: 'buffer' });
  const state = decodePowerShellOutput(stdout).trim();
  if (state !== '0' && state !== '1') throw new Error('uefn_process_state_unavailable');
  return state === '1';
}

export function createMachineCheckin({
  machineId = process.env.UEFN_HOSTED_MACHINE_ID || hostname(),
  fetchImpl = globalThis.fetch,
  authorize = resolveHostedAccessToken,
  editorRunning = isUefnRunning,
} = {}) {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(machineId)) throw new Error('invalid_machine_id');
  const url = DEFAULT_HOSTED_MCP_URL;
  const issuer = new URL(url).origin;
  const boundedFetch = (input, init) => fetchImpl(input, {
    ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const enrolled = new Set();
  let account;
  return async function checkin() {
    // Resolve the Windows user's OAuth session once per pass. Pin that credential
    // for membership discovery, enrollment and check-in even if sign-in changes.
    const auth = await authorize({ url, key: '', oauth: { issuer, interactive: false, storePath: machineOauthStorePath }, fetchImpl: boundedFetch });
    if (!auth?.ok || !auth.token) throw new Error('hosted_authentication_required');
    const identity = await fetchWhoami(whoamiUrlFor(url), auth.token, boundedFetch, REQUEST_TIMEOUT_MS);
    const orgs = new Set(identity.orgs.map(org => org.org_id).filter(id => STUDIO_UNREAD_ORG_ID.test(id)));
    if (account !== identity.uid) {
      enrolled.clear();
      account = identity.uid;
    }
    for (const id of enrolled) {
      if (!orgs.has(id)) enrolled.delete(id);
    }
    if (!orgs.size) return { sent: 0, failed: 0 };

    const uefn_running = await editorRunning();
    // The live editor relay supplies project identity. A process check alone
    // cannot establish which project is open.
    const hosted = new PlaytestHostedClient({ url, fetchImpl: boundedFetch, auth: async () => auth, timeoutMs: REQUEST_TIMEOUT_MS });
    await hosted.connect();
    let sent = 0;
    let failed = 0;
    for (const org_id of orgs) {
      try {
        if (!enrolled.has(org_id)) {
          await hosted.call('studio_agent_enroll', { org_id });
          enrolled.add(org_id);
        }
        const receipt = await hosted.call('studio_machine_checkin', {
          org_id, machine_id: machineId, uefn_running, client_version: CLIENT_VERSION,
        });
        if (receipt?.machine_id !== machineId || !Number.isFinite(Date.parse(receipt.checked_in_at))) {
          throw new Error('invalid_machine_checkin_receipt');
        }
        sent++;
      } catch (error) {
        if (error.hosted?.code === 'forbidden') enrolled.delete(org_id);
        failed++;
      }
    }
    return { sent, failed };
  };
}

export async function runMachineResident({ checkin, signal, pause = delay } = {}) {
  while (!signal?.aborted) {
    const started = Date.now();
    try {
      await checkin();
    } catch {
      // Sign-in, the network and process discovery can recover during this session.
    }
    if (signal?.aborted) return;
    try {
      await pause(Math.max(0, CHECKIN_INTERVAL_MS - (Date.now() - started)), undefined, { signal });
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  }
}
