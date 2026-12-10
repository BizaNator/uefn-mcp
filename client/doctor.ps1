<#
.SYNOPSIS
  Read-only health check for the uefn-mcp automation stack on a UEFN project.

.DESCRIPTION
  Proves the stack is actually armed, or names the exact fault. Changes NOTHING --
  no files written, no processes started or stopped, no editor touched.

  The bar this exists to meet: a broken install must be diagnosable from one
  `npm run doctor` without reading editor logs.

  Checks, one line each:
    1. a .uefnproject exists under -ProjectPath
    2. dataSets.experimental.pythonExperimental.bEnablePythonForProject is true
    3. all three runtime scripts are in <Project>\Content\Python\
    4. :8765 is listening AND OWNED BY an UnrealEditorFortnite process
    5. :8766 is listening AND OWNED BY a pythonw process, AND the bridge behind it
       answers a ping saying it can drive the desktop (a bound port alone proves nothing)
    6. the last `init_unreal:` line from the newest editor log, echoed verbatim
    7. which Windows SESSION the editor is in (session 0 => no GPU => rubber stamp)
    8. BOTH-SIDES path resolution: what the editor resolved vs what resolves here
    9. pipeline root reachability, with the session-scoped-drive trap called out
   10. Fortnite_Studio launcher components (FORT-1152398). Read-only. Missing
       launcher files are info, not a fault. Playbook:
       get_skill('fortnite-studio-components')
   11. free physical RAM under 8 GB. Warning only. Private Version creation
       may hang at 0%. Does not fail doctor.

  Checks 4 and 5 verify port OWNERSHIP BY PID, not merely that something answers.
  A port answering from the wrong process is exactly the class of false-green that
  had get_build_status reporting success against an editor that had never compiled
  the project. "Something is listening" is not evidence.

  DOCTOR TESTS ARM-NESS, NOT FUNCTION, and that distinction is the whole point of
  the -Canary switch. A stack can pass every check here and still do no work: if
  the editor and the tooling resolve different paths, nothing errors, the port
  stays open, the process stays alive, and the job hangs to timeout with an empty
  log. Only the canary -- source whose CORRECT answer is a compile FAILURE --
  proves the thing behind the port still functions. Only the canary is
  authoritative.

  Exits 1 if any check FAILs. WARN does not fail the run: a freshly installed
  project has no init_unreal log line until the next editor bounce, and the
  pipeline root is no longer load-bearing now that scripts deploy in-project.

.PARAMETER ProjectPath
  UEFN project ROOT (the folder holding the .uefnproject). Falls back to
  $env:UEFN_PROJECT_PATH so `npm run doctor` can work with no arguments.

.PARAMETER PipelineRoot
  Legacy fleet-shared script root. Defaults to $env:UEFN_PIPELINE_ROOT, else the
  parent-of-parent of ProjectPath -- matching client\setup.ps1.

.PARAMETER RelayPort  Default 8765  (in-editor relay, owned by the editor)
.PARAMETER CuPort     Default 8766  (Computer-Use bridge, owned by pythonw)
.PARAMETER VersePort  Default 1962  (Verse Workflow Server, hosted by the editor)

.PARAMETER LogDir
  Editor log directory. Defaults to $env:UEFN_LOG_DIR, else
  %LOCALAPPDATA%\UnrealEditorFortnite\Saved\Logs.

.PARAMETER Canary
  Also run the authoritative canary (scripts/canary.mjs). NOT the default: a canary
  run writes a .verse module into the project and triggers two compiles, whereas
  doctor is otherwise strictly read-only. Without it, a green result means ARMED,
  not FUNCTIONAL, and doctor says so.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File client\doctor.ps1 -ProjectPath C:\GameDev\UEFN\MyIsland

.EXAMPLE
  npm run doctor -- -ProjectPath C:\GameDev\UEFN\MyIsland
#>
[CmdletBinding()]
param(
  [string]$ProjectPath,
  [string]$PipelineRoot,

  [int]$RelayPort = 8765,
  [int]$CuPort    = 8766,
  [int]$VersePort = 1962,

  [string]$LogDir,

  [switch]$Canary
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# result accounting -- one line per check
# ---------------------------------------------------------------------------
$script:Failures = 0
$script:Warnings = 0

function Pass([string]$name, [string]$detail) {
  Write-Host ("[ OK ] {0,-14} {1}" -f $name, $detail) -ForegroundColor Green
}
function Fault([string]$name, [string]$detail) {
  $script:Failures++
  Write-Host ("[FAIL] {0,-14} {1}" -f $name, $detail) -ForegroundColor Red
}
function Caution([string]$name, [string]$detail) {
  $script:Warnings++
  Write-Host ("[WARN] {0,-14} {1}" -f $name, $detail) -ForegroundColor Yellow
}
function Note([string]$name, [string]$detail) {
  Write-Host ("[info] {0,-14} {1}" -f $name, $detail) -ForegroundColor Gray
}

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

# Who owns a listening TCP port? Returns @{Pid; Name} or $null.
# Get-NetTCPConnection is the reliable source (it hands back the owning PID
# directly); netstat -ano is the fallback for boxes without the NetTCPIP module.
function Get-PortOwner([int]$port) {
  $ownerPid = $null
  try {
    $conn = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction Stop |
            Select-Object -First 1
    if ($conn) { $ownerPid = [int]$conn.OwningProcess }
  } catch {
    $line = (netstat -ano | Select-String -Pattern ("[:.]{0}\s" -f $port) |
             Select-String -Pattern 'LISTENING' | Select-Object -First 1)
    if ($line) {
      $parts = ($line.ToString().Trim() -split '\s+')
      $ownerPid = [int]$parts[-1]
    }
  }
  if (-not $ownerPid) { return $null }

  $name = '<unknown>'
  try {
    $proc = Get-Process -Id $ownerPid -ErrorAction Stop
    $name = $proc.ProcessName
  } catch { }
  return [pscustomobject]@{ Pid = $ownerPid; Name = $name }
}

# Assert a port is listening AND held by the expected process. Anything else is
# a fault that names the port, the PID and the process actually holding it.
function Test-PortOwnedBy([string]$check, [int]$port, [string]$pattern, [string]$expected) {
  $owner = Get-PortOwner $port
  if (-not $owner) {
    Fault $check (":{0} is NOT LISTENING - expected {1}. The stack is not armed." -f $port, $expected)
    return $null
  }
  if ($owner.Name -like $pattern) {
    Pass $check (":{0} listening, owned by {1} (PID {2})" -f $port, $owner.Name, $owner.Pid)
  } else {
    Fault $check (":{0} is listening but owned by the WRONG process: {1} (PID {2}); expected {3}. A stale or unrelated listener is squatting the port." -f $port, $owner.Name, $owner.Pid, $expected)
  }
  return $owner
}

# Read a file the running editor still holds open for writing. A plain read
# fails with a sharing violation while UEFN is up, so share ReadWrite.
function Read-SharedText([string]$path) {
  $fs = $null
  try {
    $fs = New-Object System.IO.FileStream(
      $path,
      [System.IO.FileMode]::Open,
      [System.IO.FileAccess]::Read,
      [System.IO.FileShare]::ReadWrite)
    $sr = New-Object System.IO.StreamReader($fs)
    return $sr.ReadToEnd()
  } finally {
    if ($sr) { $sr.Dispose() }
    if ($fs) { $fs.Dispose() }
  }
}

Write-Host "=== uefn-mcp doctor ===" -ForegroundColor Magenta

# ---------------------------------------------------------------------------
# 1. project + .uefnproject
# ---------------------------------------------------------------------------
if (-not $ProjectPath) { $ProjectPath = $env:UEFN_PROJECT_PATH }
if (-not $ProjectPath) {
  Fault 'project' 'no -ProjectPath given and UEFN_PROJECT_PATH is not set. Usage: doctor.ps1 -ProjectPath <UEFN project root>'
  exit 1
}
$ProjectPath = $ProjectPath.TrimEnd('\', '/')

if (-not (Test-Path -LiteralPath $ProjectPath -PathType Container)) {
  Fault 'project' ("project root does not exist: {0}" -f $ProjectPath)
  exit 1
}
Note 'project' $ProjectPath

$projFile = Get-ChildItem -LiteralPath $ProjectPath -Filter '*.uefnproject' -File -ErrorAction SilentlyContinue |
            Select-Object -First 1
if ($projFile) {
  Pass 'uefnproject' $projFile.Name
} else {
  Fault 'uefnproject' ("no *.uefnproject in {0} - this is not a UEFN project root." -f $ProjectPath)
}

# ---------------------------------------------------------------------------
# 2. bEnablePythonForProject -- without it UEFN never runs init_unreal.py
# ---------------------------------------------------------------------------
if ($projFile) {
  $flag = $null
  try {
    $json = (Get-Content -LiteralPath $projFile.FullName -Raw) | ConvertFrom-Json
    $flag = $json.dataSets.experimental.pythonExperimental.bEnablePythonForProject
  } catch {
    Fault 'python-flag' ("could not parse {0} as JSON: {1}" -f $projFile.Name, $_.Exception.Message)
  }
  if ($null -ne $flag) {
    if ($flag -eq $true) {
      Pass 'python-flag' 'dataSets.experimental.pythonExperimental.bEnablePythonForProject = true'
    } else {
      Fault 'python-flag' ("bEnablePythonForProject = {0} - UEFN will NOT run Content\Python\init_unreal.py at startup, so nothing arms (UEFN 44.00 turned project Python off by default). Re-run client\setup.ps1, or set it in UEFN: Project Settings > Experimental > Python." -f $flag)
    }
  } elseif ($json) {
    Fault 'python-flag' ("bEnablePythonForProject is absent from {0} - UEFN will NOT run init_unreal.py at startup. Re-run client\setup.ps1." -f $projFile.Name)
  }
}

# ---------------------------------------------------------------------------
# 3. the three runtime scripts, in-project
#
# This is the check that turns the original silent failure into a named one.
# init_unreal.py resolves the relay and bridge as env -> in-project -> pipeline
# root; when nothing resolved, the old hook printed nothing at all and :8765 was
# simply dead. A missing script here must be impossible to mistake for green.
# ---------------------------------------------------------------------------
$pyDir = Join-Path $ProjectPath 'Content\Python'
if (-not (Test-Path -LiteralPath $pyDir -PathType Container)) {
  Fault 'scripts-dir' ("missing {0} - no scripts are installed. Run client\setup.ps1 -ProjectPath {1}" -f $pyDir, $ProjectPath)
} else {
  Note 'scripts-dir' $pyDir
}

$expectedScripts = @(
  @{ Name = 'init_unreal.py';   Check = 'hook-script';   Why = 'UEFN would run nothing at startup' },
  @{ Name = 'uefn_pyrelay.py';  Check = 'relay-script';  Why = ":$RelayPort would never arm" },
  @{ Name = 'uefn_cu_bridge.py';Check = 'bridge-script'; Why = ":$CuPort would never arm" }
)
foreach ($s in $expectedScripts) {
  $p = Join-Path $pyDir $s.Name
  if (Test-Path -LiteralPath $p -PathType Leaf) {
    $len = (Get-Item -LiteralPath $p).Length
    Pass $s.Check ("{0} ({1} bytes)" -f $s.Name, $len)
  } else {
    Fault $s.Check ("MISSING {0} - {1}. Run client\setup.ps1 -ProjectPath {2}" -f $p, $s.Why, $ProjectPath)
  }
}

# ---------------------------------------------------------------------------
# 4-5. port ownership by PID
# ---------------------------------------------------------------------------
$relayOwner = Test-PortOwnedBy 'relay-port'  $RelayPort 'UnrealEditorFortnite*' 'an UnrealEditorFortnite process (the in-editor relay)'
$bridgeOwner = Test-PortOwnedBy 'bridge-port' $CuPort    'python*'               'a pythonw process (the Computer-Use desktop bridge)'
$relayOwnerPid = if ($relayOwner) { $relayOwner.Pid } else { $null }

# ---------------------------------------------------------------------------
# 5b. is the bridge actually ABLE to drive the desktop?
#
# Port ownership is not enough. The v1 bridge imported pyautogui defensively and
# bound :8766 even when the import failed, so "listening, owned by pythonw"
# passed on a box where every cu_* tool errored (SBAI-11375). So ASK the bridge,
# and compare its version with the script in this checkout: the running process
# is only as new as the last setup.ps1 run plus an editor bounce.
# ---------------------------------------------------------------------------
function Invoke-BridgePing([int]$port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $async = $client.BeginConnect('127.0.0.1', $port, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne(1500)) { return $null }
    $client.EndConnect($async)
    $stream = $client.GetStream()
    $stream.ReadTimeout = 4000
    $bytes = [System.Text.Encoding]::UTF8.GetBytes('{"cmd":"ping"}' + "`n")
    $stream.Write($bytes, 0, $bytes.Length)
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
    $line = $reader.ReadLine()
    if (-not $line) { return $null }
    return ($line | ConvertFrom-Json)
  } catch {
    return $null
  } finally {
    $client.Close()
  }
}

$shippedBridgeVersion = $null
$shippedBridge = Join-Path $PSScriptRoot 'uefn_cu_bridge.py'
if (Test-Path -LiteralPath $shippedBridge) {
  $verLine = Select-String -LiteralPath $shippedBridge -Pattern '^BRIDGE_VERSION\s*=\s*(\d+)' | Select-Object -First 1
  if ($verLine) { $shippedBridgeVersion = [int]$verLine.Matches[0].Groups[1].Value }
}

if ($bridgeOwner) {
  $ping = Invoke-BridgePing $CuPort
  if (-not $ping -or -not $ping.pong) {
    Fault 'bridge-usable' (":{0} is listening but did not answer a bridge ping - whatever holds the port is not a working Computer-Use bridge." -f $CuPort)
  } else {
    $runningVersion = 1
    if ($ping.PSObject.Properties['version'] -and $ping.version) { $runningVersion = [int]$ping.version }
    $problem = $null
    if ($ping.PSObject.Properties['warning'] -and $ping.warning) { $problem = [string]$ping.warning }
    elseif ($ping.PSObject.Properties['usable'] -and -not $ping.usable) { $problem = [string]$ping.problem }
    elseif (-not $ping.screen) { $problem = 'it reports no screen' }
    if ($problem) {
      Fault 'bridge-usable' ("bridge v{0} is running but CANNOT drive the desktop: {1}. Every cu_* tool and session_control will fail." -f $runningVersion, $problem)
    } else {
      Pass 'bridge-usable' ("bridge v{0} answers ping and can drive the desktop (screen {1}x{2})" -f $runningVersion, $ping.screen[0], $ping.screen[1])
    }
    if ($shippedBridgeVersion -and $runningVersion -lt $shippedBridgeVersion) {
      Caution 'bridge-version' ("running bridge is v{0}, this checkout ships v{1}. Re-run client\setup.ps1 -ProjectPath {2} and bounce UEFN - init_unreal.py replaces the old bridge on the next editor start." -f $runningVersion, $shippedBridgeVersion, $ProjectPath)
    }
  }
}

# The Verse Workflow Server is hosted by the editor itself, not by anything this
# installer deploys -- reported for context, never a fault.
$verseOwner = Get-PortOwner $VersePort
if ($verseOwner) {
  Note 'verse-port' (":{0} listening, owned by {1} (PID {2})" -f $VersePort, $verseOwner.Name, $verseOwner.Pid)
} else {
  Note 'verse-port' (":{0} not listening (editor closed, or still starting up)" -f $VersePort)
}

# ---------------------------------------------------------------------------
# Which Windows SESSION is the editor in?
#
# Session 0 is the non-interactive service session: no GPU, and an editor there
# returns compile PASS without really compiling -- a rubber stamp. An implausibly
# clean verdict should always trigger this check.
#
# This also explains the drive-letter trap outright. Mapped and subst'd letters
# live in the logon token of the session that created them, so a path can resolve
# in one session and not another. Measured on this box: the editor runs in session
# 1 while an agent shell runs in session 0 -- different tokens, different drives.
# That is why A:\ was True from inside the editor and "not found" from every shell.
# ---------------------------------------------------------------------------
$editorProc = $null
if ($relayOwnerPid) {
  $editorProc = Get-Process -Id $relayOwnerPid -ErrorAction SilentlyContinue
}
if (-not $editorProc) {
  $editorProc = Get-Process -Name 'UnrealEditorFortnite*' -ErrorAction SilentlyContinue |
                Select-Object -First 1
}

$mySession = (Get-Process -Id $PID).SessionId
if (-not $editorProc) {
  Caution 'editor-session' ("no UnrealEditorFortnite process found; cannot check its session (this shell is session {0})" -f $mySession)
} elseif ($editorProc.SessionId -eq 0) {
  Fault 'editor-session' ("editor PID {0} is in Windows SESSION 0 (non-interactive service session). There is NO GPU there and Verse compiles can report PASS WITHOUT ACTUALLY COMPILING. Every green verdict from this editor is suspect. Relaunch it in the interactive desktop session." -f $editorProc.Id)
} else {
  Pass 'editor-session' ("editor PID {0} in session {1} (interactive); this shell is session {2}{3}" -f $editorProc.Id, $editorProc.SessionId, $mySession, $(if ($mySession -ne $editorProc.SessionId) { ' - DIFFERENT sessions, so drive-letter mappings need not agree between them' } else { '' }))
}

# ---------------------------------------------------------------------------
# 6. what init_unreal actually said on the last editor start
# ---------------------------------------------------------------------------
if (-not $LogDir) { $LogDir = $env:UEFN_LOG_DIR }
if (-not $LogDir) { $LogDir = Join-Path $env:LOCALAPPDATA 'UnrealEditorFortnite\Saved\Logs' }

if (-not (Test-Path -LiteralPath $LogDir -PathType Container)) {
  Caution 'editor-log' ("log dir not found: {0} (set UEFN_LOG_DIR)" -f $LogDir)
} else {
  $log = Get-ChildItem -LiteralPath $LogDir -Filter 'UnrealEditorFortnite*.log' -File -ErrorAction SilentlyContinue |
         Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $log) {
    Caution 'editor-log' ("no UnrealEditorFortnite*.log in {0} - the editor has not run yet" -f $LogDir)
  } else {
    Note 'editor-log' ("{0} (modified {1})" -f $log.Name, $log.LastWriteTime)
    $content = $null
    try { $content = Read-SharedText $log.FullName }
    catch { Caution 'init-unreal' ("could not read {0}: {1}" -f $log.Name, $_.Exception.Message) }

    if ($null -ne $content) {
      # Epic sign-in. A seat whose editor has never been started by the Epic launcher has no cached
      # Epic refresh token, so a direct exe launch (launch_editor, relaunch_editor.ps1) falls back to
      # the EOS device-code flow: the editor polls epicgames.com/activate and waits for a person.
      # One launcher-mediated start (exchange code) caches the token; later direct launches log
      # 'LoginWithType FLoginWithPersistentRefreshToken'. Seen on two Hyper-V seats, UEFN 44.00.
      $lastDeviceCode = $content.LastIndexOf('DeviceCodePollTask')
      $lastLoggedIn = [Math]::Max($content.LastIndexOf('LoginStatus=[LoggedIn]'), $content.LastIndexOf('Verify access token succeeded'))
      if ($lastDeviceCode -ge 0 -and $lastDeviceCode -gt $lastLoggedIn) {
        Fault 'epic-login' ("{0}: the editor is waiting on an Epic device-code sign-in (no cached Epic token on this seat). Close it, then start UEFN once from the signed-in Epic launcher: com.epicgames.launcher://apps/fn%3A1e8bda5cfbb641b9a9aea8bd62285f73%3AFortnite_Studio?action=launch&silent=true (from SSH, through an interactive scheduled task). After that, launch_editor signs in without a person. See skills/uefn-mcp-setup section 6." -f $log.Name)
      } elseif ($content -match 'FLoginWithPersistentRefreshToken|FLoginWithExchangeCode') {
        Pass 'epic-login' ("editor signed in to Epic ({0})" -f $(if ($content -match 'FLoginWithPersistentRefreshToken') { 'cached refresh token' } else { 'launcher exchange code' }))
      }
      $initLines = @($content -split "`r?`n" | Where-Object { $_ -match 'init_unreal:' })
      if ($initLines.Count -eq 0) {
        # FORT-1143572 (UEFN 42.x, fix targeted for 43.00): with UEFN MCP Toolsets on,
        # Python is force-enabled before the project mounts, only Epic's Toolset
        # start-up scripts run, and the project's init_unreal.py is skipped silently.
        $toolsetsLate = ($content -match 'Toolsets?[\\/][^\r\n]*init_unreal\.py') -or
                        ($content -match 'ForceEnablePythonAtRuntime' -and $content -notmatch 'Running start-up script [^\r\n]*Content[\\/]Python[\\/]init_unreal\.py')
        if ($toolsetsLate) {
          Fault 'toolsets-startup' ("UEFN MCP Toolsets started Python before the project mounted (Epic FORT-1143572, fix targeted for 43.00), so {0}'s Content\Python\init_unreal.py was skipped and :8765 / :8766 are not armed. Once per editor launch, in the Output Log with Cmd set to Python, run: import runpy; runpy.run_path(r'<Project>\Content\Python\init_unreal.py') - or turn UEFN MCP Toolsets off if you do not need Epic's MCP." -f $log.Name)
        } else {
          Caution 'init-unreal' ("no 'init_unreal:' line in {0}. Either Python-at-startup is off, or this project's init_unreal.py has not run since it was installed - bounce the editor." -f $log.Name)
        }
      } else {
        # Echoed verbatim: the hook's own words are the primary evidence of what
        # armed from where, and paraphrasing them here would defeat the purpose.
        foreach ($line in ($initLines | Select-Object -Last 5)) {
          $trimmed = $line.Trim()
          if ($trimmed -match 'WARNING|FAILED') {
            Caution 'init-unreal' $trimmed
          } else {
            Note 'init-unreal' $trimmed
          }
        }
        # The editor's own resolution, for the both-sides comparison below.
        $resolvedLine = @($initLines | Where-Object { $_ -match 'init_unreal: RESOLVED' }) |
                        Select-Object -Last 1
      }
    }
  }
}

# ---------------------------------------------------------------------------
# BOTH-SIDES PATH RESOLUTION
#
# The fault is DISAGREEMENT between contexts, not plain absence. A path that
# resolves for the editor and not for the tooling produces a silent hang, not an
# error: nothing throws, the port stays open, the job just never completes.
# Testing one context cannot detect that -- so compare the editor's own resolution
# (logged by init_unreal as a RESOLVED line) against what resolves from HERE.
# ---------------------------------------------------------------------------
function Resolve-Here([string]$path) {
  if (-not $path -or $path -eq 'NOT-FOUND') { return 'not-resolved-by-editor' }
  if (Test-Path -LiteralPath $path) { return 'resolves' }
  return 'MISSING-HERE'
}

if (-not $resolvedLine) {
  Caution 'both-sides' ("the editor has not logged an 'init_unreal: RESOLVED ...' line. Bounce the editor to get one; without it, only THIS context can be checked and a cross-context mismatch would stay invisible.")
} else {
  # init_unreal: RESOLVED project_python=<p> | session=<n> | relay=<p> [origin] | bridge=<p> [origin] | pipeline_root=<p>
  $editorRelay  = if ($resolvedLine -match 'relay=(.+?)\s+\[')        { $Matches[1].Trim() } else { $null }
  $editorBridge = if ($resolvedLine -match 'bridge=(.+?)\s+\[')       { $Matches[1].Trim() } else { $null }
  $editorRoot   = if ($resolvedLine -match 'pipeline_root=(.+?)\s*$') { $Matches[1].Trim() } else { $null }
  $editorSess   = if ($resolvedLine -match 'session=([0-9]+|unknown)'){ $Matches[1] }       else { 'unknown' }

  Note 'both-sides' ("editor resolved (session {0}): relay={1} bridge={2} root={3}" -f $editorSess, $editorRelay, $editorBridge, $editorRoot)

  foreach ($pair in @(
      @{ Name = 'relay';  Editor = $editorRelay;  Mine = (Join-Path $pyDir 'uefn_pyrelay.py') },
      @{ Name = 'bridge'; Editor = $editorBridge; Mine = (Join-Path $pyDir 'uefn_cu_bridge.py') })) {
    $hereState = Resolve-Here $pair.Editor
    if ($pair.Editor -eq 'NOT-FOUND') {
      Fault 'both-sides' ("{0}: the EDITOR resolved nothing at all. It armed from no file, so that channel is dead regardless of what this shell can see." -f $pair.Name)
    } elseif ($hereState -eq 'MISSING-HERE') {
      Fault 'both-sides' ("{0}: DISAGREEMENT - the editor armed from '{1}', which does NOT resolve from this shell (session {2} vs editor session {3}). This is the silent-hang shape: the editor is happy, the tooling reads a different world. Move it off any session-scoped drive letter onto a real local or UNC path." -f $pair.Name, $pair.Editor, $mySession, $editorSess)
    } elseif ($pair.Editor -ne $pair.Mine) {
      Caution 'both-sides' ("{0}: both contexts resolve, but to DIFFERENT files - editor '{1}' vs in-project '{2}'. The editor is running code you may not be editing." -f $pair.Name, $pair.Editor, $pair.Mine)
    } else {
      Pass 'both-sides' ("{0}: editor and this shell agree on {1}" -f $pair.Name, $pair.Editor)
    }
  }
}

# ---------------------------------------------------------------------------
# 7. pipeline root reachability -- and the session-scoped-drive trap
#
# On 2026-07-30 A:\UEFNPipeline was True from os.path.exists() inside the
# editor and False from every agent shell, and appeared in neither `net use`,
# HKCU:\Network nor Win32_LogicalDisk while B:/H:/R:/S:/V: all did. It is a
# subst-style mapping owned by the interactive desktop session. Agents therefore
# could not read or edit the scripts driving their own bridge. Scripts now deploy
# in-project so this is no longer load-bearing -- but it must still be VISIBLE,
# because "the editor can see it and you cannot" is not something to rediscover.
# ---------------------------------------------------------------------------
if (-not $PipelineRoot) { $PipelineRoot = $env:UEFN_PIPELINE_ROOT }
if (-not $PipelineRoot) {
  $projectsDir  = Split-Path -Parent $ProjectPath
  $PipelineRoot = Split-Path -Parent $projectsDir
  if (-not $PipelineRoot) { $PipelineRoot = $ProjectPath }
}

if (Test-Path -LiteralPath $PipelineRoot -PathType Container) {
  Pass 'pipeline-root' ("{0} (reachable from this shell)" -f $PipelineRoot)
} else {
  $drive = $null
  if ($PipelineRoot -match '^([A-Za-z]):') { $drive = $Matches[1].ToUpper() + ':' }

  # [System.IO.DriveInfo] rather than Get-CimInstance -- a plain .NET call with no
  # module autoload. Same answer on this box: both list B:/C:/D:/E:/F:/G:/H:/J:/K:/
  # R:/S:/V: and neither lists A:.
  $sessionScoped = $false
  if ($drive) {
    $known = @([System.IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name.Substring(0, 2) })
    if ($known -notcontains $drive) { $sessionScoped = $true }
  }

  # Corroborate from the editor's own log: if the editor logged this path, it can
  # see what this shell cannot -- that is the trap, stated outright.
  $editorSeesIt = $false
  if ($sessionScoped -and $content) {
    if ($content -match [regex]::Escape($PipelineRoot)) { $editorSeesIt = $true }
  }

  if ($editorSeesIt) {
    Caution 'pipeline-root' ("{0} is NOT reachable from this shell, but the editor log references it - drive {1} is a SESSION-SCOPED mapping owned by the interactive desktop (absent from Win32_LogicalDisk). The editor can read it; agents and scripts cannot. Do not put anything load-bearing there; the in-project copies under Content\Python are what actually arm the stack." -f $PipelineRoot, $drive)
  } elseif ($sessionScoped) {
    Caution 'pipeline-root' ("{0} not reachable: drive {1} is absent from Win32_LogicalDisk, so it is a session-scoped/subst mapping, not a real or mapped drive. Harmless now that scripts deploy in-project." -f $PipelineRoot, $drive)
  } else {
    Caution 'pipeline-root' ("{0} not found. Only the watchdog + its log live here; harmless unless you use -SharedScripts." -f $PipelineRoot)
  }
}

# ---------------------------------------------------------------------------
# scheduled tasks (VISL-440) — informational. Absence is the desktop default.
# Presence is not a hard fault (compile-farm boxes opt in), but leftover
# ONSTART / reboot tasks on a workstation should be visible.
# ---------------------------------------------------------------------------
$knownTasks = @(
  'UEFN-Watchdog',
  'UEFN-Compile-Worker',
  'UEFN-Compile-Worker-Watchdog',
  'UEFN-MCP-Update'
)
$presentTasks = @()
if (Get-Command schtasks -ErrorAction SilentlyContinue) {
  foreach ($tn in $knownTasks) {
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & schtasks /Query /TN $tn 2>&1 | Out-Null
      if ($LASTEXITCODE -eq 0) { $presentTasks += $tn }
    } finally {
      $ErrorActionPreference = $prevEAP
    }
  }
  if ($presentTasks.Count -eq 0) {
    Note 'scheduled-task' 'none of UEFN-Watchdog / UEFN-Compile-Worker / UEFN-Compile-Worker-Watchdog / UEFN-MCP-Update (desktop default)'
  } else {
    Caution 'scheduled-task' ("present: {0}. Desktop installs should not have these unless you opted in. Remove: schtasks /Delete /TN `"<name>`" /F   or client\remove_scheduled_tasks.cmd" -f ($presentTasks -join ', '))
  }
} else {
  Note 'scheduled-task' 'schtasks not on PATH — skipped'
}

# ---------------------------------------------------------------------------
# BEGIN fortnite-studio-components
# FORT-1152398. Read-only: the launcher log and the Fortnite_Studio .item
# manifest. Does not edit, move, or delete launcher, manifest, or install files.
# Missing files are info. A confirmed empty-component install is a fault.
# Playbook: get_skill('fortnite-studio-components')
# ---------------------------------------------------------------------------
$studioScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'skills\uefn-epic-update-troubleshooting\scripts\Get-FortniteStudioComponents.ps1'
if (-not (Test-Path -LiteralPath $studioScript -PathType Leaf)) {
  Note 'fortnite-studio-components' 'check script not found; skipped.'
} else {
  $psExe = 'powershell.exe'
  if ($env:SystemRoot) {
    $psCandidate = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (Test-Path -LiteralPath $psCandidate) { $psExe = $psCandidate }
  }
  $studioArgs = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $studioScript, '-Json')
  if ($env:USERPROFILE) { $studioArgs += @('-UserProfile', $env:USERPROFILE) }
  if ($env:ProgramData) { $studioArgs += @('-ProgramData', $env:ProgramData) }
  $prevEAP = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $studioRaw = $null
  try {
    $studioRaw = & $psExe @studioArgs 2>$null
  } catch {
    $studioRaw = $null
  } finally {
    $ErrorActionPreference = $prevEAP
  }
  $studio = $null
  if ($studioRaw) {
    try { $studio = ($studioRaw | Out-String).Trim() | ConvertFrom-Json } catch { $studio = $null }
  }
  if (-not $studio -or -not $studio.detail) {
    Note 'fortnite-studio-components' 'check did not return a result; skipped.'
  } elseif ($studio.status -eq 'fail') {
    Fault 'fortnite-studio-components' ([string]$studio.detail)
  } elseif ($studio.status -eq 'warn') {
    Caution 'fortnite-studio-components' ([string]$studio.detail)
  } elseif ($studio.status -eq 'ok') {
    Pass 'fortnite-studio-components' ([string]$studio.detail)
  } else {
    Note 'fortnite-studio-components' ([string]$studio.detail)
  }
}
# END fortnite-studio-components

# ---------------------------------------------------------------------------
# BEGIN v43.10-experimental
# Read-only. Enable Control Rigs in Verse may fail to launch. Experimental
# Perception and Loot Pool APIs cannot publish yet. fort_character.GetEntity[]
# child entities (FORT-1204097, Unconfirmed) warn and do not fail doctor.
# ---------------------------------------------------------------------------
if ($ProjectPath) {
  $expScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'src\experimental-release-warnings.js'
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if ((Test-Path -LiteralPath $expScript) -and $nodeCmd) {
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $expRaw = $null
    try {
      $expRaw = & node $expScript --project $ProjectPath --json 2>$null
    } catch {
      $expRaw = $null
    } finally {
      $ErrorActionPreference = $prevEAP
    }
    $exp = $null
    if ($expRaw) {
      try { $exp = ($expRaw | Out-String).Trim() | ConvertFrom-Json } catch { $exp = $null }
    }
    if (-not $exp) {
      Note 'v43.10' 'experimental scan did not return a result; skipped.'
    } else {
      $expWarnings = @()
      if ($exp.warnings) { $expWarnings = @($exp.warnings) }
      $portalId = 'experimental_editor_settings_portal_43_11'
      $portalWarnings = @($expWarnings | Where-Object { $_.id -eq $portalId })
      $lintWarnings = @($expWarnings | Where-Object { [string]$_.id -like 'npc_spawner_*' })
      $realWarnings = @($expWarnings | Where-Object { $_.id -ne $portalId -and ([string]$_.id -notlike 'npc_spawner_*') })
      foreach ($expWarning in $portalWarnings) {
        Note 'v43.10' ([string]$expWarning.message)
      }
      if ($realWarnings.Count -eq 0) {
        Pass 'v43.10' 'no Enable Control Rigs in Verse, Perception, Loot Pool, or fort_character GetEntity child warnings'
      } else {
        foreach ($expWarning in $realWarnings) {
          Caution 'v43.10' ([string]$expWarning.message)
        }
      }
      foreach ($lintWarning in $lintWarnings) {
        Caution 'verse-lint' ([string]$lintWarning.message)
      }
    }
  } else {
    Note 'v43.10' 'experimental scan skipped (node or script missing).'
  }
} else {
  Note 'v43.10' 'no project path; experimental scan skipped.'
}
# END v43.10-experimental

# ---------------------------------------------------------------------------
# BEGIN low-free-ram
# Read-only. Free physical RAM under 8 GB: Private Version creation may hang
# at 0% with no UEFN warning. Warning only. Does not fail doctor.
# ---------------------------------------------------------------------------
$ramScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'src\low-free-ram.js'
$ramNode = Get-Command node -ErrorAction SilentlyContinue
if ((Test-Path -LiteralPath $ramScript) -and $ramNode) {
  $prevEAP = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $ramRaw = $null
  try {
    $ramRaw = & node $ramScript --json 2>$null
  } catch {
    $ramRaw = $null
  } finally {
    $ErrorActionPreference = $prevEAP
  }
  $ram = $null
  if ($ramRaw) {
    try { $ram = ($ramRaw | Out-String).Trim() | ConvertFrom-Json } catch { $ram = $null }
  }
  if (-not $ram) {
    Note 'low-free-ram' 'free-memory check did not return a result; skipped.'
  } elseif ($ram.skipped) {
    Note 'low-free-ram' 'free physical RAM could not be read; skipped.'
  } else {
    $ramWarnings = @()
    if ($ram.warnings) { $ramWarnings = @($ram.warnings) }
    if ($ramWarnings.Count -eq 0) {
      Pass 'low-free-ram' 'free physical RAM is at least 8 GB'
    } else {
      foreach ($ramWarning in $ramWarnings) {
        Caution 'low-free-ram' ([string]$ramWarning.message)
      }
    }
  }
} else {
  Note 'low-free-ram' 'free-memory check skipped (node or script missing).'
}
# END low-free-ram

# ---------------------------------------------------------------------------
# CANARY -- the only authoritative check
#
# Everything above tests ARM-NESS: a port is open, a PID is right, a file exists.
# Necessary, not sufficient. a gate-directory mismatch survives every one
# of those checks because every component genuinely IS alive -- the job simply
# hangs to timeout with nothing in any log. Only feeding the stack source whose
# CORRECT answer is a compile FAILURE proves the thing behind the port still does
# its job.
#
# NOT run by default: a real canary run writes a .verse module into the project and
# triggers two compiles, and doctor is otherwise strictly read-only. -Canary opts in.
#
# Doctor CALLS the canary rather than reimplementing any part of it. The verdict core
# is client\canary_verdict.py, shared verbatim with the compile broker -- one
# implementation, no drift. scripts\canary.mjs only sequences write -> save -> compile
# and asks that core for every verdict.
# ---------------------------------------------------------------------------
Write-Host ''
if ($Canary) {
  $canaryScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts\canary.mjs'
  if (-not (Test-Path -LiteralPath $canaryScript)) {
    Fault 'canary' ("canary script not found: {0}" -f $canaryScript)
  } elseif (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Fault 'canary' 'node is not on PATH; cannot run the canary.'
  } elseif (-not (Get-Command python -ErrorAction SilentlyContinue)) {
    Fault 'canary' 'python is not on PATH; the canary verdict core (client\canary_verdict.py) cannot run.'
  } else {
    Note 'canary' 'running known-bad + known-good pair (this WILL write a .verse module, save, and compile)...'
    & node $canaryScript --project $ProjectPath --run
    if ($LASTEXITCODE -eq 0) {
      Pass 'canary' 'compile path verified: known-bad FAILED and known-good compiled >=1 package and SUCCEEDED, provably on this project.'
    } else {
      Fault 'canary' 'canary did NOT return HEALTHY. Either RUBBER_STAMP (reports success without compiling) or INDETERMINATE (could not be proven) - both mean do not trust this stack. See its output above.'
    }
  }
} else {
  Note 'canary' 'not run. Doctor checked ARM-NESS only, which cannot detect an alive-but-non-functional stack.'
  Note 'canary' ("for the authoritative check: npm run canary -- --project {0} --run   (or doctor.ps1 -Canary)" -f $ProjectPath)
}

# ---------------------------------------------------------------------------
# editor settings (editor-settings toolset) -- informational, read-only.
# Reports only the registered keys; nothing else from the INI is printed.
# ---------------------------------------------------------------------------
$esIni = if ($env:UEFN_EDITOR_SETTINGS_INI) { $env:UEFN_EDITOR_SETTINGS_INI } elseif ($env:UEFN_EDITOR_MCP_INI) { $env:UEFN_EDITOR_MCP_INI } else { Join-Path $env:LOCALAPPDATA 'UnrealEditorFortnite\Saved\Config\WindowsEditor\EditorPerProjectUserSettings.ini' }
if (-not (Test-Path -LiteralPath $esIni)) {
  Note 'editor-settings' ("no user INI at {0} yet (the editor writes it on first exit). editor_settings_* will report persisted=no_ini." -f $esIni)
} else {
  $esKeys = @(
    @{ Section = '/Script/UnrealEd.EditorLoadingSavingSettings'; Key = 'bAutoSaveEnable' },
    @{ Section = '/Script/ValkyrieEditor.ValkyrieEditorConfig'; Key = 'bAutoSaveOnLaunch' },
    @{ Section = '/Script/ValkyrieEditor.ValkyrieEditorConfig'; Key = 'bAutomaticallyLaunchClientWhenTesting' }
  )
  $esLines = @(Get-Content -LiteralPath $esIni -ErrorAction SilentlyContinue)
  $esParts = @()
  foreach ($k in $esKeys) {
    $inSection = $false
    $val = 'not set'
    foreach ($line in $esLines) {
      $t = $line.Trim()
      if ($t -match '^\[(.+)\]$') { $inSection = ($Matches[1] -eq $k.Section); continue }
      if ($inSection -and $t -match ('^' + [regex]::Escape($k.Key) + '\s*=(.*)$')) { $val = $Matches[1].Trim() }
    }
    $esParts += ("{0}={1}" -f $k.Key, $val)
  }
  Note 'editor-settings' ("persisted: {0}. Change with enable_toolset('editor-settings') -> editor_settings_preview / editor_settings_apply (editor closed for INI patches)." -f ($esParts -join ', '))
}

# ---------------------------------------------------------------------------
# LAN mode (uefn-mcp Streamable HTTP endpoint, default :8767)
# ---------------------------------------------------------------------------
$lanPort = 8767
if ($env:UEFN_LAN_PORT) { [int]::TryParse($env:UEFN_LAN_PORT, [ref]$lanPort) | Out-Null }
$lanFlag = if ($env:UEFN_LAN) { $env:UEFN_LAN.ToLower() } else { '1' }
$lanOn = -not (@('0','false','off','no') -contains $lanFlag)
$lanListen = if ($lanOn) { "0.0.0.0:$lanPort" } else { "127.0.0.1:$lanPort" }
try {
  $ls = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/lan-status" -f $lanPort) -TimeoutSec 3 -ErrorAction Stop
  $who = if ($ls.owner -and $ls.owner.verified) { "owner verified as $($ls.owner.uid)" } elseif ($ls.owner -and $ls.owner.lastError) { "owner NOT verified ($($ls.owner.lastError))" } else { 'owner not verified yet (first LAN request checks it)' }
  Pass 'lan' ("listening on {0}:{1} ({2}); {3}; active sessions: {4}" -f $ls.host, $ls.port, $(if ($ls.lan) { 'LAN' } else { 'localhost only' }), $who, $ls.sessions)
} catch {
  Note 'lan' ("no LAN endpoint answering on 127.0.0.1:{0} (expected listen {1}). It starts with the MCP client; UEFN_MCP_HTTP=0 disables it." -f $lanPort, $lanListen)
}
$storePath = if ($env:HOSTED_MCP_OAUTH_STORE) { $env:HOSTED_MCP_OAUTH_STORE } else { Join-Path $env:LOCALAPPDATA 'uefn-mcp\hosted-mcp-oauth.json' }
$signedIn = [bool]($env:HOSTED_MCP_KEY) -or (Test-Path -LiteralPath $storePath)
if ($signedIn) { Pass 'lan-owner' 'this client has a uefnmcp sign-in (HOSTED_MCP_KEY or stored OAuth); LAN callers can be verified.' }
else { Caution 'lan-owner' 'this client is not signed in to uefnmcp; LAN callers will be refused until it is (run any hosted tool once).' }
Note 'lan' 'plain HTTP: bearer tokens travel in cleartext on the LAN. Firewall rule limits :8767 to Private networks; UEFN_LAN=0 = localhost only.'

# ---------------------------------------------------------------------------
# verdict
# ---------------------------------------------------------------------------
Write-Host ''
if ($script:Failures -gt 0) {
  Write-Host ("FAULT: {0} check(s) failed, {1} warning(s). The stack is NOT healthy - see [FAIL] above." -f $script:Failures, $script:Warnings) -ForegroundColor Red
  exit 1
}
if ($script:Warnings -gt 0) {
  Write-Host ("OK with {0} warning(s). All hard checks passed." -f $script:Warnings) -ForegroundColor Yellow
} else {
  Write-Host 'ALL GREEN - stack armed and owned by the expected processes.' -ForegroundColor Green
}
if (-not $Canary) {
  Write-Host 'NOTE: "green" here means ARMED, not FUNCTIONAL. Only the canary is authoritative.' -ForegroundColor Yellow
}
exit 0
