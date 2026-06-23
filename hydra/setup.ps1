<#
.SYNOPSIS
  One-shot installer for the full uefn-mcp automation stack on a fresh Windows UEFN box.

.DESCRIPTION
  Idempotent + safe to re-run. On a clean machine (Epic Launcher signed in, GPU, and the
  UEFN project created once under the pipeline dir) this arms the whole "out of the box" chain:

    * In-editor Python relay      (uefn_pyrelay.py  -> :8765)  run_editor_python / unreal API
    * Computer-Use vision bridge  (uefn_cu_bridge.py -> :8766)  cu_* screenshot/click/type
    * Auto-arm on launch          (init_unreal.py in <Project>\Content\Python\)
    * Python deps                 (pyautogui + pillow into a real system/conda python)
    * Project flag                (pythonExperimental.bEnablePythonForProject = true)
    * uefn-mcp node deps          (npm install)
    * Crash-recovery watchdog     (uefn-watchdog.cmd + UEFN-Watchdog scheduled task, every 3 min)

  After this runs, a SINGLE UEFN launch auto-arms :1962 (Verse build), :8765 (relay) and
  :8766 (CU bridge); the watchdog self-heals crashes (~60s) using cached Epic creds.

.PARAMETER ProjectPath
  Path to the UEFN project ROOT (the folder that contains the .uefnproject), e.g.
  A:\BrainDeadPipeline\Projects\PipelineBuild

.PARAMETER PipelineRoot
  Folder the runtime scripts + watchdog are deployed to. Defaults to the parent-of-parent of
  ProjectPath (i.e. ...\BrainDeadPipeline when ProjectPath is ...\BrainDeadPipeline\Projects\X).

.PARAMETER EditorExe
  UnrealEditorFortnite shipping exe used for relaunch. Defaults to the standard Epic install path.

.PARAMETER RelayPort   Default 8765   (in-editor relay)
.PARAMETER CuPort      Default 8766   (Computer-Use bridge)

.PARAMETER SkipNpm     Skip the npm install step.
.PARAMETER SkipTask    Skip creating/updating the UEFN-Watchdog scheduled task.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File hydra\setup.ps1 -ProjectPath A:\BrainDeadPipeline\Projects\PipelineBuild
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectPath,

  [string]$PipelineRoot,

  [string]$EditorExe = 'C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\UnrealEditorFortnite-Win64-Shipping.exe',

  [int]$RelayPort = 8765,
  [int]$CuPort    = 8766,

  [switch]$SkipNpm,
  [switch]$SkipTask
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# logging helpers
# ---------------------------------------------------------------------------
$script:step = 0
function Step([string]$msg) { $script:step++; Write-Host ("`n[{0}] {1}" -f $script:step, $msg) -ForegroundColor Cyan }
function Ok([string]$msg)    { Write-Host ("    OK   {0}" -f $msg) -ForegroundColor Green }
function Info([string]$msg)  { Write-Host ("    ..   {0}" -f $msg) -ForegroundColor Gray }
function Warn([string]$msg)  { Write-Host ("    WARN {0}" -f $msg) -ForegroundColor Yellow }
function Fail([string]$msg)  { Write-Host ("    FAIL {0}" -f $msg) -ForegroundColor Red }

# Repo dir = the folder this script lives in (hydra\), repo root = its parent.
$HydraDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $HydraDir

Write-Host "=== uefn-mcp HYDRA installer ===" -ForegroundColor Magenta
Info "repo root  : $RepoRoot"
Info "hydra dir  : $HydraDir"

# ---------------------------------------------------------------------------
# resolve + validate paths
# ---------------------------------------------------------------------------
Step "Resolve project + pipeline paths"

$ProjectPath = $ProjectPath.TrimEnd('\','/')
if (-not (Test-Path -LiteralPath $ProjectPath -PathType Container)) {
  throw "ProjectPath not found (create the UEFN project once first): $ProjectPath"
}

# Find the .uefnproject inside the project root.
$projFile = Get-ChildItem -LiteralPath $ProjectPath -Filter '*.uefnproject' -File -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $projFile) {
  throw "No .uefnproject found in $ProjectPath — open UEFN and create/save the project there first."
}
Ok ".uefnproject: $($projFile.FullName)"

if (-not $PipelineRoot) {
  # ...\BrainDeadPipeline\Projects\X  ->  ...\BrainDeadPipeline
  $projectsDir  = Split-Path -Parent $ProjectPath
  $PipelineRoot = Split-Path -Parent $projectsDir
  if (-not $PipelineRoot) { $PipelineRoot = $ProjectPath }
}
if (-not (Test-Path -LiteralPath $PipelineRoot)) {
  New-Item -ItemType Directory -Force -Path $PipelineRoot | Out-Null
}
Ok "pipeline root: $PipelineRoot"
Info "editor exe   : $EditorExe"
if (-not (Test-Path -LiteralPath $EditorExe)) {
  Warn "editor exe not found at that path — watchdog relaunch will fail until -EditorExe points to the real shipping exe."
}

# ---------------------------------------------------------------------------
# Python: find a real (non-UEFN) interpreter + ensure deps
# ---------------------------------------------------------------------------
Step "Locate a standalone Python (+ pythonw) and install pyautogui + pillow"

function Find-Python {
  $cands = @(
    $env:UEFN_CU_PYTHON,
    "$env:USERPROFILE\miniconda3\python.exe",
    "C:\Users\Home\miniconda3\python.exe",
    "$env:USERPROFILE\anaconda3\python.exe",
    (Get-Command python -ErrorAction SilentlyContinue).Source,
    (Get-Command python3 -ErrorAction SilentlyContinue).Source
  )
  foreach ($c in $cands) { if ($c -and (Test-Path -LiteralPath $c)) { return $c } }
  return $null
}

$python = Find-Python
if (-not $python) {
  Fail "No standalone Python found. Install miniconda or python.org Python, then re-run."
  throw "Python required for pyautogui CU bridge."
}
Ok "python: $python"

# pythonw.exe next to python.exe runs the bridge detached with no console window.
$pythonw = Join-Path (Split-Path -Parent $python) 'pythonw.exe'
if (Test-Path -LiteralPath $pythonw) { Ok "pythonw: $pythonw" } else { Warn "pythonw not found beside python; init_unreal will fall back to console python." }

if ($PSCmdlet.ShouldProcess($python, "pip install pyautogui pillow")) {
  Info "pip install pyautogui pillow ..."
  & $python -m pip install --quiet --upgrade pip 2>&1 | Out-Null
  & $python -m pip install --quiet pyautogui pillow
  if ($LASTEXITCODE -ne 0) { Warn "pip install returned $LASTEXITCODE — verify pyautogui/pillow manually." }
  else {
    & $python -c "import pyautogui, PIL; print('pyautogui', pyautogui.__version__, '| pillow', PIL.__version__)"
    Ok "pyautogui + pillow present"
  }
} else {
  Info "(WhatIf) would pip install pyautogui pillow into $python"
}

# ---------------------------------------------------------------------------
# Deploy runtime scripts to the pipeline root
# ---------------------------------------------------------------------------
Step "Deploy relay + CU bridge to pipeline root"

$relaySrc  = Join-Path $HydraDir 'uefn_pyrelay.py'
$bridgeSrc = Join-Path $HydraDir 'uefn_cu_bridge.py'
$relayDst  = Join-Path $PipelineRoot 'uefn_pyrelay.py'
$bridgeDst = Join-Path $PipelineRoot 'uefn_cu_bridge.py'

foreach ($pair in @(@($relaySrc,$relayDst), @($bridgeSrc,$bridgeDst))) {
  $src,$dst = $pair
  if (-not (Test-Path -LiteralPath $src)) { throw "missing source script: $src" }
  if ($PSCmdlet.ShouldProcess($dst, "copy $(Split-Path -Leaf $src)")) {
    Copy-Item -LiteralPath $src -Destination $dst -Force
    Ok "deployed $(Split-Path -Leaf $dst)"
  }
}

# ---------------------------------------------------------------------------
# init_unreal.py into <Project>\Content\Python\
# ---------------------------------------------------------------------------
Step "Install init_unreal.py (auto-arm on launch)"

$initSrc = Join-Path $HydraDir 'init_unreal.py'
$pyDir   = Join-Path $ProjectPath 'Content\Python'
$initDst = Join-Path $pyDir 'init_unreal.py'
if (-not (Test-Path -LiteralPath $initSrc)) { throw "missing source: $initSrc" }
if ($PSCmdlet.ShouldProcess($initDst, "install init_unreal.py")) {
  New-Item -ItemType Directory -Force -Path $pyDir | Out-Null
  Copy-Item -LiteralPath $initSrc -Destination $initDst -Force
  Ok "installed $initDst"
}

# ---------------------------------------------------------------------------
# .uefnproject : enable Python-at-startup (JSON edit, preserve other keys)
#
# The flag lives at dataSets.experimental.pythonExperimental.bEnablePythonForProject
# (NOT top-level). We create any missing intermediate objects and leave every other
# key untouched. This is what makes UEFN run Content/Python/init_unreal.py at startup.
# ---------------------------------------------------------------------------
Step "Enable dataSets.experimental.pythonExperimental.bEnablePythonForProject"

# Ensure an object property exists on $obj and return it (creates {} if missing).
function Ensure-Obj($obj, [string]$name) {
  if (-not ($obj.PSObject.Properties.Name -contains $name) -or ($null -eq $obj.$name)) {
    $obj | Add-Member -NotePropertyName $name -NotePropertyValue ([pscustomobject]@{}) -Force
  }
  return $obj.$name
}
# Set (or add) a scalar property to a value.
function Set-Prop($obj, [string]$name, $value) {
  if ($obj.PSObject.Properties.Name -contains $name) { $obj.$name = $value }
  else { $obj | Add-Member -NotePropertyName $name -NotePropertyValue $value -Force }
}

if ($PSCmdlet.ShouldProcess($projFile.FullName, "set bEnablePythonForProject=true")) {
  $raw = Get-Content -LiteralPath $projFile.FullName -Raw
  $json = $null
  try { $json = $raw | ConvertFrom-Json } catch { Warn "could not parse .uefnproject as JSON: $($_.Exception.Message)" }
  if ($json) {
    $dataSets     = Ensure-Obj $json     'dataSets'
    $experimental = Ensure-Obj $dataSets 'experimental'
    $pyExp        = Ensure-Obj $experimental 'pythonExperimental'
    Set-Prop $pyExp 'bEnablePythonForProject' $true

    if ($pyExp.bEnablePythonForProject -eq $true) {
      # Backup once, then write pretty JSON preserving all other keys.
      $bak = "$($projFile.FullName).bak"
      if (-not (Test-Path -LiteralPath $bak)) { Copy-Item -LiteralPath $projFile.FullName -Destination $bak }
      ($json | ConvertTo-Json -Depth 64) | Set-Content -LiteralPath $projFile.FullName -Encoding UTF8
      Ok "bEnablePythonForProject = true (backup: $bak)"
    } else {
      Warn "could not set the flag — set it in UEFN: Project Settings > Experimental > Python."
    }
  }
} else {
  Info "(WhatIf) would set dataSets.experimental.pythonExperimental.bEnablePythonForProject=true in $($projFile.FullName)"
}

# ---------------------------------------------------------------------------
# npm install in the uefn-mcp repo
# ---------------------------------------------------------------------------
Step "npm install (uefn-mcp node deps)"

if ($SkipNpm) {
  Info "skipped (-SkipNpm)"
} elseif (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Warn "npm not on PATH — install Node 18+ then run 'npm install' in $RepoRoot"
} elseif ($PSCmdlet.ShouldProcess($RepoRoot, "npm install")) {
  Push-Location $RepoRoot
  try {
    & npm install
    if ($LASTEXITCODE -eq 0) { Ok "node deps installed" } else { Warn "npm install returned $LASTEXITCODE" }
  } finally { Pop-Location }
}

# ---------------------------------------------------------------------------
# Watchdog: render the parameterized .cmd into the pipeline root
# ---------------------------------------------------------------------------
Step "Deploy crash-recovery watchdog"

$wdSrc = Join-Path $HydraDir 'uefn-watchdog.cmd'
$wdDst = Join-Path $PipelineRoot 'uefn-watchdog.cmd'
$wdLog = Join-Path $PipelineRoot 'watchdog.log'
if (-not (Test-Path -LiteralPath $wdSrc)) { throw "missing source: $wdSrc" }

if ($PSCmdlet.ShouldProcess($wdDst, "render uefn-watchdog.cmd")) {
  $tpl = Get-Content -LiteralPath $wdSrc -Raw
  $tpl = $tpl.Replace('@@WATCHDOG_LOG@@', $wdLog)
  $tpl = $tpl.Replace('@@PROJECT_FILE@@', $projFile.FullName)
  $tpl = $tpl.Replace('@@EDITOR_EXE@@',   $EditorExe)
  Set-Content -LiteralPath $wdDst -Value $tpl -Encoding ASCII
  Ok "watchdog: $wdDst"
  Info "  -> proj: $($projFile.FullName)"
  Info "  -> exe : $EditorExe"
}

# ---------------------------------------------------------------------------
# Scheduled task: UEFN-Watchdog every 3 minutes, interactive session
# ---------------------------------------------------------------------------
Step "Register UEFN-Watchdog scheduled task (every 3 min)"

if ($SkipTask) {
  Info "skipped (-SkipTask)"
} elseif ($PSCmdlet.ShouldProcess('UEFN-Watchdog', "schtasks create /every 3 min")) {
  # Re-creatable: /F overwrites an existing definition. Runs in the current
  # interactive session so the relaunched editor + bridge see the desktop.
  $tr = '"' + $wdDst + '"'
  & schtasks /Create /TN "UEFN-Watchdog" /TR $tr /SC MINUTE /MO 3 /RL LIMITED /F
  if ($LASTEXITCODE -eq 0) { Ok "scheduled task UEFN-Watchdog (every 3 min)" }
  else { Warn "schtasks returned $LASTEXITCODE — create the task manually (see SETUP-HYDRA.md)." }
} else {
  Info "(WhatIf) would: schtasks /Create /TN UEFN-Watchdog /TR `"$wdDst`" /SC MINUTE /MO 3 /RL LIMITED /F"
}

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
Write-Host "`n=== ARMED — what happens now ===" -ForegroundColor Magenta
Write-Host @"
  Launch UEFN on this box ONCE (open the project). On Python startup, init_unreal.py:
    * arms the in-editor relay      -> 127.0.0.1:$RelayPort   (run_editor_python, unreal API)
    * spawns the Computer-Use bridge -> 127.0.0.1:$CuPort   (cu_screenshot / cu_click / ...)
  The editor itself hosts the Verse Workflow Server -> 127.0.0.1:1962 (compile_project / push_verse_changes).
  The UEFN-Watchdog task self-heals crashes every 3 min (relaunch ~60s, token auto-auth from cached Epic creds).

  uefn-mcp env (set in your MCP client when none of the defaults fit):
    UEFN_PROJECT_ROOT = $ProjectPath\Content\Verse\   (or ...\Plugins\<Plugin>\Content\Verse\)
    VERSE_WORKFLOW_HOST=127.0.0.1  VERSE_WORKFLOW_PORT=1962
    UEFN_RELAY_HOST=127.0.0.1      UEFN_RELAY_PORT=$RelayPort
    CU_BRIDGE_HOST=127.0.0.1       CU_BRIDGE_PORT=$CuPort

  Verify (no editor restart needed): netstat -an | findstr "1962 $RelayPort $CuPort"  should show all LISTENING.
"@ -ForegroundColor Gray
Write-Host "Done." -ForegroundColor Green
