// The same verified runtime owns the Epic, Python and Verse editor transports.
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { powershellExe, windowsPowerShellEnv } from './epic-update-state.js';

const runtimeLock = new AsyncLocalStorage();
const editorRequest = new AsyncLocalStorage();
const RUNTIME_ID = /^[0-9a-f]{64}$/;
const MAX_WAIT_MS = 10 * 60_000;
const MUTEX_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$name = 'Global\UEFNMCP.EditorRuntime.v1.' + $env:UEFN_EDITOR_MUTEX_ID
$wait = [int]$env:UEFN_EDITOR_MUTEX_WAIT
$created = $false
$mutex = $null
$held = $false
try {
    if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
        $security = [System.Security.AccessControl.MutexSecurity]::new()
        $authenticated = [System.Security.Principal.SecurityIdentifier]::new([System.Security.Principal.WellKnownSidType]::AuthenticatedUserSid, $null)
        $owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
        $allow = [System.Security.AccessControl.AccessControlType]::Allow
        $rights = [System.Security.AccessControl.MutexRights]'Synchronize, Modify'
        $security.AddAccessRule([System.Security.AccessControl.MutexAccessRule]::new($owner, [System.Security.AccessControl.MutexRights]::FullControl, $allow))
        $security.AddAccessRule([System.Security.AccessControl.MutexAccessRule]::new($authenticated, $rights, $allow))
        try {
            $mutexAcl = 'System.Threading.MutexAcl' -as [type]
            if ($null -ne $mutexAcl) {
                $mutex = $mutexAcl::Create($false, $name, [ref]$created, $security)
            } else {
                $mutex = [System.Threading.Mutex]::new($false, $name, [ref]$created, $security)
            }
        } catch {
            if ($null -ne $mutexAcl) { $mutex = $mutexAcl::OpenExisting($name, $rights) }
            else { $mutex = [System.Threading.Mutex]::OpenExisting($name, $rights) }
        }
    } else {
        $mutex = [System.Threading.Mutex]::new($false, $name)
    }
    try { $held = $mutex.WaitOne($wait) }
    catch {
        if ($_.Exception -isnot [System.Threading.AbandonedMutexException] -and
            $_.Exception.InnerException -isnot [System.Threading.AbandonedMutexException]) { throw }
        $held = $true
    }
    if (!$held) { [Console]::Out.WriteLine('busy'); exit 2 }
    [Console]::Out.WriteLine('held')
    [Console]::Out.Flush()
    # Wait for the parent's private pipe to close. It also closes if the parent exits.
    $null = [Console]::In.Read()
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    if ($null -ne $mutex) { $mutex.Dispose() }
}
`;

export async function acquireEditorRuntimeMutex(id, { signal, waitMs = MAX_WAIT_MS, executable = powershellExe() } = {}) {
  if (!RUNTIME_ID.test(id)) throw new Error('invalid_editor_runtime_identity');
  if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > MAX_WAIT_MS) throw new Error('invalid_editor_runtime_wait');
  signal?.throwIfAborted();
  const child = spawn(executable, [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(MUTEX_SCRIPT, 'utf16le').toString('base64'),
  ], {
    env: windowsPowerShellEnv(process.env, { UEFN_EDITOR_MUTEX_ID: id, UEFN_EDITOR_MUTEX_WAIT: String(waitMs) }),
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  let exited = false;
  const closed = new Promise(resolve => child.once('close', () => { exited = true; resolve(); }));
  const release = async () => { child.stdin.end(); await closed; };
  try {
    await new Promise((resolve, reject) => {
      let output = '';
      child.stdout.setEncoding('utf8');
      const finish = error => {
        clearTimeout(timer);
        child.stdout.removeListener('data', onData);
        signal?.removeEventListener('abort', onAbort);
        error ? reject(error) : resolve();
      };
      const onAbort = () => { child.kill(); finish(signal.reason); };
      const onData = chunk => {
        output += chunk;
        if (output.length > 128) return finish(new Error('editor_runtime_lock_unavailable'));
        if (!output.includes('\n')) return;
        const line = output.trim();
        finish(line === 'held' ? null : new Error(line === 'busy' ? 'editor_runtime_busy' : 'editor_runtime_lock_unavailable'));
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(new Error('editor_runtime_lock_unavailable'));
      }, waitMs + 15_000);
      child.once('error', () => finish(new Error('editor_runtime_lock_unavailable')));
      child.once('close', () => finish(new Error('editor_runtime_lock_unavailable')));
      child.stdout.on('data', onData);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    signal?.throwIfAborted();
    if (exited) throw new Error('editor_runtime_lock_unavailable');
    return release;
  } catch (error) {
    if (!exited) child.kill();
    await release();
    throw error;
  }
}

export async function withEditorRequestCancellation(signal, operation) {
  const scope = { signal };
  try {
    return await editorRequest.run(scope, operation);
  } finally {
    scope.signal = undefined;
  }
}

export function editorRequestSignal() {
  return editorRequest.getStore()?.signal;
}

export function activeEditorRuntime() {
  const active = runtimeLock.getStore();
  return active?.held ? active.id : null;
}

export async function withEditorRuntimeLock(id, operation, { signal = editorRequestSignal(), acquire = acquireEditorRuntimeMutex } = {}) {
  signal?.throwIfAborted();
  if (!id) return operation();
  const active = activeEditorRuntime();
  if (active && active !== id) throw new Error('native_editor_identity_changed');
  if (active === id) return operation();

  const release = await acquire(id, { signal });
  const lease = { id, held: true };
  try {
    signal?.throwIfAborted();
    return await runtimeLock.run(lease, operation);
  } finally {
    lease.held = false;
    await release();
  }
}
