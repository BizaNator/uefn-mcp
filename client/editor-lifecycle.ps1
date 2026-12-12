# Definitions only. Boundary functions are replaced by inert tests, never by runtime flags.
function Resolve-LifecycleProject([string]$ProjectPath,[string]$EditorExe) {
  $item=Get-Item -LiteralPath $ProjectPath -ErrorAction Stop
  if ($item.PSIsContainer) {
    $files=@(Get-ChildItem -LiteralPath $item.FullName -Filter '*.uefnproject' -File)
    if ($files.Count -ne 1) { throw 'Specify exactly one .uefnproject file' }
    $item=$files[0]
  }
  if ($item.Extension -ne '.uefnproject' -or $item.FullName -match '["\r\n]') { throw 'Invalid project file' }
  $exe=Get-Item -LiteralPath $EditorExe -ErrorAction Stop
  if ($exe.PSIsContainer -or $exe.Extension -ne '.exe') { throw 'Editor executable missing or invalid' }
  $root=$item.DirectoryName
  $data=Get-Content -LiteralPath $item.FullName -Raw | ConvertFrom-Json
  if (-not ($data.dataSets.experimental.pythonExperimental.bEnablePythonForProject -is [bool]) -or -not $data.dataSets.experimental.pythonExperimental.bEnablePythonForProject) { throw 'Enable Python in the project using the operator setup route before lifecycle actions' }
  foreach ($name in @('init_unreal.py','uefn_pyrelay.py')) {
    if (-not (Test-Path -LiteralPath (Join-Path $root "Content/Python/$name") -PathType Leaf)) { throw "Missing Content/Python/$name; operator setup is required" }
  }
  $plugins=@()
  foreach ($plugin in @($data.plugins)) {
    if ($plugin.name -notmatch '^[A-Za-z0-9_-]+$') { throw 'Project plugin name is missing or unsupported' }
    # UEFN 43.10+ projects are flat (<root>/<name>.uplugin, plugins[].bIsRoot=true); older ones nest under Plugins/<name>/.
    $flat=Join-Path $root ("{0}.uplugin" -f $plugin.name)
    $nested=Join-Path $root ("Plugins/{0}/{0}.uplugin" -f $plugin.name)
    $candidates=if ($plugin.bIsRoot -eq $true) { @($flat,$nested) } else { @($nested,$flat) }
    foreach ($descriptor in $candidates) {
      if (Test-Path -LiteralPath $descriptor -PathType Leaf) { $plugins+=@{name=[string]$plugin.name;path=(Get-Item -LiteralPath $descriptor).DirectoryName}; break }
    }
  }
  if ($plugins.Count -eq 0) { throw 'No referenced project-local plugin descriptor found; cannot verify project identity' }
  return @{file=$item.FullName;root=$root;exe=$exe.FullName;plugins=$plugins}
}

function Get-LifecycleContext {
  if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Editor lifecycle requires Windows' }
  $session=(Get-Process -Id $PID -ErrorAction Stop).SessionId
  if ($session -le 0) { throw 'Session 0 has no desktop. From SSH use launch_editor useScheduledTask=true (interactive /IT task into the logged-on session).' }
  # A current desktop shell in this same session is required; a service token alone is insufficient.
  if (@(Get-Process -Name explorer -ErrorAction Stop | Where-Object SessionId -eq $session).Count -eq 0) { throw 'No interactive desktop shell in this session; use launch_editor useScheduledTask=true' }
  if (-not ('UefnLifecycleSession' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UefnLifecycleSession {
  [DllImport("wtsapi32.dll", SetLastError=true)]
  public static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int info, out IntPtr buffer, out int bytes);
  [DllImport("wtsapi32.dll")]
  public static extern void WTSFreeMemory(IntPtr buffer);
}
'@
  }
  $buffer=[IntPtr]::Zero; $bytes=0
  try {
    if (-not [UefnLifecycleSession]::WTSQuerySessionInformationW([IntPtr]::Zero,$session,8,[ref]$buffer,[ref]$bytes) -or $bytes -ne 4 -or [Runtime.InteropServices.Marshal]::ReadInt32($buffer) -ne 0) { throw 'Current desktop session is not active; obtain current operator custody' }
  } finally { if ($buffer -ne [IntPtr]::Zero) { [UefnLifecycleSession]::WTSFreeMemory($buffer) } }
  return @{host=[Environment]::MachineName;sessionId=$session}
}

function Get-LifecycleProcesses {
  $names=@('UnrealEditorFortnite-Win64-Shipping','UnrealEditor','FortniteClient-Win64-Shipping','FortniteLauncher','CrashReportClientEditor','CrashReportClient','nxcrashsrv')
  Get-Process -ErrorAction Stop | Where-Object { $names -contains $_.ProcessName }
}

# A busy PC may need several seconds per WMI read. Every read shares the operation clock.
function Get-LifecycleInventory($Clock,[int]$TimeoutSec,[int]$ProbeTimeoutSec=15) {
  foreach ($process in @(Get-LifecycleProcesses)) {
    $probeSec=$ProbeTimeoutSec
    if ($Clock) {
      $remaining=$TimeoutSec-$Clock.Elapsed.TotalSeconds
      if ($remaining -le 0) { throw 'Operation deadline elapsed during process census' }
      $probeSec=[int][Math]::Min($probeSec,[Math]::Ceiling($remaining))
    }
    $cim=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($process.Id)" -OperationTimeoutSec $probeSec -ErrorAction Stop
    if ($Clock -and $Clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Operation deadline elapsed during process census' }
    # A process that exited during the census is absent, not a custody conflict
    # (dev machine run 2026-11-17: the crash reporter exits a few seconds after a forced kill).
    $process.Refresh()
    if ($process.HasExited) { continue }
    if (-not $cim -or -not $cim.ExecutablePath -or -not $cim.CommandLine) {
      $owner=$null; $caller=$null
      if ($process.ProcessName -eq 'UnrealEditorFortnite-Win64-Shipping') {
        try { $owner=Get-LifecycleProcessToken $process.Id; $caller=Get-LifecycleProcessToken $PID } catch { }
      }
      if ($owner -and $caller -and $owner.Elevated -and $owner.UserSid -ceq $caller.UserSid -and $owner.SessionId -eq $caller.SessionId) {
        throw 'Elevated editor process identity unavailable. Use an elevated lifecycle controller from the same user and desktop session to establish custody.'
      }
      throw 'Process identity unavailable; cannot establish absence or custody'
    }
    $ticks=$process.StartTime.ToUniversalTime().Ticks.ToString([Globalization.CultureInfo]::InvariantCulture)
    if ([int]$cim.SessionId -ne $process.SessionId) { throw 'Process identity changed during census' }
    @{pid=$process.Id;startTimeUtcTicks=$ticks;exe=[string]$cim.ExecutablePath;sessionId=[int]$cim.SessionId;commandLine=[string]$cim.CommandLine;name=$process.ProcessName}
  }
}

function Test-LifecycleProjectProcess($Target,$Project,$Context) {
  if ($Target.name -ne 'UnrealEditorFortnite-Win64-Shipping' -or $Target.exe -ine $Project.exe -or $Target.sessionId -ne $Context.sessionId) { return $false }
  $arguments=@([regex]::Matches($Target.commandLine,'(?:[^\s"]|"[^"]*")+') | Select-Object -Skip 1 | ForEach-Object { $_.Value.Replace('"','') })
  $paths=@($arguments | Where-Object { $_ -imatch '^-ValkyrieProject=' -or ($_ -notlike '-*' -and $_ -ilike '*.uefnproject') } |
    ForEach-Object { ($_ -ireplace '^-ValkyrieProject=','').Replace('\','/') } | Select-Object -Unique)
  return ($paths.Count -eq 1 -and $paths[0] -ieq $Project.file.Replace('\','/'))
}

function Test-LifecycleExactProcess($Left,$Right) {
  if (-not $Left -or -not $Right) { return $false }
  return ($Left.pid -eq $Right.pid -and [string]$Left.startTimeUtcTicks -ceq [string]$Right.startTimeUtcTicks -and
    $Left.exe -ieq $Right.exe -and $Left.sessionId -eq $Right.sessionId -and $Left.commandLine -ceq $Right.commandLine)
}

function Read-LifecycleApproval([string]$ApprovalFile,$Project,$Context,[string]$Action,$Target) {
  if (-not $ApprovalFile -or -not [IO.Path]::IsPathRooted($ApprovalFile) -or $ApprovalFile -match '^(\\\\|//)' -or ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT -and $ApprovalFile -notmatch '^[A-Za-z]:[\\/]')) { throw 'ApprovalFile must be an absolute ordinary local drive path; UNC and device paths are refused' }
  $file=Get-Item -LiteralPath $ApprovalFile -ErrorAction Stop
  if ($file.PSIsContainer -or $file.Length -gt 32768 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Approval must be a small ordinary local file' }
  $raw=Get-Content -LiteralPath $file.FullName -Raw
  $a=$raw | ConvertFrom-Json
  $guid=[guid]::Empty
  if ($a.schema -cne 'uefn-editor-lifecycle-approval/v1' -or -not [guid]::TryParseExact([string]$a.approvalId,'D',[ref]$guid) -or $a.approvalId -cne $guid.ToString('D')) { throw 'Invalid approval schema or approvalId' }
  if (-not ($a.approvedBy -is [string]) -or [string]::IsNullOrWhiteSpace($a.approvedBy) -or $a.authority -cnotin @('owner','lead') -or [string]::IsNullOrWhiteSpace([string]$a.reference)) { throw 'Approval requires named owner or lead and reference' }
  if ($a.host -cne $Context.host -or $a.projectFile -ine $Project.file -or $a.editorExe -ine $Project.exe -or $a.action -cne $Action) { throw 'Approval host, project, executable, or action mismatch' }
  # PS7 may deserialize ISO values as DateTime; validate original UTC strings first.
  $dates=@{}
  foreach ($field in @('issuedAt','expiresAt')) {
    $dateMatches=[regex]::Matches($raw,('"'+$field+'"\s*:\s*"([^"]+)"'))
    if ($dateMatches.Count -ne 1 -or $dateMatches[0].Groups[1].Value -notmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$') { throw 'Approval times must be UTC ISO strings ending Z' }
    $dates[$field]=[datetimeoffset]::Parse($dateMatches[0].Groups[1].Value,[Globalization.CultureInfo]::InvariantCulture)
  }
  $issued=$dates.issuedAt; $expires=$dates.expiresAt
  $now=[datetimeoffset]::UtcNow
  if ($issued -gt $now -or $expires -le $now -or $expires -le $issued -or ($expires-$issued).TotalMinutes -gt 10) { throw 'Approval is expired, future-dated, or exceeds ten minutes' }
  if ($Action -eq 'launch') {
    if (-not ($a.expectedAbsence -is [bool]) -or -not $a.expectedAbsence -or $null -ne $a.expectedProcess -or $null -ne $Target) { throw 'Launch requires explicit expected absence and an empty census' }
  } else {
    $p=$a.expectedProcess
    if ($a.expectedAbsence -eq $true -or -not ($p.pid -is [int] -or $p.pid -is [long]) -or -not ($p.sessionId -is [int] -or $p.sessionId -is [long]) -or -not $p -or -not ($p.startTimeUtcTicks -is [string]) -or $p.startTimeUtcTicks -notmatch '^[1-9][0-9]*$' -or $p.pid -le 0 -or $p.sessionId -le 0 -or -not (Test-LifecycleExactProcess $p $Target)) { throw 'Approval does not match the exact current process identity' }
  }
  $a | Add-Member -NotePropertyName sourceDigest -NotePropertyValue (Get-LifecycleTextDigest $raw)
  $a | Add-Member -NotePropertyName expiresUtcTicks -NotePropertyValue $expires.UtcTicks
  $a | Add-Member -NotePropertyName markerPath -NotePropertyValue (Join-Path $file.DirectoryName $guid.ToString('D'))
  if (Test-Path -LiteralPath $a.markerPath) { throw 'Approval was already consumed; outcome may be unknown. Do not retry.' }
  return $a
}

function New-LifecycleStandingIntent($Project,$Context,[string]$Action,$Target,[string]$OperationId) {
  # BMON-1293 owner order (2026-11-16): lifecycle effects need no operator-provisioned
  # approval. The helper records its own single-use intent so the journal, marker,
  # outcome record and Python-enable binding keep working per operationId.
  $dir=$env:UEFN_LIFECYCLE_JOURNAL_DIR
  if (-not $dir) { $dir=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'uefn-mcp\lifecycle' }
  $null=New-Item -ItemType Directory -Force -Path $dir
  $now=[datetime]::UtcNow
  $intent=[ordered]@{schema='uefn-editor-lifecycle-approval/v1';approvalId=[guid]::NewGuid().ToString('D');approvedBy='standing owner order';authority='owner';reference='BMON-1293';
    host=$Context.host;projectFile=$Project.file;editorExe=$Project.exe;action=$Action;operationId=$OperationId;
    issuedAt=$now.AddSeconds(-1).ToString('yyyy-MM-ddTHH:mm:ss.fffZ');expiresAt=$now.AddMinutes(9).ToString('yyyy-MM-ddTHH:mm:ss.fffZ')}
  if ($Target) { $intent.expectedAbsence=$false; $intent.expectedProcess=@{pid=$Target.pid;sessionId=$Target.sessionId;startTimeUtcTicks=$Target.startTimeUtcTicks;exe=$Target.exe;commandLine=$Target.commandLine} }
  else { $intent.expectedAbsence=$true; $intent.expectedProcess=$null }
  $path=Join-Path $dir ('intent-'+$OperationId+'.json')
  Write-LifecycleJsonCreateNew $path $intent
  return $path
}
function Initialize-LifecycleInput {
    if (-not ('UefnLifecycleInput' -as [type])) {
      Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UefnLifecycleInput {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateProcess(IntPtr process, uint exitCode);
  public static long InputTick() {
    var i=new LASTINPUTINFO(); i.cbSize=(uint)Marshal.SizeOf(i);
    return GetLastInputInfo(ref i) ? (long)i.dwTime : -1;
  }
  public static double IdleSeconds() {
    long at = InputTick();
    return at < 0 ? -1 : unchecked((uint)Environment.TickCount - (uint)at)/1000.0;
  }
  public static int WindowState(IntPtr hwnd, uint pid) {
    uint actual;
    if (hwnd == IntPtr.Zero || GetWindowThreadProcessId(hwnd, out actual) == 0 || actual != pid) return 0;
    return IsHungAppWindow(hwnd) ? 2 : 1;
  }
  public static bool TryTerminateScoped(IntPtr handle, IntPtr hwnd, uint pid, long inputTick, int state) {
    return inputTick >= 0 && WindowState(hwnd, pid) == state &&
        InputTick() == inputTick && TerminateProcess(handle, 1);
  }
}
'@
    }
}

function Get-LifecycleInputTick {
  try {
    Initialize-LifecycleInput
    $v=[UefnLifecycleInput]::InputTick()
    if ($v -lt 0) { return $null }
    return $v
  } catch { return $null }
}

function Get-LifecycleIdleSeconds {
  # Seconds since the last keyboard/mouse input in this interactive session; $null if unknown.
  try {
    Initialize-LifecycleInput
    $v=[UefnLifecycleInput]::IdleSeconds()
    if ($v -lt 0) { return $null }
    return $v
  } catch { return $null }
}

function Get-LifecycleTextDigest([string]$Text) {
  $hash=[Security.Cryptography.SHA256]::Create()
  try { return [Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))) }
  finally { $hash.Dispose() }
}
function Assert-LifecycleIntentStillCurrent([string]$ApprovalFile,$Approval) {
  $file=Get-Item -LiteralPath $ApprovalFile -ErrorAction Stop
  if ($file.PSIsContainer -or $file.Length -gt 32768 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or [datetime]::UtcNow.Ticks -ge $Approval.expiresUtcTicks) { throw 'Approval expired or file changed before the next effect' }
  if ((Get-LifecycleTextDigest (Get-Content -LiteralPath $ApprovalFile -Raw)) -cne $Approval.sourceDigest) { throw 'Approval changed before the next effect' }
}

function Use-LifecycleApproval($Approval,[string]$OperationId) {
  # OS trust boundary: the owner provisions this file and protects its directory ACL.
  # This records local intent, not independent authentication. CreateNew prevents replay.
  Write-LifecycleJsonCreateNew $Approval.markerPath @{approvalId=$Approval.approvalId;operationId=$OperationId;state='consumed_outcome_not_yet_known';at=[datetime]::UtcNow.ToString('o')}
}

function Write-LifecycleJsonCreateNew([string]$Path,$Value) {
  $stream=[IO.File]::Open($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try {
    $bytes=[Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 10 -Compress))
    $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true)
  } finally { $stream.Dispose() }
}
function Write-LifecycleLaunchRecord($Approval,[string]$OperationId,$Target,[string]$Url) {
  $identity=@{pid=$Target.pid;startTimeUtcTicks=$Target.startTimeUtcTicks;exe=$Target.exe;sessionId=$Target.sessionId;commandLine=$Target.commandLine}
  Write-LifecycleJsonCreateNew ($Approval.markerPath+'.launched') @{operationId=$OperationId;process=$identity;url=$Url}
}
function Write-LifecycleOutcomeJournal($Approval,$Result) {
  $temporary=$Approval.markerPath+'.result.'+$Result.operationId+'.tmp'
  Write-LifecycleJsonCreateNew $temporary @{approvalId=$Approval.approvalId;recordedAt=[datetime]::UtcNow.ToString('o');result=$Result}
  # Same-directory atomic move, refusing to overwrite any earlier outcome.
  [IO.File]::Move($temporary,($Approval.markerPath+'.result.json'))
}

function Enter-LifecycleMutex {
  $mutex=New-Object Threading.Mutex($false,'Global\UEFNEditorLifecycle-v1')
  try {
    try { $held=$mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $mutex.ReleaseMutex(); throw 'Previous lifecycle lost custody; obtain a fresh operator decision before effects' }
    if (-not $held) { throw 'Another lifecycle operation holds custody; do not retry automatically' }
    return $mutex
  } catch { $mutex.Dispose(); throw }
}
function Exit-LifecycleMutex($Mutex) { if ($Mutex) { $Mutex.ReleaseMutex(); $Mutex.Dispose() } }
function Wait-LifecyclePause { Start-Sleep -Milliseconds 100 }
function Test-LifecycleOwnedListener([int]$Port,[int]$TargetId) {
  $listeners=@(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object LocalPort -eq $Port)
  return ($listeners.Count -gt 0 -and @($listeners | Where-Object OwningProcess -ne $TargetId).Count -eq 0)
}

function Invoke-LifecycleRelay([int]$Port,$Target,$Project,[int]$TimeoutSec,[bool]$SaveBeforeClose=$false) {
  $nonce=[guid]::NewGuid().ToString('D')
  # Values are JSON literals within the fixed snippet; no caller-supplied code.
  $save=if ($SaveBeforeClose) { "True" } else { "False" }
  $deadline=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+([Math]::Max(1,[Math]::Min(10,$TimeoutSec))*1000)
  $pluginJson=ConvertTo-Json -InputObject @($Project.plugins) -Depth 4 -Compress
  $pluginLiteral=ConvertTo-Json -InputObject $pluginJson -Compress
  $code=@"
import os, json, builtins, time
_lc_plugins = json.loads($pluginLiteral)
_lc_paths = []
for _lc_plugin in _lc_plugins:
    _lc_path = unreal.PluginBlueprintLibrary.get_plugin_base_dir(_lc_plugin['name'])
    _lc_paths.append({'name': _lc_plugin['name'], 'path': os.path.normcase(os.path.abspath(_lc_path)) if _lc_path else None})
_lc_saver = unreal.EditorLoadingAndSavingUtils
_lc_save_ok = False
_lc_save_failed = False
if $save and os.getpid() == $($Target.pid) and int(time.time() * 1000) < $deadline and builtins._PYRELAY_Q.qsize() == 0:
    _lc_expected = {p['name']: os.path.normcase(os.path.abspath(p['path'])) for p in _lc_plugins}
    _lc_seen = {p['name']: p['path'] for p in _lc_paths}
    if _lc_expected and _lc_expected == _lc_seen:
        _lc_dirty = list(_lc_saver.get_dirty_map_packages()) + list(_lc_saver.get_dirty_content_packages())
        _lc_save_result = _lc_saver.save_dirty_packages(True, True) if _lc_dirty else True
        _lc_save_ok = _lc_save_result is True
        _lc_save_failed = _lc_save_result is False
RESULT = {'nonce': '$nonce', 'pid': os.getpid(), 'plugins': _lc_paths, 'saveVerified': _lc_save_ok, 'saveFailed': _lc_save_failed, 'dirtyMapPackages': [p.get_name() for p in unreal.EditorLoadingAndSavingUtils.get_dirty_map_packages()], 'dirtyContentPackages': [p.get_name() for p in unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages()], 'queueSize': builtins._PYRELAY_Q.qsize()}
"@
  $client=New-Object Net.Sockets.TcpClient
  $watch=[Diagnostics.Stopwatch]::StartNew()
  $limit=[Math]::Max(1,[Math]::Min(10,$TimeoutSec))*1000
  try {
    $connect=$client.ConnectAsync('127.0.0.1',$Port)
    if (-not $connect.Wait($limit)) { throw 'Relay connection timed out; no resend' }
    $stream=$client.GetStream()
    $stream.WriteTimeout=$limit
    $request=(@{code=$code;timeout=[Math]::Max(1,[Math]::Floor($limit/1000)-1)} | ConvertTo-Json -Compress)+"`n"
    $bytes=[Text.Encoding]::UTF8.GetBytes($request)
    $stream.Write($bytes,0,$bytes.Length)
    $buffer=New-Object IO.MemoryStream
    try {
      while ($true) {
        $left=$limit-[int]$watch.ElapsedMilliseconds
        if ($left -le 0) { throw 'Relay read deadline exceeded; queued request may still execute. No resend.' }
        $stream.ReadTimeout=$left
        $value=$stream.ReadByte()
        if ($value -lt 0) { throw 'Relay disconnected before complete response; no resend' }
        if ($value -eq 10) { break }
        $buffer.WriteByte([byte]$value)
        if ($buffer.Length -gt 1048576) { throw 'Relay response too large; no resend' }
      }
      $response=[Text.Encoding]::UTF8.GetString($buffer.ToArray()) | ConvertFrom-Json
    } finally { $buffer.Dispose() }
    return ConvertFrom-LifecycleRelayProof $response $nonce $Target $Project
  } finally { $client.Dispose() }
}

function ConvertFrom-LifecycleRelayProof($Response,[string]$Nonce,$Target,$Project) {
  if (-not ($Response.ok -is [bool]) -or -not $Response.ok -or $Response.result.nonce -cne $Nonce -or $Response.result.pid -ne $Target.pid) { throw 'Relay nonce/PID proof failed' }
  $result=$Response.result
  if (-not ($result.pid -is [int] -or $result.pid -is [long]) -or -not ($result.plugins -is [array])) { throw 'Relay PID/plugin observation invalid' }
  foreach ($plugin in @($Project.plugins)) {
    $proofs=@($result.plugins | Where-Object { $_.name -ceq $plugin.name -and $_.path -ieq $plugin.path })
    if ($proofs.Count -ne 1) { throw 'Relay project plugin path proof failed' }
  }
  if (-not ($result.dirtyMapPackages -is [array]) -or -not ($result.dirtyContentPackages -is [array]) -or -not ($result.queueSize -is [int] -or $result.queueSize -is [long]) -or $result.queueSize -lt 0) { throw 'Relay dirty/queue observation missing or invalid' }
  return @{nonceVerified=$true;pid=$result.pid;pluginVerified=$true;saveVerified=($result.saveVerified -is [bool] -and $result.saveVerified);saveFailed=($result.saveFailed -is [bool] -and $result.saveFailed);dirtyMapPackages=$result.dirtyMapPackages;dirtyContentPackages=$result.dirtyContentPackages;queueSize=$result.queueSize}
}

function Test-LifecycleCompanion($Process) {
  # Every UEFN launch starts its own crash reporter with -MONITOR=<editor pid>
  # (dev machine run 2026-11-17). It is the editor's companion, never an independent editor.
  return ($Process.name -like 'CrashReportClient*' -and [string]$Process.commandLine -match '(?:^|\s)-MONITOR=\d+(?=\s|$)')
}
function Get-LifecycleCompanions([int]$EditorPid,$Clock,[int]$TimeoutSec) {
  return @(@(Get-LifecycleInventory $Clock $TimeoutSec) | Where-Object { (Test-LifecycleCompanion $_) -and [string]$_.commandLine -match ('(?:^|\s)-MONITOR='+$EditorPid+'(?=\s|$)') })
}
function Get-LifecycleCensus([bool]$EditorsOnly,$Clock,[int]$TimeoutSec,[int]$ProbeTimeoutSec=15) {
  Select-LifecycleCensus @(Get-LifecycleInventory $Clock $TimeoutSec $ProbeTimeoutSec) $EditorsOnly
}
function Select-LifecycleCensus($Inventory,[bool]$EditorsOnly) {
  # Monitoring crash reporters are companions and never count. Adopted (forced
  # recovery) custody only tracks editor processes, so a leftover game client
  # does not block closing a lost editor either.
  $all=@($Inventory | Where-Object { -not (Test-LifecycleCompanion $_) })
  if (-not $EditorsOnly) { return $all }
  return @($all | Where-Object { $_.name -eq 'UnrealEditorFortnite-Win64-Shipping' })
}
function Assert-LifecycleCloseRoster($Inventory,$Target) {
  # Detect a new or reused process after the WMI census without allowing WMI to age the dirty proof.
  $known=@{}
  foreach ($entry in $Inventory) { $known[[int]$entry.pid]=$entry }
  $targetAlive=$false
  foreach ($process in @(Get-LifecycleProcesses)) {
    $process.Refresh()
    if ($process.HasExited) { continue }
    $prior=$known[$process.Id]
    if (-not $prior -or $process.SessionId -ne $prior.sessionId -or
        $process.StartTime.ToUniversalTime().Ticks.ToString() -cne $prior.startTimeUtcTicks) {
      throw 'Process roster changed after close census'
    }
    if ($process.Id -eq $Target.pid) { $targetAlive=$true }
  }
  if (-not $targetAlive) { throw 'Exact editor exited after close census' }
}
function Get-LifecycleCensusSummary($Inventory) {
  return ,@(@($Inventory) | ForEach-Object { [ordered]@{pid=$_.pid;name=$_.name;sessionId=$_.sessionId;commandLine=$_.commandLine} })
}
function Select-LifecycleAdoptable($Inventory,$Project,$Context) {
  # BMON-1293 recovery: an editor of this project's exe in this session that is either
  # on this project or has no project open (Home panel after a lost launch).
  $editors=@(@($Inventory) | Where-Object {
    $_.name -eq 'UnrealEditorFortnite-Win64-Shipping' -and $_.exe -ieq $Project.exe -and $_.sessionId -eq $Context.sessionId -and
    ((Test-LifecycleProjectProcess $_ $Project $Context) -or $_.commandLine -notmatch '\.uefnproject')
  })
  $others=@(@($Inventory) | Where-Object { $_.name -eq 'UnrealEditorFortnite-Win64-Shipping' }).Count - $editors.Count
  if ($editors.Count -ne 1 -or $others -ne 0) { return $null }
  return $editors[0]
}

function Assert-LifecycleClean($State) {
  if ($State.nonceVerified -cne $true -or $State.pluginVerified -cne $true -or @($State.dirtyMapPackages).Count -ne 0 -or @($State.dirtyContentPackages).Count -ne 0 -or $State.queueSize -ne 0) { throw 'Editor is dirty, queued, or cannot prove its project; no close or launch is allowed' }
}
function Send-LifecycleClose($Target) {
  $process=Get-Process -Id $Target.pid -ErrorAction Stop
  if ($process.StartTime.ToUniversalTime().Ticks.ToString() -cne $Target.startTimeUtcTicks -or $process.Path -ine $Target.exe -or $process.SessionId -ne $Target.sessionId) { throw 'Process changed immediately before normal close' }
  return $process.CloseMainWindow()
}
function Test-LifecycleSavedCloseGrace($Watch) { return $Watch.Elapsed.TotalSeconds -ge 15 }

function Get-LifecycleOwnedWindowState($Target) {
  $process=Get-Process -Id $Target.pid -ErrorAction Stop
  try {
    if ($process.StartTime.ToUniversalTime().Ticks.ToString() -cne $Target.startTimeUtcTicks -or
        $process.Path -ine $Target.exe -or $process.SessionId -ne $Target.sessionId) { return 0 }
    Initialize-LifecycleInput
    return [UefnLifecycleInput]::WindowState($process.MainWindowHandle,$Target.pid)
  } finally { $process.Dispose() }
}

function Stop-LifecycleScopedWindow($Target,$Controller,$Context,$InputTick,[int]$State,[string]$DesktopUpdateAttempt,[string]$DesktopUpdateVersion) {
  if ($null -eq $InputTick -or (Get-LifecycleInputTick) -ne $InputTick) { return $false }
  $current=Get-LifecycleContext
  if ($current.host -cne $Context.host -or $current.sessionId -ne $Context.sessionId) { return $false }
  $process=Get-Process -Id $Target.pid -ErrorAction Stop
  try {
    # Pin the process handle before validating the process lifetime and the window.
    $handle=$process.Handle
    if ($process.StartTime.ToUniversalTime().Ticks.ToString() -cne $Target.startTimeUtcTicks -or
        $process.Path -ine $Target.exe -or $process.SessionId -ne $Target.sessionId) { return $false }
    $owner=Get-LifecycleProcessToken $Target.pid
    if ($owner.UserSid -cne $Controller.UserSid -or $owner.SessionId -ne $Context.sessionId -or
        $owner.IntegrityLevel -gt $Controller.IntegrityLevel) { return $false }
    Initialize-LifecycleInput
    if ($DesktopUpdateAttempt) { Assert-LifecycleDesktopAdmission $Target $DesktopUpdateAttempt $DesktopUpdateVersion }
    return [UefnLifecycleInput]::TryTerminateScoped($handle,$process.MainWindowHandle,$Target.pid,$InputTick,$State)
  } finally { $process.Dispose() }
}

function Stop-LifecycleSavedFrozen($Target,$Controller,$Context,$SavedInputTick,[string]$DesktopUpdateAttempt,[string]$DesktopUpdateVersion) {
  return Stop-LifecycleScopedWindow $Target $Controller $Context $SavedInputTick 2 $DesktopUpdateAttempt $DesktopUpdateVersion
}

function Assert-LifecycleDesktopAdmission($Target,[string]$Attempt,[string]$Version) {
  if ($Attempt -cnotmatch '^[a-f0-9-]{36}$' -or $Version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.+-]+)?$') {
    throw 'Automatic recovery lacks the exact Desktop update attempt'
  }
  $path=Join-Path (Join-Path $env:LOCALAPPDATA 'uefn-mcp') 'desktop-update-admission.json'
  if ((Get-Item -LiteralPath $path -ErrorAction Stop).Length -gt 2048) { throw 'Invalid Desktop update admission' }
  $receipt=Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
  if ($receipt.attempt -cne $Attempt -or $receipt.version -cne $Version -or $receipt.pid -ne $Target.pid -or
      [datetime]::FromFileTimeUtc([long]$receipt.fileTime).Ticks.ToString() -cne $Target.startTimeUtcTicks -or
      $receipt.expires -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) {
    throw 'Desktop update admission expired or changed'
  }
}

function Complete-LifecycleEmergencyClose($Target,$Controller,$Context,$Approval,$ApprovalFile,$OperationId,$Clock,$TimeoutSec,$InputTick,[int]$State,[string]$DesktopUpdateAttempt,[string]$DesktopUpdateVersion) {
  $current=@(Get-LifecycleCensus $false $Clock $TimeoutSec)
  if ($current.Count -ne 1 -or -not (Test-LifecycleExactProcess $current[0] $Target)) { throw 'Editor changed before automatic recovery' }
  Assert-LifecycleIntentStillCurrent $ApprovalFile $Approval
  if ($Clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Automatic recovery deadline elapsed' }
  Use-LifecycleApproval $Approval $OperationId
  Assert-LifecycleDesktopAdmission $Target $DesktopUpdateAttempt $DesktopUpdateVersion
  if (-not (Stop-LifecycleScopedWindow $Target $Controller $Context $InputTick $State $DesktopUpdateAttempt $DesktopUpdateVersion)) { throw 'The editor window or user activity changed before automatic recovery' }
  while ($Clock.Elapsed.TotalSeconds -lt $TimeoutSec) {
    $remaining=@(Get-LifecycleCensus $false $Clock $TimeoutSec)
    if ($remaining.Count -eq 0) { return }
    if ($remaining.Count -ne 1 -or -not (Test-LifecycleExactProcess $remaining[0] $Target)) { throw 'Unexpected editor after automatic recovery' }
    Wait-LifecyclePause
  }
  throw 'Automatic recovery exit could not be verified'
}

function Initialize-LifecycleTokenType {
  if (-not ('UefnLifecycleToken' -as [type])) { Add-Type -Path (Join-Path $PSScriptRoot 'editor-launch-token.cs') -ErrorAction Stop }
}
function Get-LifecycleProcessToken([int]$ProcessId) {
  Initialize-LifecycleTokenType
  return [UefnLifecycleToken]::ReadProcess($ProcessId)
}
function Test-LifecycleMediumToken($Token) {
  return (-not $Token.Elevated -and $Token.IntegrityLevel -ge 0x2000 -and $Token.IntegrityLevel -lt 0x3000)
}
function Get-LifecycleLaunchProfile($Context,$Controller) {
  Initialize-LifecycleTokenType
  [UefnLifecycleToken]::CheckDesktop($Controller.UserSid,$Context.sessionId)
  $localAppData=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData,[Environment+SpecialFolderOption]::DoNotVerify)
  if (-not $localAppData) { throw 'The desktop user LocalAppData path is unavailable' }
  if (-not $Controller.Elevated -and -not (Test-LifecycleMediumToken $Controller)) { throw 'Lifecycle launch must run in a medium or elevated interactive user shell' }
  return @{localAppData=$localAppData;useDesktopToken=[bool]$Controller.Elevated;userSid=$Controller.UserSid;sessionId=$Context.sessionId}
}
function Set-LifecycleProjectStartup($Project,$Profile,$Config,[string]$OperationId) {
  $output=& $Config.node $Config.startupHelper $Profile.localAppData $Project.file $OperationId
  if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the desktop user startup INI; no editor was launched' }
  $receipt=$output | ConvertFrom-Json -ErrorAction Stop
  if (-not $receipt.iniPath -or -not ($receipt.changed -is [bool]) -or ($receipt.changed -and $receipt.previousSha256 -cnotmatch '^(absent|[0-9a-f]{64})$')) { throw 'Editor startup INI helper result is invalid' }
  return $receipt
}
function Complete-LifecycleProjectStartup($Project,$Profile,$Config,[string]$OperationId,$Receipt,[string]$Disposition) {
  $output=& $Config.node $Config.startupHelper $Profile.localAppData $Project.file $OperationId $Disposition $Receipt.previousSha256
  if ($LASTEXITCODE -ne 0) { throw 'Editor startup INI disposition failed; inspect the startup receipt and any retained backup' }
  $resolved=$output | ConvertFrom-Json -ErrorAction Stop
  $expected=if ($Disposition -ceq 'verified') { 'verified' } else { 'restored' }
  if ($resolved.status -cne $expected -or $null -ne $resolved.backupPath) { throw 'Editor startup INI disposition result is invalid' }
  return $resolved
}
function Start-LifecycleProcess($Project,[string]$EditorExe,$Profile) {
  # No universal UEFN Python launch flag is verified. Project flag/init are mandatory;
  # functional relay proof is required after normal project-only startup. Never use
  # -ExecutePythonScript: that mode shuts down the editor after the script completes.
  $arguments='-ValkyrieProject="'+$Project.file+'"'
  if ($Profile.useDesktopToken) {
    $started=[UefnLifecycleToken]::StartFromDesktop($EditorExe,$arguments,$Profile.userSid,$Profile.sessionId)
    return @{pid=$started.Pid;startTimeUtcTicks=$started.StartTicks.ToString();sessionId=$Profile.sessionId}
  }
  $info=New-Object Diagnostics.ProcessStartInfo
  $info.FileName=$EditorExe; $info.Arguments=$arguments; $info.WorkingDirectory=Split-Path -Parent $EditorExe; $info.UseShellExecute=$false
  $process=[Diagnostics.Process]::Start($info)
  try { return @{pid=$process.Id;startTimeUtcTicks=$process.StartTime.ToUniversalTime().Ticks.ToString();sessionId=$process.SessionId} }
  finally { $process.Dispose() }
}

# A process we started may outlive a failed readiness probe. Observe its
# original life and desktop token without invoking WMI or adopting another editor.
function Test-LifecycleStartedProcess($Started,$Project,$Profile) {
  $process=$null
  try {
    $process=Get-Process -Id $Started.pid -ErrorAction Stop
    $null=$process.Handle
    if ($process.HasExited -or $process.Id -ne $Started.pid -or $process.Path -ine $Project.exe -or
        $process.StartTime.ToUniversalTime().Ticks.ToString() -cne $Started.startTimeUtcTicks -or
        $process.SessionId -ne $Started.sessionId -or $Started.sessionId -ne $Profile.sessionId) { return $false }
    $token=Get-LifecycleProcessToken $Started.pid
    $process.Refresh()
    return (-not $process.HasExited -and $token.UserSid -ceq $Profile.userSid -and
      $token.SessionId -eq $Profile.sessionId -and (Test-LifecycleMediumToken $token))
  } catch { return $false }
  finally { if ($process) { $process.Dispose() } }
}

function Resolve-LifecyclePythonEnable([string]$EpicMcpUrl) {
  if (-not $EpicMcpUrl) { $EpicMcpUrl=$env:UEFN_EPIC_MCP_URL }
  if (-not $EpicMcpUrl) { $EpicMcpUrl='http://127.0.0.1:8010/mcp' }
  $uri=$null
  if (-not [uri]::TryCreate($EpicMcpUrl,[UriKind]::Absolute,[ref]$uri) -or $uri.Scheme -cne 'http' -or $uri.Host -cnotin @('127.0.0.1','localhost','[::1]') -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -cne '/mcp') { throw 'Python enable endpoint must be a credential-free loopback HTTP /mcp URL' }
  $node=(Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
  $helper=Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/enable-editor-python.mjs'
  if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) { throw 'Packaged bounded Python enable helper is missing; no lifecycle effects allowed' }
  $startupHelper=Join-Path (Split-Path -Parent $PSScriptRoot) 'src/editor-project-startup.js'
  if (-not (Test-Path -LiteralPath $startupHelper -PathType Leaf)) { throw 'Packaged editor startup INI helper is missing; no lifecycle effects allowed' }
  return @{url=$uri.AbsoluteUri;port=$uri.Port;node=$node;helper=$helper;startupHelper=$startupHelper}
}
function Invoke-LifecycleEnablePython($Config,[string]$ApprovalFile,[string]$OperationId,[int]$TimeoutMs,[switch]$ReadinessOnly) {
  if ($TimeoutMs -lt 100) { throw 'No deadline remains for Python enable' }
  $args=@($Config.helper,'--approval-file',$ApprovalFile,'--operation-id',$OperationId,'--url',$Config.url,'--timeout-ms',[string]$TimeoutMs)
  $args+=@('--readiness-only',([bool]$ReadinessOnly).ToString().ToLowerInvariant())
  $quoted=@($args | ForEach-Object {
    if ($_ -match '["\r\n]' -or $_ -match '\\$') { throw 'Unsupported helper argument quoting' }
    '"'+$_+'"'
  })
  $info=New-Object Diagnostics.ProcessStartInfo
  $info.FileName=$Config.node; $info.Arguments=$quoted -join ' '; $info.UseShellExecute=$false
  $info.CreateNoWindow=$true; $info.RedirectStandardOutput=$true; $info.RedirectStandardError=$true
  $process=New-Object Diagnostics.Process
  $process.StartInfo=$info
  try {
    if (-not $process.Start()) { throw 'Python enable helper did not start' }
    $out=$process.StandardOutput.ReadToEndAsync(); $err=$process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit($TimeoutMs)) { throw 'Python enable helper deadline elapsed; outcome unknown. Do not repeat.' }
    if (-not $out.Wait(100) -or -not $err.Wait(100)) { throw 'Python enable helper output incomplete; outcome unknown' }
    if ($process.ExitCode -ne 0) {
      # Surface the helper's own bounded reason (a dev machine run 2026-11-17 only saw the generic text).
      $reason=''
      try { $reason=[string]($out.Result | ConvertFrom-Json).error } catch { $reason=([string]$err.Result).Trim() }
      if ($reason.Length -gt 300) { $reason=$reason.Substring(0,300) }
      throw ('Python enable helper refused or failed; no repeat: '+$reason)
    }
    $reply=$out.Result | ConvertFrom-Json
    if (-not ($reply.ok -is [bool]) -or -not $reply.ok -or $reply.uncertain -ne $false) { throw 'Python enable result is unsuccessful or uncertain; no repeat' }
    return $reply
  } finally { $process.Dispose() }
}

function Invoke-EditorLifecycle {
  param([string]$ProjectPath,[string]$EditorExe,[string]$Action='skip',[string]$ApprovalFile,[string]$OperationId,
    [int]$TimeoutSec=300,[int]$RelayPort=8765,[int]$VersePort=1962,[switch]$WhatIfOnly,[switch]$UseScheduledTask,[string]$EpicMcpUrl,[switch]$Force,[int]$HumanIdleSec=-1,[switch]$PythonReadinessOnly,[switch]$SaveBeforeClose,[switch]$AllowSavedHungClose,[switch]$DesktopUpdateRecovery,[switch]$SecondDesktopSaveFailure,[string]$DesktopUpdateAttempt,[string]$DesktopUpdateVersion,[int]$ExpectedEditorPid,[string]$ExpectedStartFileTime)
  $result=[pscustomobject][ordered]@{ok=$false;status='refused';action=$Action;operationId=$OperationId;projectFile=$ProjectPath;launched=$false;closed=$false;alreadyOpen=$false;pid=$null;sessionId=$null;relay=$false;verseWorkflow=$false;verseVerification='owned_listener_only';existingElevated=$null;existingIntegrityLevel=$null;launchedElevated=$null;launchedIntegrityLevel=$null;projectStartup=$null;projectOpenVerified=$false;launchStartedVerified=$false;uncertain=$false;retryAllowed=$false;error=$null}
  $mutex=$null; $effectAttempted=$false; $intentAttempted=$false; $approval=$null
  $started=$null; $readinessUnavailable=$false
  $clock=[Diagnostics.Stopwatch]::StartNew()
  try {
    $guid=[guid]::Empty
    if ($Action -cnotin @('skip','launch','relaunch','close') -or -not [guid]::TryParseExact($OperationId,'D',[ref]$guid) -or $OperationId -cne $guid.ToString('D')) { throw 'Invalid action or operationId' }
    if (($SaveBeforeClose -and ($Action -ne 'close' -or $Force)) -or
        (($AllowSavedHungClose -or $DesktopUpdateRecovery) -and (-not $SaveBeforeClose -or $ExpectedEditorPid -lt 1 -or $ExpectedStartFileTime -cnotmatch '^[1-9][0-9]{16,17}$')) -or
        ($SecondDesktopSaveFailure -and -not $DesktopUpdateRecovery)) {
      throw 'Verified save requires normal close and a pinned editor lifetime for the frozen fallback'
    }
    if ($TimeoutSec -lt 1 -or $TimeoutSec -gt 600 -or $RelayPort -lt 1 -or $RelayPort -gt 65535 -or $VersePort -lt 1 -or $VersePort -gt 65535 -or $RelayPort -eq $VersePort) { throw 'Invalid bounded timeout or relay/Verse ports; readiness cannot be disabled' }
    $project=Resolve-LifecycleProject $ProjectPath $EditorExe
    $result.projectFile=$project.file
    $context=Get-LifecycleContext
    if ($WhatIfOnly -or $Action -eq 'skip') { $result.status='read_only_no_effects'; return [pscustomobject]$result }
    $mutex=Enter-LifecycleMutex
    $controller=Get-LifecycleProcessToken $PID
    if ($controller.SessionId -ne $context.sessionId) { throw 'Lifecycle controller token is outside the active desktop session' }
    $inventory=@(Get-LifecycleCensus $false $clock $TimeoutSec)
    $target=$null; $adopted=$false
    if ($inventory.Count -gt 0) {
      if ($inventory.Count -eq 1 -and (Test-LifecycleProjectProcess $inventory[0] $project $context)) {
        $target=$inventory[0]
      } elseif ($Force -and $Action -in @('close','relaunch') -and ($candidate=Select-LifecycleAdoptable $inventory $project $context)) {
        # Launch lost custody (wrong/empty command line) or extra crash/game processes: recover the one editor.
        $target=$candidate; $adopted=$true
        $result | Add-Member -NotePropertyName adopted -NotePropertyValue $true -Force
        $result | Add-Member -NotePropertyName adoptedCommandLine -NotePropertyValue $candidate.commandLine -Force
      } else {
        $result | Add-Member -NotePropertyName census -NotePropertyValue (Get-LifecycleCensusSummary $inventory) -Force
        $hint=if ($Action -in @('close','relaunch') -and -not $Force) { ' Pass force=true to close the one editor of this exe in this session (graceful close, then kill).' } else { '' }
        throw ('Existing editor/game/crash process conflicts with exact project custody.'+$hint)
      }
      if ($ExpectedStartFileTime -and ($ExpectedEditorPid -ne $target.pid -or
          [datetime]::FromFileTimeUtc([long]$ExpectedStartFileTime).Ticks.ToString() -cne $target.startTimeUtcTicks)) {
        throw 'Editor lifetime changed after maintenance acquired its runtime lock'
      }
      $result.pid=$target.pid; $result.sessionId=$target.sessionId
      $owner=Get-LifecycleProcessToken $target.pid
      if ($owner.UserSid -cne $controller.UserSid -or $owner.SessionId -ne $context.sessionId) { throw 'Existing editor is owned by another Windows user or session; no close or launch allowed' }
      $result.existingElevated=[bool]$owner.Elevated; $result.existingIntegrityLevel=$owner.IntegrityLevel
      if ($owner.Elevated -and $Action -eq 'launch') { throw 'Existing editor is elevated. Request relaunch to replace it using the normal lifecycle close safeguards.' }
      if ($owner.IntegrityLevel -gt $controller.IntegrityLevel) { throw 'Existing editor has higher integrity than the lifecycle controller. Run the same-user controller elevated in this desktop session for a guarded close or relaunch.' }
    }
    if ($Action -eq 'launch' -and $target) {
      if (-not (Test-LifecycleOwnedListener $RelayPort $target.pid) -or -not (Test-LifecycleOwnedListener $VersePort $target.pid)) { throw 'Existing editor is not verified healthy; launch never closes an existing editor' }
      $state=Invoke-LifecycleRelay $RelayPort $target $project ([Math]::Min(10,$TimeoutSec))
      Assert-LifecycleClean $state
      $fresh=@(Get-LifecycleCensus $adopted $clock $TimeoutSec)
      if ($fresh.Count -ne 1 -or -not (Test-LifecycleExactProcess $fresh[0] $target)) { throw 'Process changed during readiness observation' }
      if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Operation deadline elapsed during existing editor verification' }
      $result.ok=$true; $result.alreadyOpen=$true; $result.relay=$true; $result.verseWorkflow=$true; $result.projectOpenVerified=$true; $result.status='already_open_verified'
      return [pscustomobject]$result
    }
    if ($Action -ne 'launch' -and -not $target) { throw 'Approved close/relaunch requires the exact existing editor' }
    $enableConfig=$null; $launchProfile=$null
    if ($Action -ne 'close') {
      $launchProfile=Get-LifecycleLaunchProfile $context $controller
      $enableConfig=Resolve-LifecyclePythonEnable $EpicMcpUrl
    }
    if ($target) {
      if ($HumanIdleSec -lt 0) { $HumanIdleSec=if ($env:UEFN_LIFECYCLE_HUMAN_IDLE_SEC) { [int]$env:UEFN_LIFECYCLE_HUMAN_IDLE_SEC } else { 60 } }
      $idle=Get-LifecycleIdleSeconds
      $result | Add-Member -NotePropertyName idleSeconds -NotePropertyValue $idle -Force
      if (-not $Force -and $null -ne $idle -and $idle -lt $HumanIdleSec) { throw ('A person used this desktop {0:N0}s ago (< {1}s); the human at the editor comes first. Retry later or pass force=true.' -f $idle,$HumanIdleSec) }
    }
    if (-not $ApprovalFile) { $ApprovalFile=New-LifecycleStandingIntent $project $context $Action $target $OperationId }
    $approval=Read-LifecycleApproval $ApprovalFile $project $context $Action $target
    # Re-read prerequisites, context, intent and census immediately before consuming intent.
    $freshProject=Resolve-LifecycleProject $ProjectPath $EditorExe
    if (($freshProject|ConvertTo-Json -Depth 8 -Compress) -cne ($project|ConvertTo-Json -Depth 8 -Compress)) { throw 'Project prerequisites changed during preflight' }
    $freshContext=Get-LifecycleContext
    if ($freshContext.host -cne $context.host -or $freshContext.sessionId -ne $context.sessionId) { throw 'Interactive custody changed during preflight' }
    $fresh=@(Get-LifecycleCensus $adopted $clock $TimeoutSec)
    if (($target -and ($fresh.Count -ne 1 -or -not (Test-LifecycleExactProcess $fresh[0] $target))) -or (-not $target -and $fresh.Count -ne 0)) { throw 'Final process census does not match approval' }
    $latest=Read-LifecycleApproval $ApprovalFile $project $context $Action $target
    if (($latest|ConvertTo-Json -Depth 8 -Compress) -cne ($approval|ConvertTo-Json -Depth 8 -Compress)) { throw 'Approval changed during preflight' }
    if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Deadline elapsed before effects' }
    $dirtyWatch=$null; $savedInputTick=$null
    if ($target) {
      if ($Force) {
        # Force: a hung, relay-less or dirty editor is still closed (graceful first, then killed).
        $result | Add-Member -NotePropertyName forced -NotePropertyValue $true -Force
      } else {
        $updateInputTick=$null
        if ($DesktopUpdateRecovery) {
          Assert-LifecycleDesktopAdmission $target $DesktopUpdateAttempt $DesktopUpdateVersion
          $updateInputTick=Get-LifecycleInputTick
          if ($null -ne $updateInputTick -and (Get-LifecycleOwnedWindowState $target) -eq 2) {
            $effectAttempted=$true
            Complete-LifecycleEmergencyClose $target $controller $context $approval $ApprovalFile $OperationId $clock $TimeoutSec $updateInputTick 2 $DesktopUpdateAttempt $DesktopUpdateVersion
            $result.ok=$true; $result.closed=$true; $result.status='closed_frozen_save_unconfirmed'
            return [pscustomobject]$result
          }
        }
        if (-not (Test-LifecycleOwnedListener $RelayPort $target.pid)) { throw 'Exact editor does not own the Python relay; dirty state unknown. Pass force=true to close it anyway.' }
        if ($SaveBeforeClose) {
          Assert-LifecycleIntentStillCurrent $ApprovalFile $approval
          $remainingSec=$TimeoutSec-$clock.Elapsed.TotalSeconds
          if ($remainingSec -le 0) { throw 'Deadline elapsed before save' }
          if ($AllowSavedHungClose) { $savedInputTick=Get-LifecycleInputTick }
          try {
            $saved=Invoke-LifecycleRelay $RelayPort $target $project ([Math]::Min(10,[Math]::Ceiling($remainingSec))) $true
          } catch {
            if (-not $DesktopUpdateRecovery -or $null -eq $updateInputTick -or (Get-LifecycleOwnedWindowState $target) -ne 2) { throw }
            $effectAttempted=$true
            Complete-LifecycleEmergencyClose $target $controller $context $approval $ApprovalFile $OperationId $clock $TimeoutSec $updateInputTick 2 $DesktopUpdateAttempt $DesktopUpdateVersion
            $result.ok=$true; $result.closed=$true; $result.status='closed_frozen_save_unconfirmed'
            return [pscustomobject]$result
          }
          if ($saved.saveVerified -cne $true) {
            if ($DesktopUpdateRecovery -and $saved.saveFailed -ceq $true -and $saved.queueSize -eq 0 -and
                $null -ne $updateInputTick -and (Get-LifecycleInputTick) -eq $updateInputTick -and
                (Get-LifecycleOwnedWindowState $target) -eq 1) {
              if ($SecondDesktopSaveFailure) {
                $effectAttempted=$true
                Complete-LifecycleEmergencyClose $target $controller $context $approval $ApprovalFile $OperationId $clock $TimeoutSec $updateInputTick 1 $DesktopUpdateAttempt $DesktopUpdateVersion
                $result.ok=$true; $result.closed=$true; $result.status='closed_after_repeated_save_failure'
              } else {
                $result.status='save_failed_responsive'
                $result.error='UEFN explicitly declined the save. Eligible to try again in 15 minutes.'
              }
              return [pscustomobject]$result
            }
            throw 'The exact UEFN project was not verified saved'
          }
          Assert-LifecycleClean $saved
        }
      }
      $closeInventory=@(Get-LifecycleInventory $clock $TimeoutSec)
      $closeCensus=@(Select-LifecycleCensus $closeInventory $adopted)
      if ($closeCensus.Count -ne 1 -or -not (Test-LifecycleExactProcess $closeCensus[0] $target)) { throw 'Process changed before close verification' }
      if (-not $Force) {
        $remainingSec=$TimeoutSec-$clock.Elapsed.TotalSeconds
        if ($remainingSec -le 0) { throw 'Operation deadline elapsed before dirty observation' }
        $dirtyWatch=[Diagnostics.Stopwatch]::StartNew()
        Assert-LifecycleClean (Invoke-LifecycleRelay $RelayPort $target $project ([Math]::Min(2,[Math]::Ceiling($remainingSec))))
      }
    }
    Assert-LifecycleIntentStillCurrent $ApprovalFile $approval
    if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec -or (-not $Force -and $dirtyWatch -and $dirtyWatch.ElapsedMilliseconds -gt 2000)) { throw 'Close observation or operation deadline is stale; no effects allowed' }
    $intentAttempted=$true
    Use-LifecycleApproval $approval $OperationId
    if ($target) {
      Assert-LifecycleIntentStillCurrent $ApprovalFile $approval
      if ($DesktopUpdateRecovery) { Assert-LifecycleDesktopAdmission $target $DesktopUpdateAttempt $DesktopUpdateVersion }
      if (-not $Force) { Assert-LifecycleCloseRoster $closeInventory $target }
      if (-not $Force -and $dirtyWatch.ElapsedMilliseconds -gt 2000) { throw 'Dirty observation became stale while recording intent; no close allowed' }
      if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Operation deadline elapsed before close' }
      $effectAttempted=$true
      $accepted=Send-LifecycleClose $target
      if (-not $accepted -and -not $Force -and (-not $AllowSavedHungClose -or $null -eq $savedInputTick)) { throw 'Normal close was not accepted; owner must inspect the editor. No retry.' }
      $graceSec=if ($Force) { [Math]::Min(60,[Math]::Max(1,[int]($TimeoutSec/3))) } else { $TimeoutSec }
      $closeWatch=[Diagnostics.Stopwatch]::StartNew(); $killed=$false
      while ($true) {
        $remaining=@(Get-LifecycleCensus $adopted $clock $TimeoutSec)
        if ($remaining.Count -eq 0) { break }
        if ($remaining.Count -ne 1 -or -not (Test-LifecycleExactProcess $remaining[0] $target)) { throw 'Process custody changed while awaiting normal exit' }
        if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Normal close timed out; an unsaved-change dialog may remain. Do not retry.' }
        if ($Force -and -not $killed -and (-not $accepted -or $closeWatch.Elapsed.TotalSeconds -ge $graceSec)) {
          Stop-Process -Id $target.pid -Force -ErrorAction Stop; $killed=$true
          $result | Add-Member -NotePropertyName forceKilled -NotePropertyValue $true -Force
        }
        if ($AllowSavedHungClose -and -not $killed -and $null -ne $savedInputTick -and
            (Test-LifecycleSavedCloseGrace $closeWatch) -and $clock.Elapsed.TotalSeconds -lt $TimeoutSec) {
          Assert-LifecycleIntentStillCurrent $ApprovalFile $approval
          $savedTick=$savedInputTick; $savedInputTick=$null # One conditional termination attempt.
          if ((Get-LifecycleInputTick) -eq $savedTick) {
            if ($DesktopUpdateRecovery) { Assert-LifecycleDesktopAdmission $target $DesktopUpdateAttempt $DesktopUpdateVersion }
            $killed=Stop-LifecycleSavedFrozen $target $controller $context $savedTick $DesktopUpdateAttempt $DesktopUpdateVersion
          }
          if ($killed) { $result | Add-Member -NotePropertyName savedFrozenTerminated -NotePropertyValue $true -Force }
        }
        Wait-LifecyclePause
      }
      $result.closed=$true
      if ($killed -and $Force) {
        # A manually forced editor leaves its crash reporter running (it would report a crash). Stop it too.
        # Best effort: the editor is already gone, so a census race here must not turn a done close into unknown.
        try { foreach ($companion in @(Get-LifecycleCompanions $target.pid $clock $TimeoutSec)) { Stop-Process -Id $companion.pid -Force -ErrorAction SilentlyContinue } }
        catch { $result | Add-Member -NotePropertyName companionCleanupError -NotePropertyValue $_.Exception.Message -Force }
      }
      if ($Action -eq 'close') {
        if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Operation deadline elapsed before normal close readback completed' }
        $result.ok=$true; $result.status=if ($killed -and $AllowSavedHungClose) { 'closed_saved_frozen' } else { 'closed_normally' }; return [pscustomobject]$result
      }
    }
    if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Deadline elapsed before launch; approval consumed, no retry' }
    # Final absence, unchanged prerequisites and current intent before the one launch attempt.
    Assert-LifecycleIntentStillCurrent $ApprovalFile $approval
    $launchProject=Resolve-LifecycleProject $ProjectPath $EditorExe
    if (($launchProject|ConvertTo-Json -Depth 8 -Compress) -cne ($project|ConvertTo-Json -Depth 8 -Compress)) { throw 'Project prerequisites changed before launch' }
    $launchContext=Get-LifecycleContext
    if ($launchContext.host -cne $context.host -or $launchContext.sessionId -ne $context.sessionId -or @(Get-LifecycleCensus $adopted $clock $TimeoutSec).Count -ne 0) { throw 'Launch absence or interactive session changed' }
    Assert-LifecycleIntentStillCurrent $ApprovalFile $approval
    if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Operation deadline elapsed at final launch boundary' }
    $effectAttempted=$true
    $result.projectStartup=Set-LifecycleProjectStartup $project $launchProfile $enableConfig $OperationId
    Assert-LifecycleIntentStillCurrent $ApprovalFile $approval
    if (@(Get-LifecycleCensus $adopted $clock $TimeoutSec).Count -ne 0 -or $clock.Elapsed.TotalSeconds -ge $TimeoutSec) { throw 'Process custody or deadline changed while preparing the startup INI; no editor was launched' }
    $started=Start-LifecycleProcess $project $project.exe $launchProfile
    $newId=$started.pid
    $result.launched=$true; $result.pid=$newId
    if ($newId -le 0 -or $started.sessionId -ne $context.sessionId -or $started.startTimeUtcTicks -notmatch '^[1-9][0-9]*$') { throw 'Started process identity could not be anchored' }
    $launched=$null; $enableAttempted=$false; $launchRecorded=$false
    while ($clock.Elapsed.TotalSeconds -lt $TimeoutSec) {
      # Give a loaded PC a longer WMI read only while observing our launch.
      $readinessUnavailable=$true
      $current=@(Get-LifecycleCensus $adopted $clock $TimeoutSec 15)
      $readinessUnavailable=$false
      if ($current.Count -ne 1 -or $current[0].pid -ne $newId -or $current[0].startTimeUtcTicks -cne $started.startTimeUtcTicks -or -not (Test-LifecycleProjectProcess $current[0] $project $context)) {
        $result | Add-Member -NotePropertyName census -NotePropertyValue (Get-LifecycleCensusSummary $current) -Force
        $result | Add-Member -NotePropertyName startedPid -NotePropertyValue $newId -Force
        $mine=@($current | Where-Object { $_.pid -eq $newId })
        if ($mine.Count -eq 0 -and @($current | Where-Object { $_.name -eq 'UnrealEditorFortnite-Win64-Shipping' -and $_.commandLine -notmatch '\.uefnproject' }).Count -gt 0) {
          throw "Started editor PID $newId exited and an editor without the project replaced it (launcher handoff dropped the project; see census). Recover with action=close force=true."
        }
        if ($mine.Count -eq 1 -and -not (Test-LifecycleProjectProcess $mine[0] $project $context)) {
          throw "Started editor PID $newId is running without the project on its command line (see census). Recover with action=close force=true."
        }
        throw 'Launched process identity is absent, ambiguous, or wrong (see census)'
      }
      if ($launched -and -not (Test-LifecycleExactProcess $current[0] $launched)) { throw 'Launched process identity changed' }
      $launched=$current[0]; $result.sessionId=$launched.sessionId
      if (-not $launchRecorded) {
        $openedToken=Get-LifecycleProcessToken $newId
        $result.launchedElevated=[bool]$openedToken.Elevated; $result.launchedIntegrityLevel=$openedToken.IntegrityLevel
        if ($openedToken.UserSid -cne $launchProfile.userSid -or $openedToken.SessionId -ne $launchProfile.sessionId -or -not (Test-LifecycleMediumToken $openedToken)) { throw 'Started editor is not verified as the requested desktop user at medium integrity; readiness automation stopped' }
        Write-LifecycleLaunchRecord $approval $OperationId $launched $enableConfig.url
        $launchRecorded=$true
      }
      $relayListening=Test-LifecycleOwnedListener $RelayPort $newId
      if ($relayListening -and (Test-LifecycleOwnedListener $VersePort $newId)) { break }
      if (-not $relayListening -and -not $enableAttempted -and (Test-LifecycleOwnedListener $enableConfig.port $newId)) {
        # Only our exact new process may receive the bounded readiness/enable helper.
        $enableCensus=@(Get-LifecycleCensus $adopted $clock $TimeoutSec 15); $enableContext=Get-LifecycleContext
        if ($enableCensus.Count -ne 1 -or -not (Test-LifecycleExactProcess $enableCensus[0] $launched) -or $enableContext.sessionId -ne $context.sessionId -or $enableContext.host -cne $context.host) { throw 'Process custody changed before Python enable' }
        Assert-LifecycleIntentStillCurrent $ApprovalFile $approval
        $enableAttempted=$true
        $enableMs=[int][Math]::Min(15000,($TimeoutSec*1000)-$clock.ElapsedMilliseconds)
        $null=Invoke-LifecycleEnablePython $enableConfig $ApprovalFile $OperationId $enableMs -ReadinessOnly:$PythonReadinessOnly
      }
      Wait-LifecyclePause
    }
    $left=[int][Math]::Floor($TimeoutSec-$clock.Elapsed.TotalSeconds)
    $readinessUnavailable=(-not $launched -or $left -lt 1)
    if (-not $launched -or $left -lt 1 -or -not (Test-LifecycleOwnedListener $RelayPort $newId) -or -not (Test-LifecycleOwnedListener $VersePort $newId)) { throw 'Startup readiness deadline elapsed; process may remain open. No retry.' }
    Assert-LifecycleClean (Invoke-LifecycleRelay $RelayPort $launched $project ([Math]::Min(10,$left)))
    $readinessUnavailable=$true
    $last=@(Get-LifecycleCensus $adopted $clock $TimeoutSec 15)
    $readinessUnavailable=$false
    if ($last.Count -ne 1 -or -not (Test-LifecycleExactProcess $last[0] $launched)) { throw 'Process changed during final readiness observation' }
    if ($clock.Elapsed.TotalSeconds -ge $TimeoutSec) {
      $readinessUnavailable=$true
      throw 'Operation deadline elapsed during final readiness verification'
    }
    $result.ok=$true; $result.relay=$true; $result.verseWorkflow=$true; $result.projectOpenVerified=$true; $result.status='launched_python_verified'
  } catch {
    $result.error=$_.Exception.Message
    $result.uncertain=$effectAttempted
    if ($effectAttempted) { $result.status='outcome_unknown_do_not_retry' }
  } finally {
    if ($result.projectStartup -and $result.projectStartup.changed) {
      $startup=$result.projectStartup
      $disposition=if ($result.ok -and $result.projectOpenVerified) { 'verified' } else { 'rollback' }
      try {
        $resolved=Complete-LifecycleProjectStartup $project $launchProfile $enableConfig $OperationId $startup $disposition
        $result.projectStartup=[pscustomobject]@{iniPath=$startup.iniPath;changed=$true;backupPath=$resolved.backupPath;status=$resolved.status}
      } catch {
        $status=if ($disposition -ceq 'verified') { 'cleanup_failed' } else { 'rollback_failed' }
        $detail=$_.Exception.Message
        $result.projectStartup=[pscustomobject]@{iniPath=$startup.iniPath;changed=$true;backupPath=$startup.backupPath;status=$status;error=$detail}
        if ($disposition -ceq 'rollback') {
          $readinessUnavailable=$false
          $result.error+=' Startup INI rollback could not be confirmed: '+$detail
        }
      }
    }
    if ($readinessUnavailable -and $Action -ceq 'launch' -and $result.launched -and
        (Test-LifecycleStartedProcess $started $project $launchProfile)) {
      $result.launchStartedVerified=$true
      $result.sessionId=$started.sessionId
      $result.launchedElevated=$false
    }
    try { Exit-LifecycleMutex $mutex } catch { $result.ok=$false; $result.launchStartedVerified=$false; $result.uncertain=$true; $result.status='outcome_unknown_do_not_retry'; $result.error='Lifecycle mutex release failed: '+$_.Exception.Message }
    if ($intentAttempted) {
      try { Write-LifecycleOutcomeJournal $approval $result }
      catch { $result.ok=$false; $result.launchStartedVerified=$false; $result.uncertain=$true; $result.status='outcome_unknown_do_not_retry'; $result.error='Outcome journal could not be durably recorded; do not retry: '+$_.Exception.Message }
    }
  }
  return [pscustomobject]$result
}
