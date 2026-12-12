# Inert boundary mocks. Only the definitions-only helper is loaded, never the entry point.
param([string]$CandidatePath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'client/editor-lifecycle.ps1'))
$ErrorActionPreference = 'Stop'
$tokens=$null; $errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($CandidatePath,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
if (-not (Test-Path -LiteralPath $CandidatePath)) { throw 'Lifecycle helper missing' }
. $CandidatePath
# Compile the Windows declarations without calling the host APIs.
Initialize-LifecycleInput
function Check($Condition,$Message) { if (-not $Condition) { throw $Message } }
# Real census logic against fake processes (dev machine run 2026-11-17: a process exiting mid-census).
$script:RealInventory=${function:Get-LifecycleInventory}
function New-FakeProcess($Id,$Name,[bool]$ExitsOnRefresh,[bool]$Gone) {
  $p=[pscustomobject]@{Id=$Id;ProcessName=$Name;SessionId=4;StartTime=[datetime]'2026-11-17T00:00:00Z';HasExited=$false;ExitsOnRefresh=$ExitsOnRefresh;Gone=$Gone}
  $p | Add-Member -MemberType ScriptMethod -Name Refresh -Value { if ($this.ExitsOnRefresh -or $this.Gone) { $this.HasExited=$true } }
  return $p
}
function Invoke-RealInventory($Fakes,$Clock,[int]$TimeoutSec,[int]$ProbeTimeoutSec=-1,[int]$ReadSeconds=0) {
  $script:Fakes=$Fakes
  function Get-Process { param($Name,$Id,$ErrorAction) return $script:Fakes }
  function Get-CimInstance { param($ClassName,$Filter,$OperationTimeoutSec,$ErrorAction)
    $script:LastProbeTimeout=$OperationTimeoutSec
    if ($ReadSeconds -gt 0) {
      $script:ProbeTimes+=@($OperationTimeoutSec)
      $Clock.Elapsed=$Clock.Elapsed.Add([TimeSpan]::FromSeconds([Math]::Min($ReadSeconds,$OperationTimeoutSec)))
      if ($ReadSeconds -gt $OperationTimeoutSec) { throw 'Fixture WMI timed out' }
    }
    $id=[int]($Filter -replace '\D','')
    $f=@($script:Fakes | Where-Object Id -eq $id)[0]
    if ($f.Gone) { return $null }
    return [pscustomobject]@{ExecutablePath="C:\x\$($f.ProcessName).exe";CommandLine="`"C:\x\$($f.ProcessName).exe`"";SessionId=4}
  }
  try { if ($ProbeTimeoutSec -lt 0) { return @(& $script:RealInventory $Clock $TimeoutSec) }; return @(& $script:RealInventory $Clock $TimeoutSec $ProbeTimeoutSec) } finally { Remove-Item Function:Get-Process,Function:Get-CimInstance }
}
$inv=@(Invoke-RealInventory @((New-FakeProcess 10 'UnrealEditorFortnite-Win64-Shipping' $false $false),(New-FakeProcess 11 'CrashReportClientEditor' $true $false)))
Check ($script:LastProbeTimeout -eq 15) 'the default process read limit is too short for a loaded PC'
Check ($inv.Count -eq 1 -and $inv[0].pid -eq 10) "a process exiting mid-census was not treated as absent: $($inv|ConvertTo-Json -Compress)"
$inv=@(Invoke-RealInventory @((New-FakeProcess 11 'CrashReportClientEditor' $false $true)))
Check ($inv.Count -eq 0) 'a process gone before its CIM read was not treated as absent'
$null=Invoke-RealInventory @((New-FakeProcess 10 'UnrealEditorFortnite-Win64-Shipping' $false $false)) @{
  Elapsed=[TimeSpan]::FromMilliseconds(8500)
} 10 15
Check ($script:LastProbeTimeout -eq 2) 'slow startup census did not respect the remaining operation budget'
$busy=@((New-FakeProcess 10 'UnrealEditorFortnite-Win64-Shipping' $false $false),
        (New-FakeProcess 11 'CrashReportClientEditor' $false $false))
$script:ProbeTimes=@(); $failed=$false
try { $null=Invoke-RealInventory $busy @{Elapsed=[TimeSpan]::Zero} 11 3 5 } catch { $failed=$true }
Check ($failed -and ($script:ProbeTimes -join ',') -eq '3') 'the old three-second probe did not reproduce the slow-read refusal'
$script:ProbeTimes=@()
$inv=@(Invoke-RealInventory $busy @{Elapsed=[TimeSpan]::Zero} 11 -1 5)
Check ($inv.Count -eq 2 -and ($script:ProbeTimes -join ',') -eq '11,6') 'slow census did not share one deadline'
$busy+=@(New-FakeProcess 12 'FortniteLauncher' $false $false)
$script:ProbeTimes=@(); $failed=$false
try { $null=Invoke-RealInventory $busy @{Elapsed=[TimeSpan]::Zero} 11 -1 5 } catch { $failed=$true }
Check ($failed -and ($script:ProbeTimes -join ',') -eq '11,6,1') 'slow census started a second operation budget'

function Test-StartedProcessProof {
  # Use this inert test shell as the OS-observed process. Stub its desktop token
  # since the disposable CI account need not have the same integrity as a Studio PC.
  $process=Get-Process -Id $PID -ErrorAction Stop
  $started=@{pid=$PID;startTimeUtcTicks=$process.StartTime.ToUniversalTime().Ticks.ToString();sessionId=$process.SessionId}
  $profile=@{userSid='fixture-owner';sessionId=$process.SessionId}
  $project=@{exe=$process.Path}
  $process.Dispose()
  $token=@{UserSid=$profile.userSid;SessionId=$profile.sessionId;Elevated=$false;IntegrityLevel=0x2000}
  function Get-LifecycleProcessToken([int]$Id) { Check ($Id -eq $PID) 'start proof probed an unrelated PID'; return $token }
  Check (Test-LifecycleStartedProcess $started $project $profile) 'same live executable, PID lifetime, session and owner did not verify'
  $later=$started.Clone(); $later.startTimeUtcTicks=([long]$started.startTimeUtcTicks+1).ToString()
  Check (-not (Test-LifecycleStartedProcess $later $project $profile)) 'same PID with a changed lifetime verified'
  $foreign=$started.Clone(); $foreign.sessionId=$started.sessionId+1
  Check (-not (Test-LifecycleStartedProcess $foreign $project $profile)) 'another session verified'
  Check (-not (Test-LifecycleStartedProcess $started @{exe='unrelated-executable'} $profile)) 'another executable verified'
  $token.UserSid='other-owner'
  Check (-not (Test-LifecycleStartedProcess $started $project $profile)) 'another user verified'
  $token.UserSid=$profile.userSid; $token.Elevated=$true
  Check (-not (Test-LifecycleStartedProcess $started $project $profile)) 'elevated replacement verified'
}
Test-StartedProcessProof
$failure=''; function Get-CimNull { }
try {
  $script:Fakes=@((New-FakeProcess 12 'UnrealEditorFortnite-Win64-Shipping' $false $false))
  function Get-Process { param($Name,$Id,$ErrorAction) return $script:Fakes }
  function Get-CimInstance { param($ClassName,$Filter,$OperationTimeoutSec,$ErrorAction) return $null }
  try { $null=& $script:RealInventory } catch { $failure=$_.Exception.Message }
} finally { Remove-Item Function:Get-Process,Function:Get-CimInstance }
Check ($failure -match 'identity unavailable') "a live process without identity was not refused: $failure"
$script:Fixture=Join-Path ([IO.Path]::GetTempPath()) ('uefn-lifecycle-test-'+[guid]::NewGuid())
[IO.Directory]::CreateDirectory($script:Fixture) | Out-Null
try {
  # Exercise the real process/CLI boundary with an inert child that only echoes arguments.
  $echoHelper=Join-Path $script:Fixture 'echo-helper.mjs'
  [IO.File]::WriteAllText($echoHelper,'console.log(JSON.stringify({ok:true,uncertain:false,observed:process.argv.slice(2)}));')
  $script:NodeCandidates=@((Get-Command node -CommandType Application | Select-Object -First 1).Source,(Join-Path $script:Fixture 'other-node'))
  function Get-Command { param($Name,$CommandType,$ErrorAction) return @($script:NodeCandidates | ForEach-Object { [pscustomobject]@{Source=$_} }) }
  try { $echoConfig=Resolve-LifecyclePythonEnable 'http://127.0.0.1:8010/mcp' }
  finally { Remove-Item Function:Get-Command }
  Check (($echoConfig.node -is [string]) -and $echoConfig.node -ceq $script:NodeCandidates[0]) 'multiple Node applications were combined or PATH precedence changed'
  $echoConfig.helper=$echoHelper
  foreach ($only in @($false,$true)) {
    $echoReply=Invoke-LifecycleEnablePython $echoConfig 'fixture-intent' 'fixture-operation' 2000 -ReadinessOnly:$only
    Check (($echoReply.observed -join '|') -ceq ('--approval-file|fixture-intent|--operation-id|fixture-operation|--url|http://127.0.0.1:8010/mcp|--timeout-ms|2000|--readiness-only|'+$only.ToString().ToLowerInvariant())) 'child CLI lost the explicit readiness-only boolean'
  }
  $project=Join-Path $script:Fixture 'Project.uefnproject'
  $editor=Join-Path $script:Fixture 'Editor.exe'
  $verse=Join-Path $script:Fixture 'Content/Verse/scripts/_gate/owner.verse'
  [IO.Directory]::CreateDirectory((Split-Path -Parent $verse)) | Out-Null
  [IO.File]::WriteAllText($verse,'owner unsaved recovery text preserved')
  [IO.File]::WriteAllText($editor,'fixture')
  [IO.Directory]::CreateDirectory((Join-Path $script:Fixture 'Content/Python')) | Out-Null
  [IO.Directory]::CreateDirectory((Join-Path $script:Fixture 'Plugins/Project')) | Out-Null
  [IO.File]::WriteAllText((Join-Path $script:Fixture 'Content/Python/init_unreal.py'),'fixture')
  [IO.File]::WriteAllText((Join-Path $script:Fixture 'Content/Python/uefn_pyrelay.py'),'fixture')
  [IO.File]::WriteAllText((Join-Path $script:Fixture 'Plugins/Project/Project.uplugin'),'{}')
  $projectJson='{"dataSets":{"experimental":{"pythonExperimental":{"bEnablePythonForProject":true}}},"plugins":[{"name":"Project","bIsRoot":true}]}'
  [IO.File]::WriteAllText($project,$projectJson)
  $spacedProject=Join-Path $script:Fixture 'Project with spaces.uefnproject'
  [IO.File]::WriteAllText($spacedProject,$projectJson)
  $startupProbe=@{file=$spacedProject}
  $startupProfile=@{localAppData=$script:Fixture}
  $startupId=[guid]::NewGuid().ToString('D')
  $prepared=Set-LifecycleProjectStartup $startupProbe $startupProfile $echoConfig $startupId
  Check ($prepared.changed -and $prepared.previousSha256 -ceq 'absent' -and (Test-Path -LiteralPath $prepared.iniPath)) 'startup helper CLI did not handle a spaced path'
  $resolved=Complete-LifecycleProjectStartup $startupProbe $startupProfile $echoConfig $startupId $prepared 'rollback'
  Check ($resolved.status -ceq 'restored' -and -not (Test-Path -LiteralPath $prepared.iniPath)) 'startup rollback CLI did not restore original absence'
  function Get-LifecycleContext { $script:ContextCalls++; if ($script:ContextDelayAt -eq $script:ContextCalls) { [Threading.Thread]::Sleep($script:ContextDelay) }; return @{ host='fixture-host'; sessionId=4 } }
  function Get-LifecycleInventory {
    $script:Census++
    if ($script:CensusFailAt -eq $script:Census) { throw 'Fixture process custody unavailable' }
    if ($script:StartCalls -gt 0 -and $script:CensusUnavailableAfterStart) { throw 'Fixture WMI deadline elapsed' }
    if ($script:CensusDelayAt -eq $script:Census) { [Threading.Thread]::Sleep(2100) }
    if ($script:Race -and $script:Census -gt 1) { return @(@{pid=77;startTimeUtcTicks='999';exe=$editor;sessionId=4;commandLine=('"'+$editor+'" "'+$project+'"');name='UnrealEditorFortnite-Win64-Shipping'}) }
    return $script:Processes
  }
  function Get-LifecycleProcesses {
    foreach ($row in $script:Processes) {
      $process=New-FakeProcess $row.pid $row.name $false $false
      $process.StartTime=[DateTime]::new([long]$row.startTimeUtcTicks,[DateTimeKind]::Utc)
      $process.SessionId=$row.sessionId
      $process
    }
    if ($script:LateProcess) { New-FakeProcess 96 'UnrealEditorFortnite-Win64-Shipping' $false $false }
  }
  function Test-LifecycleStartedProcess($Started,$Project,$Profile) {
    return $script:ProofOfLife -and $Started.pid -eq 88 -and $Profile.sessionId -eq 4
  }
  function Enter-LifecycleMutex { return @{fixture=$true} }
  function Exit-LifecycleMutex($Mutex) { }
  function Resolve-LifecyclePythonEnable { return @{url='http://127.0.0.1:8010/mcp';port=8010;node='fixture-node';helper='fixture-helper'} }
  function Invoke-LifecycleEnablePython($Config,[string]$ApprovalFile,[string]$OperationId,[int]$TimeoutMs,[switch]$ReadinessOnly) { $script:ReadinessOnlyReceived=[bool]$ReadinessOnly; $script:EnableCalls++; if ($script:EnableFailure) { throw 'enable outcome unknown' }; $script:RelayReady=-not $script:NoRelayAfterReadiness; return @{ok=$true;attempted=(-not $ReadinessOnly);uncertain=$false} }
  function Test-LifecycleOwnedListener($Port,$TargetId) { if ($TargetId -eq 88 -and $Port -eq 8765) { return $script:RelayReady }; return $script:Listener }
  function Get-LifecycleProcessToken([int]$ProcessId) {
    if ($ProcessId -eq $PID) { return $script:ControllerToken }
    if ($ProcessId -eq 88) { return $script:StartedToken }
    return $script:TargetToken
  }
  function Get-LifecycleLaunchProfile($Context,$Controller) {
    if ($script:DesktopMismatch) { throw 'Desktop belongs to another Windows user' }
    return @{localAppData=$script:Fixture;useDesktopToken=$Controller.Elevated;userSid=$Controller.UserSid;sessionId=$Context.sessionId}
  }
  function Set-LifecycleProjectStartup($Project,$Profile,$Config,[string]$OperationId) {
    $script:IniCalls++
    if (@($script:Processes | Where-Object name -eq 'UnrealEditorFortnite-Win64-Shipping').Count -gt 0) { throw 'INI written before editor exit' }
    if ($script:IniFailure) { throw 'startup INI write failed' }
    if ($script:IniRace) { $script:Processes=@($other) }
    return @{iniPath='fixture.ini';changed=$true;backupPath='fixture.ini.bak';previousSha256=('a'*64)}
  }
  function Complete-LifecycleProjectStartup($Project,$Profile,$Config,[string]$OperationId,$Receipt,[string]$Disposition) {
    $script:IniDisposition=$Disposition
    if ($script:RollbackFailure) { throw 'startup preferences changed outside the operation' }
    return @{status=$(if ($Disposition -eq 'verified') {'verified'} else {'restored'});backupPath=$null}
  }
  function Invoke-LifecycleRelay($Port,$Target,$Project,$TimeoutSec,[bool]$SaveBeforeClose=$false) {
    $script:RelayCalls++
    if (-not $SaveBeforeClose -and $script:DirtyProbeDelay) { [Threading.Thread]::Sleep($script:DirtyProbeDelay) }
    if (-not $SaveBeforeClose -and $script:DirtyAfterSave) { $script:Dirty=@('/Game/EditedAfterSave') }
    if ($script:RelayFailure) { throw 'relay request timed out; do not resend' }
    if ($SaveBeforeClose) {
      $script:SaveCalls++
      if ($script:SaveConfirmed) { $script:Dirty=@() }
    }
    return @{saveVerified=($SaveBeforeClose -and $script:SaveConfirmed);saveFailed=($SaveBeforeClose -and $script:SaveRejected);nonceVerified=$true;pid=$Target.pid;pluginVerified=$true;dirtyMapPackages=@($script:Dirty);dirtyContentPackages=@();queueSize=$script:Queue}
  }
  function Get-LifecycleOwnedWindowState($Target) { return $script:WindowState }
  function Assert-LifecycleDesktopAdmission($Target,[string]$Attempt,[string]$Version) {
    $script:AdmissionChecks++
    if ($script:Revoked -and $script:AdmissionChecks -gt 1) { throw 'Desktop update admission revoked' }
    Check ($Attempt -ceq '00000000-0000-4000-8000-000000000077' -and $Version -ceq '0.1.1-alpha.1') 'automatic recovery escaped its exact attempt and signed version'
  }
  function Stop-LifecycleScopedWindow($Target,$Controller,$Context,$InputTick,[int]$State) {
    $script:RecoveryCalls++
    Check ($Target.pid -eq 77 -and $Context.sessionId -eq 4 -and $Controller.UserSid -ceq 'fixture-user' -and
           $InputTick -eq 42 -and $State -eq $script:WindowState) 'automatic recovery escaped its exact editor or window state'
    $script:Processes=@()
    return $true
  }
  function Test-LifecycleSavedCloseGrace($Watch) { return $script:ElapsedFallback }
  function Get-LifecycleInputTick {
    if ($script:UnknownInput) { return $null }
    if ($script:ChangedInput -and $script:CloseCalls -gt 0) { return 43 }
    return 42
  }
  function Stop-LifecycleSavedFrozen($Target,$Controller,$Context,$SavedInputTick) {
    $script:FrozenCalls++
    Check ($Target.pid -eq $script:Processes[0].pid -and $Context.sessionId -eq 4 -and $SavedInputTick -eq 42) 'freeze attempt escaped saved exact process'
    if ($script:Frozen) { $script:Processes=@() }
    return $script:Frozen
  }
  function Send-LifecycleClose($Target) { $script:CloseCalls++; if ($script:CloseDelay) { [Threading.Thread]::Sleep($script:CloseDelay) }; if ($script:CloseExit) { $script:Processes=@() }; return $script:CloseAccepted }
  function Start-LifecycleProcess($Project,$EditorExe,$Profile) {
    $script:StartCalls++
    $script:UsedDesktopToken=$Profile.useDesktopToken
    if ($script:StartFailure) { throw 'start outcome unknown' }
    $script:Processes=@(@{pid=88;startTimeUtcTicks=$script:NewProcessTicks;exe=$EditorExe;sessionId=4;commandLine=('"'+$EditorExe+'" "'+$Project.file+'"');name='UnrealEditorFortnite-Win64-Shipping'})
    if ($script:StartMode -eq 'companion') { $script:Processes+=@(@{pid=89;startTimeUtcTicks='889';exe='C:\x\CrashReportClientEditor.exe';sessionId=4;commandLine='"C:\x\CrashReportClientEditor.exe" -MONITOR=88 -MONITORPIPE=x -RespawnedInstance';name='CrashReportClientEditor'}) }
    if ($script:StartMode -eq 'noproject') { $script:Processes[0].commandLine='"'+$EditorExe+'"' }
    if ($script:StartMode -eq 'handoff') { $script:Processes=@(@{pid=91;startTimeUtcTicks='911';exe=$EditorExe;sessionId=4;commandLine=('"'+$EditorExe+'" -epicapp=Fortnite');name='UnrealEditorFortnite-Win64-Shipping'}) }
    return @{pid=88;startTimeUtcTicks='888';sessionId=4}
  }
  function Wait-LifecyclePause { if ($script:CloseDelayPause) { [Threading.Thread]::Sleep(20) } }
  $script:IdleValue=600
  function Get-LifecycleIdleSeconds { return $script:IdleValue }
  function Stop-Process { param([int]$Id,[switch]$Force,$ErrorAction) $script:StopCalls++; $script:Processes=@() }
  $runtimeStart=[datetime]::Parse('2026-12-01T12:00:00+00:00').ToUniversalTime()
  function Reset-Case {
    $script:Processes=@(@{pid=77;startTimeUtcTicks=$runtimeStart.Ticks.ToString();exe=$editor;sessionId=4;commandLine=('"'+$editor+'" "'+$project+'"');name='UnrealEditorFortnite-Win64-Shipping'})
    $script:Census=0; $script:Race=$false; $script:RelayCalls=0; $script:SaveCalls=0; $script:SaveConfirmed=$false; $script:SaveRejected=$false; $script:WindowState=1; $script:RecoveryCalls=0; $script:AdmissionChecks=0; $script:Revoked=$false; $script:FrozenCalls=0; $script:StopCalls=0; $script:ElapsedFallback=$false; $script:Frozen=$false; $script:UnknownInput=$false; $script:ChangedInput=$false; $script:CloseCalls=0; $script:StartCalls=0
    $script:CensusUnavailableAfterStart=$false; $script:ProofOfLife=$false
    $script:CensusFailAt=0; $script:LateProcess=$false; $script:DirtyProbeDelay=0; $script:DirtyAfterSave=$false
    $script:Dirty=@(); $script:Queue=0; $script:RelayFailure=$false; $script:Listener=$true
    $script:CloseExit=$true; $script:CloseAccepted=$true; $script:StartFailure=$false; $script:RelayReady=$true; $script:EnableCalls=0; $script:EnableFailure=$false; $script:ReadinessOnlyReceived=$null; $script:NoRelayAfterReadiness=$false; $script:CloseDelay=0; $script:ContextCalls=0; $script:ContextDelayAt=0; $script:ContextDelay=700; $script:CensusDelayAt=0; $script:NewProcessTicks='888'; $script:StartMode='ok'
    $script:Approval=Join-Path $script:Fixture ('approval-'+[guid]::NewGuid()+'.json')
    $script:IniCalls=0; $script:IniFailure=$false; $script:IniRace=$false; $script:UsedDesktopToken=$false; $script:DesktopMismatch=$false; $script:IniDisposition=$null; $script:RollbackFailure=$false
    $script:ControllerToken=@{UserSid='fixture-user';IntegrityLevel=0x2000;SessionId=4;Elevated=$false}
    $script:TargetToken=$script:ControllerToken.Clone(); $script:StartedToken=$script:ControllerToken.Clone()
  }
  function Write-Approval([string]$Action='relaunch') {
    $script:Record=@{schema='uefn-editor-lifecycle-approval/v1';approvalId=[guid]::NewGuid().ToString();approvedBy='fixture owner';authority='owner';reference='fixture only';host='fixture-host';projectFile=$project;editorExe=$editor;action=$Action;issuedAt=[datetime]::UtcNow.AddSeconds(-1).ToString('o');expiresAt=[datetime]::UtcNow.AddMinutes(5).ToString('o');expectedProcess=$script:Processes[0];expectedAbsence=$false}
    if ($Action -eq 'launch') {$script:Record.expectedProcess=$null;$script:Record.expectedAbsence=$true}
    [IO.File]::WriteAllText($script:Approval,($script:Record|ConvertTo-Json -Depth 8))
  }
  function Run-Case([string]$Action='relaunch',[switch]$PythonReadinessOnly,[switch]$SaveBeforeClose,[switch]$AllowSavedHungClose,[switch]$WrongRuntime,[switch]$DesktopUpdateRecovery,[switch]$SecondDesktopSaveFailure) {
    $expected=if ($AllowSavedHungClose -or $DesktopUpdateRecovery) { $(if ($WrongRuntime) { $runtimeStart.AddSeconds(1) } else { $runtimeStart }).ToFileTimeUtc().ToString() }
    $timeout=if ($AllowSavedHungClose) { 1 } else { 2 }
    Invoke-EditorLifecycle -ProjectPath $project -EditorExe $editor -Action $Action -ApprovalFile $script:Approval -OperationId ([guid]::NewGuid().ToString()) -TimeoutSec $timeout -RelayPort 8765 -VersePort 1962 -PythonReadinessOnly:$PythonReadinessOnly -SaveBeforeClose:$SaveBeforeClose -AllowSavedHungClose:$AllowSavedHungClose -DesktopUpdateRecovery:$DesktopUpdateRecovery -SecondDesktopSaveFailure:$SecondDesktopSaveFailure -DesktopUpdateAttempt 00000000-0000-4000-8000-000000000077 -DesktopUpdateVersion 0.1.1-alpha.1 -ExpectedEditorPid 77 -ExpectedStartFileTime $expected
  }
  $count=0
  Reset-Case; $r=Run-Case 'skip'; Check ($script:CloseCalls -eq 0 -and $script:StartCalls -eq 0 -and $script:RelayCalls -eq 0) 'skip performed effects'; $count++
  Reset-Case; $r=Run-Case 'launch'; Check ($r.ok -and $r.alreadyOpen -and $script:CloseCalls -eq 0 -and $script:StartCalls -eq 0) 'healthy launch must preserve editor'; $count++
  Reset-Case; $script:RelayFailure=$true; $r=Run-Case 'launch'; Check (-not $r.ok -and $script:RelayCalls -eq 1 -and $script:CloseCalls -eq 0 -and $script:StartCalls -eq 0) 'unhealthy launch closed or retried'; $count++
  Reset-Case; $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'missing approval closed editor'; $count++
  Reset-Case; Write-Approval; $script:Dirty=@('/Game/Unsaved'); $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'dirty editor closed'; $count++
  Reset-Case; Write-Approval; $script:Queue=1; $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'queued work closed'; $count++
  Reset-Case; Write-Approval; $script:Race=$true; $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'PID reuse closed'; $count++
  Reset-Case; Write-Approval; $r=Run-Case; Check ($r.ok -and $r.closed -and $r.launched -and $script:CloseCalls -eq 1 -and $script:StartCalls -eq 1 -and $script:RelayCalls -eq 2) "valid relaunch failed: $($r|ConvertTo-Json -Compress)"; Check (Test-Path -LiteralPath (Join-Path $script:Fixture $script:Record.approvalId)) 'approval marker missing'; $count++
  Reset-Case; Write-Approval 'close'; $script:Dirty=@('/Game/Unsaved'); $script:SaveConfirmed=$true
  $r=Run-Case 'close' -SaveBeforeClose
  Check ($r.ok -and $r.closed -and $script:SaveCalls -eq 1 -and $script:RelayCalls -eq 2 -and $script:CloseCalls -eq 1) 'verified save must get a separate fresh clean proof before graceful close'; $count++
  Reset-Case; Write-Approval 'close'; $script:Dirty=@('/Game/Unsaved')
  $r=Run-Case 'close' -SaveBeforeClose
  Check (-not $r.ok -and $script:SaveCalls -eq 1 -and $script:CloseCalls -eq 0) 'unverified save allowed close'; $count++
  Reset-Case; Write-Approval 'close'; $script:Listener=$false
  $r=Run-Case 'close' -SaveBeforeClose
  Check (-not $r.ok -and $script:SaveCalls -eq 0 -and $script:CloseCalls -eq 0) 'foreign relay allowed save'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveConfirmed=$true; $script:CloseExit=$false; $script:ElapsedFallback=$true; $script:Frozen=$true
  $r=Run-Case 'close' -SaveBeforeClose -AllowSavedHungClose
  Check ($r.ok -and $r.closed -and $r.status -ceq 'closed_saved_frozen' -and $r.savedFrozenTerminated -and $script:SaveCalls -eq 1 -and $script:FrozenCalls -eq 1) 'eligible exact saved and frozen editor did not advance'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveConfirmed=$true
  $r=Run-Case 'close' -SaveBeforeClose -AllowSavedHungClose -WrongRuntime
  Check (-not $r.ok -and $script:SaveCalls -eq 0 -and $script:CloseCalls -eq 0) 'replacement editor lifetime received old update custody'; $count++
  Reset-Case; Write-Approval 'close'; $script:CloseExit=$false; $script:ElapsedFallback=$true; $script:Frozen=$true
  $r=Run-Case 'close' -SaveBeforeClose -AllowSavedHungClose
  Check (-not $r.ok -and $script:FrozenCalls -eq 0 -and $script:CloseCalls -eq 0) 'a freeze before verified save allowed termination'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveConfirmed=$true; $script:CloseExit=$false; $script:ElapsedFallback=$true; $script:Frozen=$true; $script:ChangedInput=$true
  $r=Run-Case 'close' -SaveBeforeClose -AllowSavedHungClose
  Check (-not $r.ok -and $script:FrozenCalls -eq 0 -and $script:CloseCalls -eq 1) 'new interaction since save allowed termination'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveConfirmed=$true; $script:CloseExit=$false; $script:ElapsedFallback=$true
  $r=Run-Case 'close' -SaveBeforeClose -AllowSavedHungClose
  Check (-not $r.ok -and $script:FrozenCalls -eq 1 -and $script:StopCalls -eq 0) 'a responsive process or save dialog fell through to forced stop'; $count++
  Reset-Case; Write-Approval 'close'; $script:WindowState=2
  $r=Run-Case 'close' -SaveBeforeClose -DesktopUpdateRecovery
  Check ($r.ok -and $r.closed -and $r.status -ceq 'closed_frozen_save_unconfirmed' -and $script:SaveCalls -eq 0 -and $script:RecoveryCalls -eq 1) 'native frozen window did not take its scoped recovery'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveRejected=$true
  $r=Run-Case 'close' -SaveBeforeClose -DesktopUpdateRecovery
  Check (-not $r.ok -and $r.status -ceq 'save_failed_responsive' -and $script:SaveCalls -eq 1 -and $script:RecoveryCalls -eq 0) 'first real save rejection advanced recovery'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveRejected=$true
  $r=Run-Case 'close' -SaveBeforeClose -DesktopUpdateRecovery -SecondDesktopSaveFailure
  Check ($r.ok -and $r.status -ceq 'closed_after_repeated_save_failure' -and $script:SaveCalls -eq 1 -and $script:RecoveryCalls -eq 1) 'second real save rejection did not use exact recovery'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveRejected=$true; $script:WindowState=0
  $r=Run-Case 'close' -SaveBeforeClose -DesktopUpdateRecovery -SecondDesktopSaveFailure
  Check (-not $r.ok -and $r.status -cne 'save_failed_responsive' -and $script:RecoveryCalls -eq 0) 'unknown editor state became responsive or frozen'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveRejected=$true; $script:Revoked=$true
  $r=Run-Case 'close' -SaveBeforeClose -DesktopUpdateRecovery -SecondDesktopSaveFailure
  Check (-not $r.ok -and $script:RecoveryCalls -eq 0 -and $script:AdmissionChecks -eq 2) 'revoked consent still terminated the editor'; $count++
  Reset-Case; Write-Approval 'close'; $script:SaveRejected=$true; $script:Listener=$false
  $r=Run-Case 'close' -SaveBeforeClose -DesktopUpdateRecovery -SecondDesktopSaveFailure
  Check (-not $r.ok -and $r.status -cne 'save_failed_responsive' -and $script:SaveCalls -eq 0 -and $script:RecoveryCalls -eq 0) 'foreign relay arming counted as a real save failure'; $count++
  Reset-Case; Write-Approval 'close'; $script:CloseExit=$false; $r=Run-Case 'close'; Check (-not $r.ok -and $r.uncertain -and $script:CloseCalls -eq 1 -and $script:StartCalls -eq 0) 'close timeout retried/started/claimed success'; $count++
  Reset-Case; $script:Processes=@(); Write-Approval 'launch'; $r=Run-Case 'launch'; Check ($r.ok -and $r.launched -and -not $r.closed -and $script:StartCalls -eq 1) 'approved absence launch failed'; $r=Run-Case 'relaunch'; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'approval replay accepted'; $count++
  Reset-Case; Write-Approval; $script:Record.expiresAt=[datetime]::UtcNow.AddSeconds(-1).ToString('o'); [IO.File]::WriteAllText($script:Approval,($script:Record|ConvertTo-Json -Depth 8)); $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'expired approval closed'; $count++
  Reset-Case; Write-Approval; [IO.File]::WriteAllText($project,'{}'); $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'missing Python prerequisite closed'; [IO.File]::WriteAllText($project,$projectJson); $count++
  Reset-Case; Write-Approval; $script:StartFailure=$true; $r=Run-Case; Check (-not $r.ok -and $r.uncertain -and $script:StartCalls -eq 1 -and $script:CloseCalls -eq 1 -and $script:IniDisposition -eq 'rollback' -and $r.projectStartup.status -eq 'restored') 'start uncertainty retried, claimed success or left startup preferences patched'; $count++
  Reset-Case; Write-Approval 'close'; $r=Run-Case 'close'; Check ($r.ok -and $r.closed -and -not $r.launched -and $script:CloseCalls -eq 1) 'normal close success invalid'; $script:Processes=@($script:Record.expectedProcess); $r=Run-Case 'close'; Check (-not $r.ok -and $script:CloseCalls -eq 1 -and $r.error -match 'consumed') 'same approval replay was not refused'; $count++
  Reset-Case; Write-Approval; $script:Record.expectedProcess.startTimeUtcTicks=777; [IO.File]::WriteAllText($script:Approval,($script:Record|ConvertTo-Json -Depth 8)); $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'numeric ticks were accepted'; $count++
  Reset-Case; Write-Approval; $script:Record.expectedProcess.pid='77'; [IO.File]::WriteAllText($script:Approval,($script:Record|ConvertTo-Json -Depth 8)); $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'string PID was accepted'; $count++
  Reset-Case; Write-Approval; $r=Invoke-EditorLifecycle -ProjectPath $project -EditorExe $editor -Action relaunch -ApprovalFile $script:Approval -OperationId ([guid]::NewGuid().ToString()) -TimeoutSec 2 -UseScheduledTask; Check ($r.ok -and $script:CloseCalls -eq 1 -and $script:StartCalls -eq 1) 'UseScheduledTask (dispatched by launch_editor) must not change in-session behaviour'; $count++
  # BMON-1293: no approval file. The helper journals its own single-use intent.
  function Run-NoApproval([string]$Action='relaunch',[switch]$Force,[int]$Idle=-1) { Invoke-EditorLifecycle -ProjectPath $project -EditorExe $editor -Action $Action -OperationId ([guid]::NewGuid().ToString()) -TimeoutSec 2 -RelayPort 8765 -VersePort 1962 -Force:$Force -HumanIdleSec $Idle }
  $env:UEFN_LIFECYCLE_JOURNAL_DIR=Join-Path $script:Fixture 'journal'
  Reset-Case; $r=Run-NoApproval; Check ($r.ok -and $r.closed -and $r.launched -and $script:CloseCalls -eq 1 -and $script:StartCalls -eq 1) "no-approval relaunch failed: $($r|ConvertTo-Json -Compress)"; Check (@(Get-ChildItem -LiteralPath $env:UEFN_LIFECYCLE_JOURNAL_DIR -Filter '*.result.json').Count -ge 1) 'no-approval outcome journal missing'; $count++
  Reset-Case; $script:Processes=@(); $r=Run-NoApproval 'launch'; Check ($r.ok -and $r.launched -and $script:StartCalls -eq 1) 'no-approval launch failed'; $count++
  Reset-Case; $script:Processes=@(); $script:CensusUnavailableAfterStart=$true; $script:ProofOfLife=$true
  $r=Run-NoApproval 'launch'
  Check (-not $r.ok -and $r.launchStartedVerified -and -not $r.projectOpenVerified -and -not $r.retryAllowed -and $r.sessionId -eq 4 -and $script:StartCalls -eq 1) 'lost startup census did not preserve the exact started-only result'
  $count++
  Reset-Case; $script:Processes=@(); $script:CensusUnavailableAfterStart=$true
  $r=Run-NoApproval 'launch'
  Check (-not $r.ok -and -not $r.launchStartedVerified -and -not $r.retryAllowed -and $script:StartCalls -eq 1) 'lost original process was treated as started'
  $count++
  Reset-Case; $script:Processes=@(); $script:RelayReady=$false; $script:NoRelayAfterReadiness=$true; $script:ProofOfLife=$true
  $r=Run-NoApproval 'launch'
  Check (-not $r.ok -and $r.launchStartedVerified -and -not $r.projectOpenVerified -and -not $r.retryAllowed -and $script:StartCalls -eq 1) 'readiness deadline erased the proven launch or caused another attempt'
  $count++
  Reset-Case; $r=Run-NoApproval; Check ($r.ok -and $r.closed -and $script:IniCalls -eq 1 -and $script:IniDisposition -eq 'verified' -and $r.projectStartup.status -eq 'verified' -and $null -eq $r.projectStartup.backupPath -and $r.launchedIntegrityLevel -eq 0x2000) 'relaunch did not clean the startup backup after verifying editor integrity'; $count++
  Reset-Case; $r=Run-NoApproval 'close'; Check ($r.ok -and $script:IniCalls -eq 0) 'close wrote startup preferences'; $count++
  Reset-Case; $r=Run-NoApproval 'launch'; Check ($r.ok -and $r.alreadyOpen -and $script:IniCalls -eq 0) 'already-open observation wrote startup preferences'; $count++
  Reset-Case; $script:IniFailure=$true; $r=Run-NoApproval; Check (-not $r.ok -and $r.closed -and $script:StartCalls -eq 0 -and $r.error -match 'startup INI write failed') 'INI failure allowed an editor launch'; $count++
  Reset-Case; $script:TargetToken.UserSid='different-user'; $r=Run-NoApproval -Force; Check (-not $r.ok -and $script:CloseCalls -eq 0 -and $script:IniCalls -eq 0 -and $r.error -match 'another Windows user') 'force touched another user editor'; $count++
  Reset-Case; $script:TargetToken.IntegrityLevel=0x3000; $script:TargetToken.Elevated=$true; $r=Run-NoApproval -Force; Check (-not $r.ok -and $r.existingElevated -and $script:CloseCalls -eq 0 -and $script:IniCalls -eq 0) 'medium controller tried to close an elevated editor'; $count++
  Reset-Case; $script:ControllerToken.IntegrityLevel=0x3000; $script:ControllerToken.Elevated=$true; $script:TargetToken=$script:ControllerToken.Clone(); $r=Run-NoApproval; Check ($r.ok -and $r.existingElevated -and $script:UsedDesktopToken -and -not $r.launchedElevated) 'elevated controller did not relaunch through a verified medium desktop token'; $count++
  Reset-Case; $script:DesktopMismatch=$true; $r=Run-NoApproval; Check (-not $r.ok -and $script:CloseCalls -eq 0 -and $script:IniCalls -eq 0) 'desktop identity mismatch was discovered after effects'; $count++
  Reset-Case; $script:StartedToken.IntegrityLevel=0x3000; $script:StartedToken.Elevated=$true; $r=Run-NoApproval; Check (-not $r.ok -and $r.launched -and $r.launchedElevated -and $script:EnableCalls -eq 0 -and $script:RelayCalls -eq 1) 'unexpected elevated launch received editor automation'; $count++
  Reset-Case; $r=Run-NoApproval 'close'; Check ($r.ok -and $r.closed -and -not $r.launched) 'no-approval close failed'; $count++
  $script:IdleValue=5; Reset-Case; $r=Run-NoApproval; Check (-not $r.ok -and $script:CloseCalls -eq 0 -and $r.error -match 'person') 'recent human input did not block close'; $count++
  Reset-Case; $r=Run-NoApproval -Force; Check ($r.ok -and $script:CloseCalls -eq 1) 'force did not override recent human input'; $count++
  $script:IdleValue=$null; Reset-Case; $r=Run-NoApproval; Check ($r.ok) 'unknown idle (no desktop input info) blocked relaunch'; $count++
  $script:IdleValue=600
  Reset-Case; $script:Dirty=@('/Game/Unsaved'); $r=Run-NoApproval; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'dirty editor closed without force'; $count++
  Reset-Case; $script:Dirty=@('/Game/Unsaved'); $script:Listener=$false; $script:RelayReady=$true; $r=Run-NoApproval 'close' -Force; Check ($r.ok -and $r.closed -and $script:RelayCalls -eq 0) 'force did not close a dirty, relay-less editor'; $count++
  Reset-Case; $script:CloseExit=$false; $script:StopCalls=0; $r=Run-NoApproval 'close' -Force; Check ($script:StopCalls -eq 1 -and $r.forceKilled) "force did not kill a hung editor: $($r|ConvertTo-Json -Compress)"; $count++
  # BMON-1293 dev machine run: launch lost custody (editor on Home, empty command line); close must recover with force.
  $lost=@{pid=66;startTimeUtcTicks='666';exe=$editor;sessionId=4;commandLine=('"'+$editor+'"');name='UnrealEditorFortnite-Win64-Shipping'}
  $crash=@{pid=67;startTimeUtcTicks='667';exe='C:\x\CrashReportClientEditor.exe';sessionId=4;commandLine='"C:\x\CrashReportClientEditor.exe"';name='CrashReportClientEditor'}
  Reset-Case; $script:Processes=@($lost); $r=Run-NoApproval 'close'; Check (-not $r.ok -and $script:CloseCalls -eq 0 -and $r.error -match 'force=true' -and @($r.census).Count -eq 1) "lost-custody close without force was not refused with a hint: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  Reset-Case; $script:Processes=@($lost); $r=Run-NoApproval 'close' -Force; Check ($r.ok -and $r.closed -and $r.adopted -and $r.pid -eq 66 -and $script:CloseCalls -eq 1) "force close did not recover a lost editor: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  Reset-Case; $script:Processes=@($lost,$crash); $script:CloseExit=$false; $script:StopCalls=0
  function Stop-Process { param([int]$Id,[switch]$Force,$ErrorAction) $script:StopCalls++; $script:Processes=@($script:Processes | Where-Object { $_.pid -ne $Id }) }
  $r=Run-NoApproval 'close' -Force; Check ($r.ok -and $r.closed -and $r.forceKilled -and $script:StopCalls -eq 1 -and @($script:Processes).Count -eq 1 -and $script:Processes[0].pid -eq 67) "force close with a crash reporter did not kill only the editor: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  function Stop-Process { param([int]$Id,[switch]$Force,$ErrorAction) $script:StopCalls++; $script:Processes=@() }
  $other=@{pid=68;startTimeUtcTicks='668';exe=$editor;sessionId=4;commandLine=('"'+$editor+'" "C:\Other\Other.uefnproject"');name='UnrealEditorFortnite-Win64-Shipping'}
  Reset-Case; $script:IniRace=$true; $r=Run-NoApproval; Check (-not $r.ok -and $r.closed -and $script:IniCalls -eq 1 -and $script:StartCalls -eq 0 -and $r.projectStartup.status -eq 'restored') 'a foreign editor overlapped the launch or prevented a safe INI rollback'; $count++
  Reset-Case; $script:IniRace=$true; $script:RollbackFailure=$true; $r=Run-NoApproval; Check (-not $r.ok -and $r.uncertain -and $r.projectStartup.status -eq 'rollback_failed' -and $r.projectStartup.backupPath -eq 'fixture.ini.bak' -and $r.error -match 'custody' -and $r.error -match 'rollback') 'rollback failure lost the original launch error or recovery backup'; $count++
  Reset-Case; $script:Processes=@($other); $r=Run-NoApproval 'close' -Force; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'force closed an editor of a different project'; $count++
  Reset-Case; $script:Processes=@($lost,$other); $r=Run-NoApproval 'close' -Force; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'force closed one of two editors'; $count++
  $lostOtherSession=@{pid=69;startTimeUtcTicks='669';exe=$editor;sessionId=5;commandLine=('"'+$editor+'"');name='UnrealEditorFortnite-Win64-Shipping'}
  Reset-Case; $script:Processes=@($lostOtherSession); $r=Run-NoApproval 'close' -Force; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'force closed an editor in another session'; $count++
  Reset-Case; $script:Processes=@($lost); $r=Run-NoApproval 'relaunch' -Force; Check ($r.ok -and $r.closed -and $r.launched -and $r.adopted -and $r.pid -eq 88 -and $script:StartCalls -eq 1) "force relaunch did not recover a lost editor: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  Reset-Case; $script:Processes=@(); $script:StartMode='noproject'; $script:ProofOfLife=$true; $r=Run-NoApproval 'launch'; Check (-not $r.ok -and -not $r.launchStartedVerified -and $r.uncertain -and $r.error -match 'without the project' -and $r.startedPid -eq 88 -and @($r.census).Count -eq 1) "editor started without the project was not diagnosed: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  Reset-Case; $script:Processes=@(); $script:StartMode='handoff'; $r=Run-NoApproval 'launch'; Check (-not $r.ok -and $r.uncertain -and $r.error -match 'handoff' -and $r.census[0].pid -eq 91) "launcher handoff was not diagnosed: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  # Dev machine run 2026-11-17: every UEFN launch starts CrashReportClientEditor -MONITOR=<editor pid>; it is a companion.
  $editorOk=@{pid=77;startTimeUtcTicks='777';exe=$editor;sessionId=4;commandLine=('"'+$editor+'" "'+$project+'"');name='UnrealEditorFortnite-Win64-Shipping'}
  $companion=@{pid=78;startTimeUtcTicks='778';exe='C:\x\CrashReportClientEditor.exe';sessionId=4;commandLine='"C:\x\CrashReportClientEditor.exe" -MONITOR=77 -MONITORPIPE=x -RespawnedInstance';name='CrashReportClientEditor'}
  $loneCrc=@{pid=79;startTimeUtcTicks='779';exe='C:\x\CrashReportClientEditor.exe';sessionId=4;commandLine='"C:\x\CrashReportClientEditor.exe"';name='CrashReportClientEditor'}
  Reset-Case; $script:Processes=@(); $script:StartMode='companion'; $r=Run-NoApproval 'launch'; Check ($r.ok -and $r.launched -and $r.pid -eq 88) "launch with its crash reporter companion failed: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  Reset-Case; $script:Processes=@($editorOk,$companion); $r=Run-NoApproval 'close'; Check ($r.ok -and $r.closed -and $script:CloseCalls -eq 1 -and -not $r.adopted) "close with a companion crash reporter failed: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  Reset-Case; $script:Processes=@($editorOk,$companion); $script:StartMode='companion'; $r=Run-NoApproval 'relaunch'; Check ($r.ok -and $r.closed -and $r.launched) "relaunch with companions failed: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  Reset-Case; $script:Processes=@($editorOk,$loneCrc); $r=Run-NoApproval 'close'; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'a crash reporter without -MONITOR was ignored'; $count++
  Reset-Case; $script:Processes=@($editorOk,$companion); $script:CloseExit=$false; $script:StopCalls=0; $script:Stopped=@()
  function Stop-Process { param([int]$Id,[switch]$Force,$ErrorAction) $script:StopCalls++; $script:Stopped+=$Id; $script:Processes=@($script:Processes | Where-Object { $_.pid -ne $Id }) }
  $r=Run-NoApproval 'close' -Force; Check ($r.ok -and $r.forceKilled -and ($script:Stopped -join ',') -eq '77,78' -and @($script:Processes).Count -eq 0) "force kill left the crash reporter: $($r|ConvertTo-Json -Compress -Depth 5) stopped=$($script:Stopped -join ',')"; $count++
  function Stop-Process { param([int]$Id,[switch]$Force,$ErrorAction) $script:StopCalls++; $script:Processes=@() }
  # Force has no dirty observation, so a slow census must not trip the 2 s dirty-staleness guard.
  Reset-Case; $script:Processes=@($editorOk,$companion); $script:CensusDelayAt=3; $r=Invoke-EditorLifecycle -ProjectPath $project -EditorExe $editor -Action close -OperationId ([guid]::NewGuid().ToString()) -TimeoutSec 10 -RelayPort 8765 -VersePort 1962 -Force; Check ($r.ok -and $r.closed) "slow census blocked a forced close: $($r|ConvertTo-Json -Compress -Depth 5)"; $count++
  function Run-CloseTiming([int]$TimeoutSec=10,[switch]$Save) {
    Invoke-EditorLifecycle -ProjectPath $project -EditorExe $editor -Action close -OperationId ([guid]::NewGuid().ToString()) -TimeoutSec $TimeoutSec -RelayPort 8765 -VersePort 1962 -SaveBeforeClose:$Save -AllowSavedHungClose:$Save -DesktopUpdateRecovery:$Save -DesktopUpdateAttempt 00000000-0000-4000-8000-000000000077 -DesktopUpdateVersion 0.1.1-alpha.1 -ExpectedEditorPid 77 -ExpectedStartFileTime $runtimeStart.ToFileTimeUtc().ToString()
  }
  Reset-Case; $script:CensusDelayAt=3; $r=Run-CloseTiming
  Check ($r.ok -and $r.closed -and $script:RelayCalls -eq 1 -and $script:CloseCalls -eq 1) "slow final census blocked normal close: $($r.error)"; $count++
  Reset-Case; $script:CensusDelayAt=3; $script:SaveConfirmed=$true; $r=Run-CloseTiming -Save
  Check ($r.ok -and $r.closed -and $script:SaveCalls -eq 1 -and $script:RelayCalls -eq 2 -and $script:CloseCalls -eq 1) "slow final census blocked Desktop save-then-close: $($r.error)"; $count++
  Reset-Case; $script:CensusDelayAt=3; $r=Run-CloseTiming -TimeoutSec 2
  Check (-not $r.ok -and $r.error -match 'deadline' -and $script:RelayCalls -eq 0 -and $script:CloseCalls -eq 0) 'expired census continued to dirty observation or close'; $count++
  Reset-Case; $script:CensusFailAt=3; $r=Run-CloseTiming
  Check (-not $r.ok -and $r.error -match 'custody unavailable' -and $script:CloseCalls -eq 0 -and $script:StopCalls -eq 0) 'unavailable WMI permitted close or stop'; $count++
  Reset-Case; $script:LateProcess=$true; $r=Run-CloseTiming
  Check (-not $r.ok -and $r.error -match 'roster changed' -and $script:CloseCalls -eq 0) 'new process after final census allowed close'; $count++
  Reset-Case; $script:SaveConfirmed=$true; $script:DirtyAfterSave=$true; $r=Run-CloseTiming -Save
  Check (-not $r.ok -and $r.error -match 'dirty' -and $script:SaveCalls -eq 1 -and $script:CloseCalls -eq 0) 'edit after save escaped the fresh dirty proof'; $count++
  Reset-Case; $script:DirtyProbeDelay=2100; $r=Run-CloseTiming
  Check (-not $r.ok -and $r.error -match 'stale' -and $script:CloseCalls -eq 0) 'stale dirty proof allowed close'; $count++
  Remove-Item Env:UEFN_LIFECYCLE_JOURNAL_DIR
  Reset-Case; Write-Approval; $r=Invoke-EditorLifecycle -ProjectPath $project -EditorExe $editor -Action relaunch -ApprovalFile $script:Approval -OperationId ([guid]::NewGuid().ToString()) -WhatIfOnly; Check ($r.status -eq 'read_only_no_effects' -and $script:CloseCalls -eq 0 -and $script:RelayCalls -eq 0) 'WhatIf was not inert'; $count++
  Reset-Case; Write-Approval; $script:Listener=$false; $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0 -and $script:RelayCalls -eq 0) 'unknown relay ownership allowed close'; $count++
  Reset-Case; Write-Approval; $script:CloseAccepted=$false; $r=Run-Case; Check (-not $r.ok -and $r.uncertain -and $script:CloseCalls -eq 1 -and $script:StartCalls -eq 0) 'normal close rejection retried or launched'; $count++
  Reset-Case; Write-Approval; $script:Record.expiresAt=[datetime]::UtcNow.AddMinutes(11).ToString('o'); [IO.File]::WriteAllText($script:Approval,($script:Record|ConvertTo-Json -Depth 8)); $r=Run-Case; Check (-not $r.ok -and $script:CloseCalls -eq 0) 'long approval accepted'; $count++
  Reset-Case; Write-Approval; $script:RelayReady=$false; $r=Run-Case; Check ($r.ok -and $script:EnableCalls -eq 1 -and $script:RelayCalls -eq 2) 'new exact process did not receive one bounded enable followed by relay proof'; $count++
  Reset-Case; Write-Approval; $script:RelayReady=$false; $r=Run-Case -PythonReadinessOnly; Check ($r.ok -and $script:EnableCalls -eq 1 -and $script:ReadinessOnlyReceived -eq $true -and $script:RelayCalls -eq 2) 'readiness-only switch was lost or relay proof skipped'; $count++
  Reset-Case; Write-Approval; $script:RelayReady=$false; $r=Run-Case; Check ($r.ok -and $script:ReadinessOnlyReceived -eq $false) 'default enable mode changed'; $count++
  Reset-Case; Write-Approval; $script:RelayReady=$false; $script:NoRelayAfterReadiness=$true; $r=Run-Case -PythonReadinessOnly; Check (-not $r.ok -and $script:EnableCalls -eq 1 -and $script:RelayCalls -eq 1) 'readiness-only helper success bypassed functional relay proof or retried'; $count++
  Reset-Case; Write-Approval; $script:RelayReady=$false; $script:EnableFailure=$true; $r=Run-Case; Check (-not $r.ok -and $r.uncertain -and $script:EnableCalls -eq 1 -and $script:RelayCalls -eq 1 -and $r.projectStartup.status -eq 'restored') 'enable uncertainty retried, bypassed functional readiness or left the INI changed'; $count++
  Reset-Case; Write-Approval; $script:Record.expiresAt=[datetime]::UtcNow.AddMilliseconds(500).ToString('o'); [IO.File]::WriteAllText($script:Approval,($script:Record|ConvertTo-Json -Depth 8)); $script:CloseDelay=700; $r=Run-Case; Check (-not $r.ok -and $r.closed -and $script:StartCalls -eq 0 -and $r.error -match 'expired') 'approval expiry during close still launched'; $count++
  Reset-Case; Write-Approval; $r=Run-Case; $journal=Join-Path $script:Fixture ($script:Record.approvalId+'.result.json'); Check (Test-Path -LiteralPath $journal) 'durable outcome journal missing'; $saved=Get-Content -LiteralPath $journal -Raw|ConvertFrom-Json; Check ($saved.result.ok -and $saved.result.operationId -ceq $r.operationId -and $saved.result.pid -eq 88) 'outcome journal did not retain exact result'; $launchRecord=Get-Content -LiteralPath (Join-Path $script:Fixture ($script:Record.approvalId+'.launched')) -Raw|ConvertFrom-Json; Check ($launchRecord.operationId -ceq $r.operationId -and $launchRecord.process.pid -eq 88 -and $launchRecord.process.startTimeUtcTicks -ceq '888') 'immutable launched process receipt missing'; $count++
  Reset-Case; Write-Approval; [IO.File]::WriteAllText((Join-Path $script:Fixture ($script:Record.approvalId+'.result.json')),'existing receipt must survive'); $r=Run-Case; Check (-not $r.ok -and $r.uncertain -and $r.error -match 'journal') 'journal failure claimed success'; $count++
  Reset-Case; Write-Approval; $script:Record.expiresAt=[datetime]::UtcNow.AddMilliseconds(500).ToString('o'); [IO.File]::WriteAllText($script:Approval,($script:Record|ConvertTo-Json -Depth 8)); $script:ContextDelayAt=3; $r=Run-Case; Check (-not $r.ok -and $r.closed -and $script:StartCalls -eq 0 -and $r.error -match 'expired') 'expiry during final launch census still launched'; $count++
  Reset-Case; Write-Approval; $script:ContextDelayAt=3; $script:ContextDelay=2100; $r=Run-Case; Check (-not $r.ok -and $script:StartCalls -eq 0 -and $r.error -match 'deadline') 'deadline during final launch census still launched'; $count++
  Reset-Case; Write-Approval; $script:CensusDelayAt=7; $r=Run-Case; Check (-not $r.ok -and $r.uncertain -and $r.error -match 'deadline') 'late final readiness census claimed success'; $count++
  Reset-Case; Write-Approval; $script:NewProcessTicks='999'; $r=Run-Case; Check (-not $r.ok -and $r.uncertain -and $script:RelayCalls -eq 1 -and $script:EnableCalls -eq 0) 'reused launch PID adopted a foreign process'; $count++
  Reset-Case; Write-Approval 'close'; $script:CensusDelayAt=4; $r=Run-Case 'close'; Check (-not $r.ok -and $r.uncertain -and $r.closed -and $script:StartCalls -eq 0 -and $r.error -match 'deadline') 'late close readback claimed success'; $count++
  # Flat UEFN 43.10 layout: <root>/<name>.uplugin beside the .uefnproject, no Plugins/ dir.
  $flatRoot=Join-Path $script:Fixture 'flat'
  [IO.Directory]::CreateDirectory((Join-Path $flatRoot 'Content/Python')) | Out-Null
  foreach ($name in @('init_unreal.py','uefn_pyrelay.py')) { [IO.File]::WriteAllText((Join-Path $flatRoot "Content/Python/$name"),'fixture') }
  $flatProject=Join-Path $flatRoot 'Flat.uefnproject'
  [IO.File]::WriteAllText($flatProject,'{"dataSets":{"experimental":{"pythonExperimental":{"bEnablePythonForProject":true}}},"plugins":[{"name":"afbaac97-2bf2-4b5a-b9fe-7c4febe6b39f","bIsRoot":true}]}')
  $failure=''; try { $null=Resolve-LifecycleProject $flatProject $editor } catch { $failure=$_.Exception.Message }
  Check ($failure -match 'plugin descriptor') "flat project without descriptor was not refused: $failure"; $count++
  [IO.File]::WriteAllText((Join-Path $flatRoot 'afbaac97-2bf2-4b5a-b9fe-7c4febe6b39f.uplugin'),'{}')
  $resolved=Resolve-LifecycleProject $flatProject $editor
  Check (@($resolved.plugins).Count -eq 1 -and $resolved.plugins[0].name -ceq 'afbaac97-2bf2-4b5a-b9fe-7c4febe6b39f' -and $resolved.plugins[0].path -eq (Get-Item -LiteralPath $flatRoot).FullName) "flat project plugin not resolved: $($resolved|ConvertTo-Json -Compress -Depth 4)"; $count++
  $nestedResolved=Resolve-LifecycleProject $project $editor
  Check (@($nestedResolved.plugins).Count -eq 1 -and $nestedResolved.plugins[0].path -eq (Get-Item -LiteralPath (Join-Path $script:Fixture 'Plugins/Project')).FullName) 'nested project plugin regressed'; $count++
  $spacedProject=@{file=(Join-Path $script:Fixture 'My New Project.uefnproject');exe=$editor}
  $named=@{name='UnrealEditorFortnite-Win64-Shipping';exe=$editor;sessionId=4;commandLine=('"'+$editor+'" -ValkyrieProject="'+$spacedProject.file+'"')}
  Check (Test-LifecycleProjectProcess $named $spacedProject @{sessionId=4}) 'documented -ValkyrieProject argument lost custody of a project path with spaces'; $count++
  $named.commandLine+=' "C:\Other\Other.uefnproject"'
  Check (-not (Test-LifecycleProjectProcess $named $spacedProject @{sessionId=4})) 'conflicting project arguments were accepted as custody'; $count++
  # Guard any unexpected I/O in path-rejection tests, including on Windows runners.
  function Get-Item { throw 'fixture path I/O sentinel; remote files must never be touched' }
  try {
    foreach ($remote in @('\\server/share/approval.json','//server/share/approval.json','\\?\C:\approval.json','\\.\C:\approval.json')) {
      $failure=''; try { $null=Read-LifecycleApproval $remote @{} @{} 'close' $null } catch { $failure=$_.Exception.Message }
      Check ($failure -match 'local drive') "UNC/device approval path was not rejected before I/O: $failure"; $count++
    }
  } finally { Microsoft.PowerShell.Management\Remove-Item Function:Get-Item }
  $proofProject=@{plugins=@(@{name='Project';path='/fixture/Plugins/Project'})}
  foreach ($variant in @('valid','nonce','pid','plugin','missingDirty','queueType')) {
    $proof=@{ok=$true;result=@{nonce='fixed-nonce';pid=77;plugins=@(@{name='Project';path='/fixture/Plugins/Project'});dirtyMapPackages=@();dirtyContentPackages=@();queueSize=0}}
    switch ($variant) { 'nonce' {$proof.result.nonce='wrong'} 'pid' {$proof.result.pid=78} 'plugin' {$proof.result.plugins[0].path='/engine/Plugins/Project'} 'missingDirty' {$proof.result.Remove('dirtyMapPackages')} 'queueType' {$proof.result.queueSize=$false} }
    $failed=$false; try { $null=ConvertFrom-LifecycleRelayProof $proof 'fixed-nonce' @{pid=77} $proofProject } catch { $failed=$true }
    Check ($failed -eq ($variant -ne 'valid')) "relay proof case $variant wrong"; $count++
  }
  Check (([IO.File]::ReadAllText($verse)) -ceq 'owner unsaved recovery text preserved') 'Verse bytes changed during lifecycle cases'
  Write-Output "PASS: $count inert lifecycle scenarios; no process, host, or relay operations executed"
} finally { [IO.Directory]::Delete($script:Fixture,$true) }
