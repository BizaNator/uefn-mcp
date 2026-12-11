// An official owner check-in identifies shared PCs. The persisted identity is
// local installation state, and is never accepted from LAN tool arguments.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentCaller } from './request-context.js';
import { isLoopbackEpicHost } from './epic-mcp-client.js';
import { DEFAULT_HOSTED_MCP_URL } from './hosted-mcp-client.js';
import { PlaytestHostedClient } from './playtest-hosted.js';

const INPUT_COMMANDS = new Set(['fortnite_gameplay', 'window_input', 'window_click', 'xbox_pointer', 'click', 'move',
  'drag', 'scroll', 'type', 'key', 'hotkey']);
const MAX_BRIDGE_LINE_BYTES = 64 * 1024;
const RECEIPT_MAX_LENGTH = 256;
const receiptPattern = /^[a-z0-9_-]{1,256}$/i;
const redeemPath = new URL('/mcp-api/machines/seat/redeem', DEFAULT_HOSTED_MCP_URL);
const program = fileURLToPath(new URL('../scripts/redeem-operator-seat.mjs', import.meta.url));

function gateway() {
  return new PlaytestHostedClient({ url: DEFAULT_HOSTED_MCP_URL, timeoutMs: 2_000, interactive: false });
}

function statePath() {
  return join(process.env.LOCALAPPDATA || homedir(), 'uefn-mcp', 'operator-seat.json');
}

function loadState(path) {
  try {
    const state = JSON.parse(readFileSync(path, 'utf8'));
    if (!state?.machine_id || !state?.account_uid || !state?.org_ids?.length) throw new Error('operator_seat_state_invalid');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('operator_seat_configuration_unavailable');
  }
}

export function rememberSharedOperatorPC({ endpoint, machineId, checkin }, path = statePath()) {
  if (currentCaller() || endpoint !== DEFAULT_HOSTED_MCP_URL || !machineId) return;
  const statuses = checkin?.studios?.filter(studio => studio.ok && typeof studio.operator_seat_managed === 'boolean'
    && typeof studio.org_id === 'string' && studio.org_id && typeof studio.account_uid === 'string' && studio.account_uid);
  if (!statuses?.length) return;
  // A timeout, auth failure, legacy response or partial per-Studio response
  // must not turn previously enabled admission off.
  const prior = loadState(path);
  const account_uid = prior?.account_uid || statuses[0].account_uid;
  if (prior && prior.machine_id !== machineId) return;
  const orgIds = new Set(prior?.org_ids);
  for (const studio of statuses) {
    if (studio.account_uid !== account_uid) continue;
    if (studio.operator_seat_managed) orgIds.add(studio.org_id);
    else orgIds.delete(studio.org_id);
  }
  if (!orgIds.size) {
    if (prior) unlinkSync(path);
    return;
  }
  const state = { machine_id: machineId, account_uid, org_ids: [...orgIds], node: process.execPath, program };
  if (JSON.stringify(prior) === JSON.stringify(state)) return;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } finally {
    try { unlinkSync(tmp); } catch { /* Already moved. */ }
  }
}

export async function prepareOperatorInput(payload, { path = statePath(), host = '127.0.0.1', hosted } = {}) {
  if (!INPUT_COMMANDS.has(payload.cmd || payload.command)) return payload;
  const scope = loadState(path);
  if (!scope) return payload;
  if (!isLoopbackEpicHost(host)) throw new Error('operator_seat_requires_local_bridge');
  const seat_action = JSON.stringify(payload);
  if (Buffer.byteLength(seat_action) > MAX_BRIDGE_LINE_BYTES) throw new Error('operator_seat_action_too_large');
  const issuer = hosted || gateway();
  const action_digest = createHash('sha256').update(seat_action).digest('hex');
  for (const org_id of scope.org_ids) {
    const envelope = {
      cmd: 'operator_seat_dispatch', action_cmd: payload.cmd || payload.command,
      seat_action, seat_org_id: org_id,
    };
    const maxLine = JSON.stringify({ ...envelope, seat_dispatch_receipt: 'a'.repeat(RECEIPT_MAX_LENGTH) });
    if (Buffer.byteLength(maxLine) + 1 > MAX_BRIDGE_LINE_BYTES) throw new Error('operator_seat_action_too_large');
    try {
      const response = await issuer.call('studio_machine_seat', {
        org_id, machine_id: scope.machine_id, pc_account: scope.account_uid, op: 'issue', action_digest,
      }, { preserveResultField: true });
      if (response.result === 'issued' && receiptPattern.test(response.seat_receipt || '')) {
        return { ...envelope, seat_dispatch_receipt: response.seat_receipt };
      }
    } catch { /* A failed issue never sends a desktop request. */ }
  }
  throw new Error('operator_seat_not_held');
}

export async function redeemOperatorInput({ receipt, digest, org_id }, {
  path = statePath(), hosted, fetchImpl = globalThis.fetch,
} = {}) {
  if (currentCaller() || typeof receipt !== 'string' || !receiptPattern.test(receipt)
      || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return false;
  const scope = loadState(path);
  if (!scope?.org_ids.includes(org_id)) return false;
  const capability = await (hosted || gateway()).call('studio_machine_seat', {
    org_id, machine_id: scope.machine_id, op: 'host_capability',
  }, { preserveResultField: true });
  if (capability.result !== 'host_capability' || typeof capability.host_capability !== 'string'
      || capability.account_uid !== scope.account_uid || capability.machine_id !== scope.machine_id
      || capability.org_id !== org_id) return false;
  const response = await fetchImpl(redeemPath, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2_000),
    headers: { Authorization: 'Bearer ' + capability.host_capability, 'Content-Type': 'application/json' },
    body: JSON.stringify({ seat_receipt: receipt, action_digest: digest }),
  });
  return response.ok && (await response.json()).result === 'redeemed';
}
