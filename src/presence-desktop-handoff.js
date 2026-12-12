import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const capabilityName = 'desktop-presence-capability.json';
const requestName = 'desktop-presence-request.json';
const receiptName = 'desktop-presence-released.json';
const token = /^[a-f0-9-]{36}$/;
const validPid = pid => Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff;
const powerShell = env => win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const peerScript = fileURLToPath(new URL('../client/desktop-presence-peer.ps1', import.meta.url));
const stable = (left, right) => left && right && left.id === right.id && left.token === right.token &&
  left.oldPid === right.oldPid && left.childPid === right.childPid && left.appPid === right.appPid && left.app === right.app;

function read(dir, name) {
  const path = join(dir, name);
  try { return statSync(path).size <= 4096 ? JSON.parse(readFileSync(path, 'utf8')) : null; } catch { return null; }
}
function write(dir, name, value) {
  const scratch = join(dir, name + '.' + randomUUID());
  try {
    writeFileSync(scratch, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    renameSync(scratch, join(dir, name));
  } finally { rmSync(scratch, { force: true }); }
}
function lockPid(dir) {
  try { return Number(readFileSync(join(dir, 'presence.lock'), 'utf8').trim()); } catch { return 0; }
}
const profile = env => env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'uefn-mcp');

async function verifyDesktopPeer(request, env, invoke = promisify(execFile)) {
  try {
    const { stdout } = await invoke(powerShell(env), ['-NoProfile', '-NonInteractive', '-File', peerScript,
      '-DesktopChild', String(request.childPid), '-DesktopApp', String(request.appPid), '-DesktopExecutable', request.app],
    { env, timeout: 2500, maxBuffer: 1024, windowsHide: true });
    return String(stdout).trim() === 'verified';
  } catch { return false; }
}

/** The old resident decides when it can relinquish its own per-user custody. */
export function serveDesktopPresenceHandoff(stop, {
  env = process.env, platform = process.platform, pid = process.pid, node = process.execPath,
  launcher = fileURLToPath(new URL('../scripts/presence.mjs', import.meta.url)),
  verify = request => verifyDesktopPeer(request, env), exit = () => process.exit(0), now = Date.now,
} = {}) {
  const dir = profile(env);
  if (platform !== 'win32' || !dir || lockPid(dir) !== pid || env.UEFN_MACHINE_TRAY === 'app') return () => {};
  const capability = { pid, token: randomUUID(), node, launcher };
  let engaging = false;
  let observed;
  let disposed = false;
  const fresh = request => request && token.test(request.id) && request.token === capability.token &&
    request.oldPid === pid && validPid(request.childPid) && validPid(request.appPid) &&
    request.childPid !== pid && typeof request.app === 'string' && request.app.length <= 512 &&
    typeof request.at === 'number' && now() - request.at >= 0 && now() - request.at <= 15_000;
  const dispose = () => {
    disposed = true;
    watcher.close();
    if (read(dir, capabilityName)?.token === capability.token) {
      rmSync(join(dir, capabilityName), { force: true });
    }
  };
  const handle = async () => {
    if (disposed || engaging) return;
    const request = read(dir, requestName);
    if (!fresh(request) || request.id === observed) return;
    observed = request.id;
    engaging = true;
    let parked = false;
    try {
      if (!await verify(request)) return;
      parked = await stop.parkForUpdate();
      if (!parked || disposed || lockPid(dir) !== pid || !fresh(request) ||
          !stable(request, read(dir, requestName)) || !await stop.recheckUpdateIdle()) return;
      if (disposed || lockPid(dir) !== pid || !fresh(request) ||
          !stable(request, read(dir, requestName)) || !await verify(request) || !await stop.recheckUpdateIdle()) return;
      if (disposed || !fresh(request) || !stable(request, read(dir, requestName)) || lockPid(dir) !== pid) return;
      write(dir, receiptName, { id: request.id, token: capability.token, oldPid: pid, childPid: request.childPid });
      dispose();
      stop();
      parked = false;
      exit();
    } finally {
      if (parked) stop.resumeAfterUpdate();
      engaging = false;
    }
  };
  const watcher = watch(dir, (_event, filename) => {
    if (filename === requestName) void handle().catch(() => {});
  });
  watcher.unref();
  try { write(dir, capabilityName, capability); }
  catch (error) { watcher.close(); throw error; }
  return dispose;
}

/** Ask an installed resident for an idle release. This never signals or kills any PID. */
export async function requestDesktopPresenceHandoff({
  env = process.env, platform = process.platform, childPid = process.pid, appPid = process.ppid,
  app = env.UEFN_DESKTOP_APP_EXE, now = Date.now, delay = wait,
} = {}) {
  const dir = profile(env);
  if (platform !== 'win32' || !dir || !app || env.UEFN_MACHINE_PRESENCE === '0') return null;
  const oldPid = lockPid(dir);
  if (!validPid(oldPid) || oldPid === childPid) return null;
  const capability = read(dir, capabilityName);
  if (capability?.pid !== oldPid || !token.test(capability.token)) return null;
  const request = { id: randomUUID(), oldPid, childPid, appPid, app, token: capability.token, at: now() };
  write(dir, requestName, request);
  try {
    for (let count = 0; count < 75; count++) {
      const receipt = read(dir, receiptName);
      if (receipt?.id === request.id && receipt.token === request.token && receipt.oldPid === oldPid &&
          receipt.childPid === childPid && lockPid(dir) === 0) return { ...capability, id: request.id, childPid, app };
      await delay(100);
    }
    return null;
  } finally {
    if (stable(request, read(dir, requestName))) rmSync(join(dir, requestName), { force: true });
  }
}

/** Add the normal startup migration proof after the pinned legacy helper confirmed exit. */
export function recordLegacyDesktopPresenceRelease(previous, {
  env = process.env, pid = process.pid, app = env.UEFN_DESKTOP_APP_EXE,
} = {}) {
  const dir = profile(env);
  if (!dir || !app || !previous || !validPid(previous.pid) || lockPid(dir) !== previous.pid ||
      typeof previous.node !== 'string' || typeof previous.launcher !== 'string') return null;
  const receipt = { id: randomUUID(), token: randomUUID(), oldPid: previous.pid, childPid: pid };
  write(dir, receiptName, receipt);
  return { ...previous, ...receipt, app };
}

/** Change only the prior standard startup entry, after Desktop has acquired custody. */
export async function migrateDesktopPresenceAutostart(capability, {
  env = process.env, platform = process.platform, invoke = promisify(execFile), pid = process.pid, signal, timeout = 2500,
} = {}) {
  const dir = profile(env);
  const app = env.UEFN_DESKTOP_APP_EXE;
  if (platform !== 'win32' || signal?.aborted || !dir || !app || !capability || !validPid(pid) || !validPid(capability.pid) || capability.app !== app ||
      capability.childPid !== pid || lockPid(dir) !== pid ||
      typeof capability.node !== 'string' || typeof capability.launcher !== 'string') return false;
  const receipt = read(dir, receiptName);
  if (receipt?.childPid !== pid || receipt.id !== capability.id || receipt.token !== capability.token ||
      receipt.oldPid !== capability.pid || !token.test(receipt.id) || !token.test(receipt.token)) return false;
  const quote = path => "'" + path.replace(/'/g, "''") + "'";
  const prior = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& ' +
    quote(capability.node) + ' ' + quote(capability.launcher) + '"';
  const encode = value => Buffer.from(value, 'utf8').toString('base64');
  const script = [
    '$ErrorActionPreference="Stop"',
    '$run=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Run",$true)',
    '$policy=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\\UEFN-MCP\\MachinePrivacy")',
    '$name="UEFN-MCP-Presence"',
    '$approval=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run")',
    '$state=$null; if ($approval) { $state=$approval.GetValue($name) }',
    'if ($null -ne $state -and ($state -isnot [byte[]] -or $state.Length -ne 12 -or $state[0] -ne 2)) { exit 0 }',
    `$before=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(prior)}'))`,
    `$after=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode('"' + app + '" --hidden')}'))`,
    `$lock=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(join(dir, 'presence.lock'))}'))`,
    `$receipt=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encode(join(dir, receiptName))}'))`,
    `$proof=Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json`,
    `if ($proof.id -cne '${receipt.id}' -or $proof.token -cne '${receipt.token}' -or $proof.oldPid -ne ${receipt.oldPid} -or $proof.childPid -ne ${pid} -or (Get-Content -Raw -LiteralPath $lock).Trim() -cne '${pid}') { exit 0 }`,
    'if ($run -and (!$policy -or $policy.GetValue("AutostartOff") -ne 1) -and $run.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) -ceq $before -and $run.GetValueKind($name) -eq [Microsoft.Win32.RegistryValueKind]::String) { $run.SetValue($name,$after); if ($run.GetValue($name) -ceq $after) { "migrated" } }',
  ].join('; ');
  try {
    const { stdout } = await invoke(powerShell(env), ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], { env, signal, timeout, maxBuffer: 1024, windowsHide: true });
    return String(stdout).trim() === 'migrated';
  } catch { return false; }
}
