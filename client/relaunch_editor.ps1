<#
.SYNOPSIS
  Kill and relaunch the UEFN editor on a given project, then REVERIFY it actually came up.

.DESCRIPTION
  Packaged from an earlier client/relaunch_editor.cmd (shape supplied by a sibling project,
  AgentComms thread uefn-mcp-installer, 2026-07-30), with their own hardcoded-root trap
  fixed: theirs pins C:\VerseIsland\projects\VIC throughout. Everything here derives from
  -ProjectPath.

  Two steps carry the real knowledge and are the ones people leave out:

    * KILL THE STRAGGLERS, not just the editor. A surviving crash reporter makes the NEXT
      launch fail in confusing ways - it looks like a bad project rather than a leftover
      process.
    * CLEAR THE LIVE .verse FILES. A broken .verse blocks autolaunch, so the editor comes
      up wrong or not at all. Skipped by -NoClearVerse.

  And the step that separates "launched" from "working":

    * REVERIFY by probing the ports until they answer. Start-Process returning a PID means
      the process started, NOT that the editor is usable. This is the same
      arm-ness-vs-function distinction the canary exists for - do not report success on a
      PID.

.PARAMETER ProjectPath
  Path to the .uefnproject file, or the folder containing exactly one.

.PARAMETER TimeoutSec        How long to wait for the relay/Verse ports (default 300).
.PARAMETER RelayPort         In-editor Python relay (default 8765). 0 to skip.
.PARAMETER VersePort         Verse workflow server (default 1962).
.PARAMETER NoClearVerse      Skip clearing live .verse files.
.PARAMETER KillOnly          Kill and stragglers, do not relaunch.
.PARAMETER UseScheduledTask  Launch via schtasks /IT into the console session. REQUIRED when
                             running from a non-interactive (session 0) shell, because an
                             editor in session 0 has no GPU and rubber-stamps Verse compiles.
.PARAMETER TaskUser          User for -UseScheduledTask (default: current user).
.PARAMETER WhatIf            Show what would happen. Kills nothing, launches nothing.
.PARAMETER EpicMcpUrl        Official Epic/Valkyrie HTTP MCP URL. Written into
                             EditorPerProjectUserSettings.ini after kill, before
                             start, so it matches island .mcp.json uefn-epic.
                             Default: read uefn-epic.url from the island .mcp.json,
                             else http://127.0.0.1:8010/mcp.

.EXAMPLE
  pwsh client\relaunch_editor.ps1 -ProjectPath C:\GameDev\UEFN\MyProject -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)] [string]$ProjectPath,
  [string]$EditorExe = 'C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\UnrealEditorFortnite-Win64-Shipping.exe',
  [int]$TimeoutSec = 300,
  [int]$RelayPort  = 8765,
  [int]$VersePort  = 1962,
  [switch]$NoClearVerse,
  [switch]$KillOnly,
  [switch]$UseScheduledTask,
  [string]$TaskUser,
  [string]$EpicMcpUrl
)

$ErrorActionPreference = 'Stop'
function Step($m) { Write-Host "`n[*] $m" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "    OK   $m" -ForegroundColor Green }
function Info($m) { Write-Host "    ..   $m" -ForegroundColor Gray }
function Warn($m) { Write-Host "    WARN $m" -ForegroundColor Yellow }
function Die($m, $code) { Write-Host "    FAIL $m" -ForegroundColor Red; exit $code }


# A tree kill can remove a later inventory entry. Only an explicit not-found
# result means gone; access/query errors must not be hidden as success.
function Get-RelaunchProcess([int]$TargetId) {
  try { return Get-Process -Id $TargetId -ErrorAction Stop }
  catch {
    if ($_.FullyQualifiedErrorId -like 'NoProcessFoundForGivenId*') { return $null }
    throw
  }
}

function Stop-RelaunchProcess($Target) {
  $current = Get-RelaunchProcess $Target.Id
  if (-not $current) { Info "already stopped $($Target.ProcessName) ($($Target.Id))"; return }
  if ($current.ProcessName -ne $Target.ProcessName) {
    throw "PID $($Target.Id) is now $($current.ProcessName); refusing stale inventory kill"
  }
  $killOutput = ''; $killFailure = $null; $killExit = 0
  $previousEa = $ErrorActionPreference
  try {
    # Native stderr/nonzero status must not abort the loop before readback.
    $ErrorActionPreference = 'Continue'
    $killOutput = & taskkill.exe /PID $Target.Id /F /T 2>&1 | Out-String
    $killExit = $LASTEXITCODE
  } catch { $killFailure = $_.Exception.Message }
  finally { $ErrorActionPreference = $previousEa }
  if ($killFailure -or $killExit -ne 0) {
    if (Get-RelaunchProcess $Target.Id) {
      throw "taskkill failed for $($Target.ProcessName) ($($Target.Id)), exit ${killExit}: $killFailure $killOutput"
    }
    Info "already stopped $($Target.ProcessName) ($($Target.Id)); stale taskkill result"
    return
  }
  Info "termination requested for $($Target.ProcessName) ($($Target.Id))"
}

function Assert-RelaunchTargetsStopped([string[]]$Names) {
  $survivors = @(Get-Process -ErrorAction Stop | Where-Object { $Names -contains $_.ProcessName })
  if ($survivors.Count) {
    $summary = ($survivors | ForEach-Object { "$($_.ProcessName) (PID $($_.Id))" }) -join ', '
    throw "target processes still running after termination: $summary"
  }
}

# --- resolve project (fail fast; never launch into nothing) -------------------
Step "Resolve project"
if (-not (Test-Path -LiteralPath $ProjectPath)) { Die "ProjectPath not found: $ProjectPath" 2 }
$projFile = if ((Get-Item -LiteralPath $ProjectPath).PSIsContainer) {
  $c = @(Get-ChildItem -LiteralPath $ProjectPath -Filter *.uefnproject -File)
  if ($c.Count -eq 0) { Die "no .uefnproject in $ProjectPath" 2 }
  if ($c.Count -gt 1) { Die "$($c.Count) .uefnproject files in $ProjectPath - name one explicitly" 2 }
  $c[0].FullName
} else { (Resolve-Path -LiteralPath $ProjectPath).Path }
$projRoot = Split-Path -Parent $projFile
Ok "project: $projFile"

# --- 1. what is actually running --------------------------------------------
Step "Inventory"
# NB the plain 'UnrealEditor' (UE proper) is deliberately NOT in the kill list - on a
# shared box that is somebody else's engine session, not ours.
$killNames = @(
  'UnrealEditorFortnite-Win64-Shipping',
  'CrashReportClientEditor',
  'CrashReportClient',
  'nxcrashsrv',
  'FortniteClient-Win64-Shipping',
  'FortniteLauncher'
)
$running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $killNames -contains $_.ProcessName })
if ($running.Count) { $running | ForEach-Object { Info "running: $($_.ProcessName) (PID $($_.Id))" } }
else { Info "none of the target processes are running" }
$others = @(Get-Process -Name 'UnrealEditor' -ErrorAction SilentlyContinue)
if ($others.Count) { Warn "plain UnrealEditor PID(s) $($others.Id -join ', ') present - NOT touching (different engine/project)" }

# --- 2. kill stragglers, not just the editor --------------------------------
Step "Terminate editor + stragglers"
foreach ($p in $running) {
  if ($PSCmdlet.ShouldProcess("$($p.ProcessName) (PID $($p.Id))", "taskkill /F /T")) {
    try { Stop-RelaunchProcess $p }
    catch { Die $_.Exception.Message 10 }
  }
}
if ($running.Count -and $PSCmdlet.ShouldProcess("process table", "settle 3s")) { Start-Sleep -Seconds 3 }
if (-not $WhatIfPreference) {
  try { Assert-RelaunchTargetsStopped $killNames }
  catch { Die $_.Exception.Message 10 }
}
Ok "terminate pass complete"

# --- 3. clear live .verse (load-bearing: broken files block autolaunch) ------
if (-not $NoClearVerse) {
  Step "Clear live .verse build artifacts"
  $live = Join-Path $projRoot 'Content\Verse'
  if (Test-Path -LiteralPath $live) {
    $gate = Join-Path $live 'scripts\_gate'
    if (Test-Path -LiteralPath $gate) {
      if ($PSCmdlet.ShouldProcess($gate, "clear _gate contents")) {
        Get-ChildItem -LiteralPath $gate -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
        Ok "cleared _gate"
      }
    } else { Info "no _gate dir (fine - not every project uses the broker)" }
  } else { Info "no Content\Verse - nothing to clear" }
} else { Info "clear-verse skipped (-NoClearVerse)" }

if ($KillOnly) { Ok "KillOnly - stopping here"; exit 0 }

# --- 3b. Epic MCP Editor Preferences AFTER kill, BEFORE start --------------
# GConfig: a running editor can flush EditorPerProjectUserSettings.ini on exit
# and undo a pre-kill write. This is the reliable window.
Step "Apply Epic MCP Editor Preferences (match uefn-epic)"
$applyJs = Join-Path (Split-Path -Parent $PSScriptRoot) 'src\epic-mcp-settings.js'
$mcpJson = Join-Path $projRoot '.mcp.json'
if (-not (Test-Path -LiteralPath $applyJs)) {
  Warn "epic-mcp-settings.js missing at $applyJs -- skip INI apply"
} elseif (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Warn "node not on PATH -- skip Epic MCP Editor Preferences INI apply"
} else {
  $applyArgs = @($applyJs, '--apply')
  if ($EpicMcpUrl) {
    $applyArgs += @('--url', $EpicMcpUrl)
  } elseif (Test-Path -LiteralPath $mcpJson) {
    $applyArgs += @('--mcp-json', $mcpJson)
  }
  if ($WhatIfPreference) { $applyArgs += '--dry-run' }
  if ($WhatIfPreference -or $PSCmdlet.ShouldProcess('EditorPerProjectUserSettings.ini', 'merge Epic MCP port/path')) {
    $prevEa = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $applyOut = & node @applyArgs 2>&1 | Out-String
      if ($LASTEXITCODE -eq 0) {
        Ok "Epic MCP Editor Preferences applied (after kill, before start)"
        $trim = $applyOut.Trim()
        if ($trim) { Info $trim }
      } else {
        Warn ("epic-mcp-settings --apply exited " + $LASTEXITCODE + " -- launching anyway")
        $trim = $applyOut.Trim()
        if ($trim) { Info $trim }
      }
    } finally {
      $ErrorActionPreference = $prevEa
    }
  }
}

# --- 4. relaunch -------------------------------------------------------------
Step "Relaunch"
if (-not (Test-Path -LiteralPath $EditorExe)) { Die "editor exe not found: $EditorExe" 3 }

# SESSION GUARD - the single most important check in this script.
#
# A child process inherits the logon session of its parent. An agent shell (SSH, a
# service, any non-console context) runs in SESSION 0, so Start-Process from there
# puts the EDITOR in session 0 too. Session 0 has no interactive desktop and NO GPU,
# and a UEFN editor there reports Verse compiles as PASS WITHOUT ACTUALLY COMPILING.
# It rubber-stamps. Every green verdict from such an editor is worthless, and nothing
# about it looks broken.
#
# Learned the hard way on 2026-07-30: this script's own author relaunched from an
# agent shell and produced exactly that editor. doctor.ps1 caught it; a port check
# would not have.
#
# Contrast with a compile WORKER, which should stay session 0 / SYSTEM and simply
# hold no session-scoped paths. The editor is the opposite case: it genuinely needs
# the interactive session. Same box, opposite answers - do not generalise one to the
# other.
$mySession = (Get-Process -Id $PID).SessionId
Info "this shell is in session $mySession"
if ($mySession -eq 0) {
  Warn "REFUSING to Start-Process from session 0 - the editor would inherit it and rubber-stamp compiles."
  if (-not $UseScheduledTask) {
    Die ("cannot safely launch an interactive editor from session 0. Re-run with -UseScheduledTask " +
         "to launch into the console session via schtasks /IT, or run this script from the " +
         "interactive desktop.") 7
  }
}

$proc = $null
if ($UseScheduledTask) {
  # schtasks /IT runs the task in the INTERACTIVE session of the given user, which is
  # how you get a GPU-backed editor from a non-interactive parent. Requires that user
  # to be logged on at the console.
  $taskName = "uefn-mcp-relaunch-$([System.IO.Path]::GetFileNameWithoutExtension($projFile))"

  # Resolve the CONSOLE user by inspecting who actually owns the interactive desktop,
  # rather than trusting this shell's env vars. On a workgroup box $env:USERDOMAIN is
  # "WORKGROUP", which is not a resolvable principal -- Register-ScheduledTask fails with
  # "No mapping between account names and security IDs was done". The account we need is
  # <COMPUTERNAME>\<user>, and the authoritative source is the owner of the explorer.exe
  # running in a non-zero session.
  $runUser = $TaskUser
  if (-not $runUser) {
    $shell = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" -ErrorAction SilentlyContinue |
             Where-Object { $_.SessionId -ne 0 } | Select-Object -First 1
    if ($shell) {
      $owner = Invoke-CimMethod -InputObject $shell -MethodName GetOwner -ErrorAction SilentlyContinue
      if ($owner -and $owner.User) {
        $dom = if ($owner.Domain -and $owner.Domain -ne 'WORKGROUP') { $owner.Domain } else { $env:COMPUTERNAME }
        $runUser = "$dom\$($owner.User)"
        Info "console session $($shell.SessionId) is owned by $runUser"
      }
    }
  }
  if (-not $runUser) {
    Die "could not determine the console user - nobody appears logged on at the desktop. Pass -TaskUser explicitly." 9
  }
  if ($PSCmdlet.ShouldProcess($projFile, "launch editor via schtasks /IT as $runUser")) {
    # NB: schtasks.exe /TR cannot be driven reliably from PowerShell when the exe path
    # contains spaces - PowerShell's native-argument handling splits
    # "C:\Program Files\..." and schtasks reports: Invalid argument/option - 'Files\Epic'.
    # Register-ScheduledTask takes Execute and Argument as separate values, so there is
    # no command line to quote. LogonType Interactive is the /IT equivalent.
    $action    = New-ScheduledTaskAction -Execute $EditorExe -Argument ('"{0}"' -f $projFile)
    $principal = New-ScheduledTaskPrincipal -UserId $runUser -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Force | Out-Null
    Start-ScheduledTask -TaskName $taskName
    Start-Sleep -Seconds 6
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    $proc = Get-Process -Name 'UnrealEditorFortnite-Win64-Shipping' -ErrorAction SilentlyContinue |
            Sort-Object StartTime -Descending | Select-Object -First 1
    if (-not $proc) { Die "schtasks launch produced no editor process - is $runUser logged on at the console?" 8 }
    Ok "launched PID $($proc.Id) in session $($proc.SessionId) via schtasks /IT"
    if ($proc.SessionId -eq 0) { Die "editor STILL landed in session 0 - it will rubber-stamp. Aborting." 7 }
  } else { Info "would launch via schtasks /IT as $runUser"; exit 0 }
}
elseif ($PSCmdlet.ShouldProcess($projFile, "launch editor")) {
  $proc = Start-Process -FilePath $EditorExe -ArgumentList $projFile -PassThru
  Start-Sleep -Seconds 2
  $proc.Refresh()
  Ok "launched PID $($proc.Id) in session $($proc.SessionId)"
  if ($proc.SessionId -eq 0) {
    Die "editor landed in SESSION 0 despite this shell reporting session $mySession - it will rubber-stamp compiles. Kill it and relaunch from the desktop." 7
  }
} else { Info "would launch: $EditorExe `"$projFile`""; exit 0 }

# --- 5. REVERIFY - a PID is not success -------------------------------------
Step "Reverify (probing ports; a started process is NOT a working editor)"
function Test-PortOwnedBy([int]$Port, [int]$OwnerPid) {
  $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if (-not $c) { return $false }
  return [bool](@($c).Where({ $_.OwningProcess -eq $OwnerPid }).Count)
}

$deadline = (Get-Date).AddSeconds($TimeoutSec)
$verseOk = $false; $relayOk = ($RelayPort -eq 0)
while ((Get-Date) -lt $deadline) {
  if ($proc.HasExited) { Die "editor exited during startup (exit $($proc.ExitCode)) - check the log" 4 }
  if (-not $verseOk -and (Test-PortOwnedBy $VersePort $proc.Id)) { $verseOk = $true; Ok ":$VersePort up (Verse workflow)" }
  if (-not $relayOk -and (Test-PortOwnedBy $RelayPort $proc.Id)) { $relayOk = $true; Ok ":$RelayPort up (Python relay armed)" }
  if ($verseOk -and $relayOk) { break }
  Start-Sleep -Seconds 3
}

if (-not $verseOk) { Die ":$VersePort never came up within ${TimeoutSec}s - editor is NOT usable" 5 }
if (-not $relayOk) {
  Warn ":$RelayPort never armed. The editor is up but Python automation will NOT work."
  Warn "Usual causes: bEnablePythonForProject false, or Content\Python\init_unreal.py missing/erroring."
  Warn "Run client\doctor.ps1 -ProjectPath `"$projRoot`" for a named diagnosis."
  exit 6
}
Ok "editor relaunched AND verified usable (PID $($proc.Id))"
exit 0
