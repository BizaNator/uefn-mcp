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
    5. :8766 is listening AND OWNED BY a pythonw process
    6. the last `init_unreal:` line from the newest editor log, echoed verbatim
    7. pipeline root reachability, with the session-scoped-drive trap called out

  Checks 4 and 5 verify port OWNERSHIP BY PID, not merely that something answers.
  A port answering from the wrong process is exactly the class of false-green that
  had get_build_status reporting success against an editor that had never compiled
  the project. "Something is listening" is not evidence.

  Exits 1 if any check FAILs. WARN does not fail the run: a freshly installed
  project has no init_unreal log line until the next editor bounce, and the
  pipeline root is no longer load-bearing now that scripts deploy in-project.

.PARAMETER ProjectPath
  UEFN project ROOT (the folder holding the .uefnproject). Falls back to
  $env:UEFN_PROJECT_PATH so `npm run doctor` can work with no arguments.

.PARAMETER PipelineRoot
  Legacy fleet-shared script root. Defaults to $env:UEFN_PIPELINE_ROOT, else the
  parent-of-parent of ProjectPath -- matching hydra\setup.ps1.

.PARAMETER RelayPort  Default 8765  (in-editor relay, owned by the editor)
.PARAMETER CuPort     Default 8766  (Computer-Use bridge, owned by pythonw)
.PARAMETER VersePort  Default 1962  (Verse Workflow Server, hosted by the editor)

.PARAMETER LogDir
  Editor log directory. Defaults to $env:UEFN_LOG_DIR, else
  %LOCALAPPDATA%\UnrealEditorFortnite\Saved\Logs.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File hydra\doctor.ps1 -ProjectPath C:\GameDev\UEFN\MyIsland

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

  [string]$LogDir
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
    return
  }
  if ($owner.Name -like $pattern) {
    Pass $check (":{0} listening, owned by {1} (PID {2})" -f $port, $owner.Name, $owner.Pid)
  } else {
    Fault $check (":{0} is listening but owned by the WRONG process: {1} (PID {2}); expected {3}. A stale or unrelated listener is squatting the port." -f $port, $owner.Name, $owner.Pid, $expected)
  }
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
      Fault 'python-flag' ("bEnablePythonForProject = {0} - UEFN will NOT run Content\Python\init_unreal.py at startup, so nothing arms. Re-run hydra\setup.ps1, or set it in UEFN: Project Settings > Experimental > Python." -f $flag)
    }
  } elseif ($json) {
    Fault 'python-flag' ("bEnablePythonForProject is absent from {0} - UEFN will NOT run init_unreal.py at startup. Re-run hydra\setup.ps1." -f $projFile.Name)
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
  Fault 'scripts-dir' ("missing {0} - no scripts are installed. Run hydra\setup.ps1 -ProjectPath {1}" -f $pyDir, $ProjectPath)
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
    Fault $s.Check ("MISSING {0} - {1}. Run hydra\setup.ps1 -ProjectPath {2}" -f $p, $s.Why, $ProjectPath)
  }
}

# ---------------------------------------------------------------------------
# 4-5. port ownership by PID
# ---------------------------------------------------------------------------
Test-PortOwnedBy 'relay-port'  $RelayPort 'UnrealEditorFortnite*' 'an UnrealEditorFortnite process (the in-editor relay)'
Test-PortOwnedBy 'bridge-port' $CuPort    'python*'               'a pythonw process (the Computer-Use desktop bridge)'

# The Verse Workflow Server is hosted by the editor itself, not by anything this
# installer deploys -- reported for context, never a fault.
$verseOwner = Get-PortOwner $VersePort
if ($verseOwner) {
  Note 'verse-port' (":{0} listening, owned by {1} (PID {2})" -f $VersePort, $verseOwner.Name, $verseOwner.Pid)
} else {
  Note 'verse-port' (":{0} not listening (editor closed, or still starting up)" -f $VersePort)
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
      $initLines = @($content -split "`r?`n" | Where-Object { $_ -match 'init_unreal:' })
      if ($initLines.Count -eq 0) {
        Caution 'init-unreal' ("no 'init_unreal:' line in {0}. Either Python-at-startup is off, or this project's init_unreal.py has not run since it was installed - bounce the editor." -f $log.Name)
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
      }
    }
  }
}

# ---------------------------------------------------------------------------
# 7. pipeline root reachability -- and the session-scoped-drive trap
#
# On 2026-07-30 A:\BrainDeadPipeline was True from os.path.exists() inside the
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

  $sessionScoped = $false
  if ($drive) {
    $known = @()
    try { $known = @((Get-CimInstance Win32_LogicalDisk -ErrorAction Stop).DeviceID) } catch { }
    if ($known -and ($known -notcontains $drive)) { $sessionScoped = $true }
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
exit 0
