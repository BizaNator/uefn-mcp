// The local policy applies to one authenticated hosted account and this machine.
// Only the Windows sign-in entry is intrinsically per Windows profile.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const ORG = /^(?:org_[a-f0-9]{16,32}|personal_[A-Za-z0-9._-]+)$/;
const UID = /^[^\s\x00-\x1f\x7f]{1,128}$/;
const MAX_STUDIOS = 50;
export const MAX_PAUSE_MS = 7 * 24 * 60 * 60_000;
const fields = ['autostart', 'remote_commands', 'stills', 'paused_until'];
const booleanFields = fields.slice(0, 3);
const instant = value => Number.isSafeInteger(value) && value >= 0;
const prefs = value => value && booleanFields.every(key => typeof value[key] === 'boolean')
  && (value.paused_until === null || instant(value.paused_until)) && instant(value.revision);
const identityHash = scope => createHash('sha256').update(JSON.stringify(scope)).digest('hex');
const fallback = { autostart: true, remote_commands: true, stills: true, paused_until: null, revision: 0 };

function atomicWrite(path, data) {
  const tmp = path + '.' + process.pid + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flush: true });
    renameSync(tmp, path);
  } finally {
    try { rmSync(tmp, { force: true }); } catch { /* Leave the durable state untouched on failure. */ }
  }
}

function readState(path) {
  try {
    if (statSync(path).size > 20 * 1024) throw Error('privacy_state_too_large');
    const data = JSON.parse(readFileSync(path, 'utf8'));
    if (!prefs(data.privacy) || !Array.isArray(data.acks) || data.acks.length > MAX_STUDIOS) throw Error('privacy_state_invalid');
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return { privacy: { ...fallback }, acks: [] };
    throw error;
  }
}

function requests(checkin, now) {
  if (!Array.isArray(checkin?.studios) || checkin.studios.length > MAX_STUDIOS) return [];
  const result = new Map();
  for (const row of checkin.studios) {
    const request = row?.privacy_request;
    if (row?.ok !== true || typeof row.org_id !== 'string' || !ORG.test(row.org_id) ||
        !request || typeof request.request_id !== 'string' || !UUID.test(request.request_id) ||
        !instant(request.requested_at)) continue;
    const patch = Object.fromEntries(fields.filter(key => Object.hasOwn(request, key)).map(key => [key, request[key]]));
    if (!Object.keys(patch).length || booleanFields.some(key => Object.hasOwn(patch,key) && typeof patch[key] !== 'boolean') ||
        (Object.hasOwn(patch,'paused_until') && patch.paused_until !== null &&
          (!instant(patch.paused_until) || patch.paused_until > now + MAX_PAUSE_MS))) continue;
    if (result.has(row.org_id)) return [];
    result.set(row.org_id, { org_id: row.org_id, request_id: request.request_id, requested_at: request.requested_at, patch });
  }
  const order = (a,b) => a.requested_at - b.requested_at || (a.request_id < b.request_id ? -1 : a.request_id === b.request_id ? 0 : 1);
  return [...result.values()].sort(order);
}

const PS_PREFIX = [
  '$ErrorActionPreference = "Stop"',
  '$runName = "UEFN-MCP-Presence"',
  '$runPath = "Software\\Microsoft\\Windows\\CurrentVersion\\Run"',
  '$policyPath = "Software\\UEFN-MCP\\MachinePrivacy"',
  '$profile = [Microsoft.Win32.Registry]::CurrentUser',
].join('; ');
const defaultEntry = (env = process.env) => {
  // The desktop app owns the sign-in entry when it runs this client: Windows starts the app, hidden.
  if (env.UEFN_DESKTOP_APP_EXE) return '"' + env.UEFN_DESKTOP_APP_EXE.replace(/"/g, '') + '" --hidden';
  const quote = value => "'" + value.replace(/'/g, "''") + "'";
  const launcher = fileURLToPath(new URL('../scripts/presence.mjs', import.meta.url));
  return 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& ' +
    quote(process.execPath) + ' ' + quote(launcher) + '"';
};

/** Read the actual HKCU Run entry. Setting it affects future sign-ins in this profile only. */
export function windowsAutostart({ env=process.env, run=promisify(execFile), entry=defaultEntry(env) }={}) {
  return async desired => {
    const desktop = env.UEFN_MACHINE_TRAY === 'app' || Boolean(env.UEFN_DESKTOP_APP_EXE);
    if (desktop && !env.UEFN_DESKTOP_APP_EXE && desired !== false) {
      if (desired === true) throw Error('desktop_autostart_target_unavailable');
      return false;
    }
    const encoded = Buffer.from(entry, 'utf8').toString('base64');
    const command = `$cmd = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}'))`;
    const optedOut = desktop && desired === undefined ?
      '$policy = $profile.OpenSubKey($policyPath); if ($policy -and $policy.GetValue("AutostartOff") -eq 1) { "off"; exit 0 }' : '';
    const approval = desktop && desired !== false ? [
      '$approved = $profile.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run")',
      '$stamp = $null; if ($approved) { $stamp = $approved.GetValue($runName) }',
      'if ($null -ne $stamp -and ($stamp -isnot [byte[]] -or $stamp.Length -ne 12 -or $stamp[0] -ne 2)) { "off"; exit 0 }',
    ].join('; ') : '';
    const write = desired === undefined ? '' : desired ? [
      '$run = $profile.CreateSubKey($runPath)',
      '$run.SetValue($runName, $cmd)',
      '$profile.CreateSubKey($policyPath).DeleteValue("AutostartOff", $false)',
    ].join('; ') : [
      '$profile.CreateSubKey($policyPath).SetValue("AutostartOff", 1)',
      '$run = $profile.OpenSubKey($runPath, $true); if ($run) { $run.DeleteValue($runName, $false) }',
    ].join('; ');
    const match = desired === true || (desktop && desired === undefined)
      ? '$current.GetValue($runName) -ceq $cmd' : '$null -ne $current.GetValue($runName)';
    const ask = `$current = $profile.OpenSubKey($runPath); if ($current -and (${match})) { "on" } else { "off" }`;
    const script = Buffer.from([PS_PREFIX, optedOut, approval, command, write, ask].filter(Boolean).join('; '),'utf16le').toString('base64');
    const executable = win32.join(env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const { stdout } = await run(executable,['-NoProfile','-NonInteractive','-EncodedCommand',script],{windowsHide:true,timeout:10000,maxBuffer:4096});
    const observed = String(stdout).trim();
    if (observed !== 'on' && observed !== 'off') throw Error('autostart_unverified');
    const enabled = observed === 'on';
    if (desired !== undefined && desired !== enabled) throw Error('autostart_unverified');
    return enabled;
  };
}

export function createMachinePrivacy({ dir, env=process.env, platform=process.platform, now=Date.now,
  autostart=windowsAutostart({env}), diagnostic=()=>{}, tray }={}) {
  let active;
  let account;
  let conflict = false;
  let local;
  let observedStartup;
  let startupReadAt=-Infinity;
  let statePath;
  let scopeToken;
  const matches = scope => active && scope && active.endpoint===scope.endpoint &&
    active.machineId===scope.machineId && active.credentialKey===scope.credentialKey;
  const log = code => { try { diagnostic(code); } catch { /* Keep presence available. */ } };
  const persist = () => { mkdirSync(dir,{recursive:true,mode:0o700}); atomicWrite(statePath,local); };
  const policy = () => {
    const value = local?.privacy ?? fallback;
    return { ...value, autostart: observedStartup ?? false,
      remote_commands:value.remote_commands && env.UEFN_MACHINE_COMMANDS !== '0',
      stills:value.stills && env.UEFN_MACHINE_STILLS !== '0' && env.UEFN_HOSTED_EDITOR_RELAY !== '0' };
  };
  const hasLocalPolicy = () => { try { return statSync(dir).isDirectory(); } catch { return false; } };
  const stop = () => { active=undefined; account=undefined; conflict=false; local=undefined; statePath=undefined; scopeToken=undefined; tray?.clear(); };
  const publishTray = () => {
    if (local) tray?.publish({ scope: scopeToken, privacy: policy(), trayRequest: local.trayRequest, trayOutcome: local.trayOutcome });
  };
  function reconcile() {
    const previous = local.report;
    const value = policy();
    if (!previous || fields.some(key => previous[key] !== value[key])) {
      if (previous) local.privacy.revision++;
      local.report = policy();
      persist();
    }
  }

  async function apply(patch, requestId, scope) {
    const prior=local;
    if (patch.remote_commands === true && env.UEFN_MACHINE_COMMANDS === '0' ||
        patch.stills === true && (env.UEFN_MACHINE_STILLS === '0' || env.UEFN_HOSTED_EDITOR_RELAY === '0')) {
      throw Error('local_override');
    }
    const desired={...prior.privacy,...patch};
    prior.intent={ request_id:requestId, patch };
    persist();
    if (Object.hasOwn(patch,'autostart')) {
      observedStartup=await autostart(patch.autostart);
      startupReadAt=now();
      if (!matches(scope) || conflict || local!==prior) return false;
    }
    const changed=fields.some(key=>prior.privacy[key]!==desired[key]) || prior.report?.autostart!==observedStartup;
    if (changed) desired.revision++;
    prior.privacy=desired;
    prior.report=policy();
    delete prior.intent;
    return true;
  }

  async function applyTray(scope) {
    const command=tray?.request(scopeToken);
    if (!command || local.trayRequest===command.request_id) return;
    // Record only a valid foreground owner's action for the currently verified scope.
    const { request_id, patch }=command;
    if (typeof request_id!=='string' || !UUID.test(request_id) || !patch || typeof patch!=='object') return;
    const normalized=Object.fromEntries(fields.filter(key=>Object.hasOwn(patch,key)).map(key=>[key,patch[key]]));
    if (Object.keys(normalized).length===0 || Object.keys(normalized).length!==Object.keys(patch).length ||
        booleanFields.some(key=>Object.hasOwn(normalized,key) && typeof normalized[key]!=='boolean') ||
        Object.hasOwn(normalized,'paused_until') && normalized.paused_until!==null &&
          (!instant(normalized.paused_until) || normalized.paused_until>now()+MAX_PAUSE_MS)) return;
    let outcome = 'failed';
    try {
      if (!await apply(normalized,request_id,scope)) return;
      local.last={request_id,requested_at:now()};
      outcome = 'applied';
    } catch { log('privacy_apply_failed'); }
    if (!matches(scope) || !local) return;
    delete local.intent;
    local.trayRequest=request_id;
    local.trayOutcome=outcome;
    persist();
    publishTray();
  }

  async function prepare(scope) {
    if (!dir || platform !== 'win32') return undefined;
    if (!matches(scope)) { stop(); active=scope; }
    try {
      if (now()-startupReadAt>=5*60_000) {
        observedStartup=await autostart();
        startupReadAt=now();

      }
      if (!matches(scope) || conflict) return undefined;
      if (!account || !local) {
        // Discover identity through the existing signed check-in without opening a
        // permissive dispatch gap over durable opt-outs on client restart.
        const initial=policy();
        if (hasLocalPolicy()) { initial.remote_commands=false; initial.stills=false; }
        return { privacy:initial, privacy_acks:[] };
      }
      await applyTray(scope);
      reconcile();
      publishTray();
      return { privacy:policy(), privacy_acks:local.acks };
    } catch { log('privacy_read_unavailable'); return undefined; }
  }

  async function accept(checkin, scope) {
    const identity = checkin?.privacy_identity;
    if (!matches(scope) || conflict || !identity) return;
    if (identity.machine_id !== scope.machineId || typeof identity.account_uid !== 'string' ||
        !UID.test(identity.account_uid) || account && account !== identity.account_uid) {
      conflict=true; local=undefined; return;
    }
    if (!account || !local) {
      account=identity.account_uid;
      scopeToken=identityHash([scope.endpoint,account,scope.machineId]);
      statePath=join(dir,scopeToken+'.json');
      try { local=readState(statePath); } catch { log('privacy_state_unavailable'); return; }
    }
    publishTray();
    const offered=requests(checkin,now());
    const existing=new Map(local.acks.map(ack=>[ack.org_id,ack]));
    const pending=offered.filter(request=>existing.get(request.org_id)?.request_id!==request.request_id);
    const newest=pending.at(-1);
    if (!newest) return;
    const previous=local.last;
    let outcome='superseded';
    if (!previous || newest.requested_at>previous.requested_at ||
      newest.requested_at===previous.requested_at && newest.request_id>previous.request_id) {
      // Persist the incoming intent before touching HKCU. Retrying the same
      // offered ID after a crash is safe and can finish the old transaction.
      try {
        if (!await apply(newest.patch,newest.request_id,scope)) return;
        outcome='applied';
      } catch { outcome='failed'; log('privacy_apply_failed'); }
      if (!matches(scope) || conflict || account!==identity.account_uid) return;
      delete local.intent;
      local.last={request_id:newest.request_id,requested_at:newest.requested_at};
    }
    for (const request of pending) {
      existing.delete(request.org_id);
      existing.set(request.org_id,{org_id:request.org_id,request_id:request.request_id,
        outcome:request===newest?outcome:'superseded'});
    }
    local.acks=[...existing.values()].slice(-MAX_STUDIOS);
    try { persist(); publishTray(); } catch { local=undefined; log('privacy_state_unavailable'); }
  }

  function allowed(feature) {
    if (platform !== 'win32') return true;
    if (conflict || !local && hasLocalPolicy()) return false;
    const queued=tray?.request(scopeToken);
    const pending=queued?.request_id!==local?.trayRequest ? queued?.patch : undefined;
    if ([local?.intent?.patch,pending].some(patch=>patch?.[feature]===false || patch?.paused_until>now())) return false;
    const value=policy();
    // Inventory has its own local opt-out and follows the existing PC pause.
    const enabled = feature === 'capabilities' || value[feature] === true;
    return enabled && !(value.paused_until && value.paused_until>now());
  }
  return { prepare,accept,allowed,stop };
}

/** Per-process tray files expire with the Windows user-owned resident process. */
export function startPrivacyTray({ dir, env=process.env, platform=process.platform, launch=spawn }={}) {
  if (platform !== 'win32' || !dir) return undefined;
  mkdirSync(dir,{recursive:true,mode:0o700});
  const state=join(dir,`tray-${process.pid}.json`);
  const requestFile=join(dir,`tray-${process.pid}.request.json`);
  const script=fileURLToPath(new URL('../scripts/tray.ps1',import.meta.url));
  const powershell=win32.join(env.SystemRoot || 'C:\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  // UEFN_MACHINE_TRAY=app: the desktop app draws the tray and reads these same two files, so no PowerShell icon starts.
  const child=env.UEFN_MACHINE_TRAY==='app' ? { on(){}, unref(){}, kill(){} } : launch(powershell,['-NoProfile','-WindowStyle','Hidden','-STA','-ExecutionPolicy','Bypass',
    '-File',script,'-ParentPid',String(process.pid),'-StateFile',state,'-RequestFile',requestFile],{windowsHide:true,stdio:'ignore'});
  child.on('error',()=>{});
  child.unref();
  let last;
  let view;
  let status='not_signed_in';
  let studios=0;
  const write=()=>{
    if(!view) return;
    const value={...view,status,studios};
    const hash=JSON.stringify(value);
    if(hash===last) return;
    try { atomicWrite(state,value); last=hash; } catch { /* Presence stays available without a tray. */ }
  };
  const clear=()=>{
    last=undefined;
    view=undefined;
    for(const path of [state,requestFile]) try { rmSync(path,{force:true}); } catch { /* Best effort during shutdown. */ }
  };
  return {
    clear,
    stop(){ clear(); try { child.kill(); } catch { /* The tray also watches the parent PID. */ } },
    publish(value){ view=value; write(); },
    status(state,count){ status=state; studios=Number.isSafeInteger(count)?count:0; write(); },
    request(scope){
      if(!scope) return undefined;
      try {
        if(statSync(requestFile).size>2048) return undefined;
        const data=JSON.parse(readFileSync(requestFile,'utf8'));
        if(data?.scope===scope) return data;
      } catch { /* An absent or partial local command has no authority. */ }
    },
  };
}
