<#
.SYNOPSIS
  One-shot installer for the full uefn-mcp automation stack on a fresh Windows UEFN box.

.DESCRIPTION
  Idempotent + safe to re-run. On a clean machine (Epic Launcher signed in, GPU, and the
  UEFN project created once under the pipeline dir) this arms the whole "out of the box" chain:

    * In-editor Python relay      (uefn_pyrelay.py  -> :8765)  run_editor_python / unreal API
    * Computer-Use vision bridge  (uefn_cu_bridge.py -> :8766)  cu_* screenshot/click/type
    * Auto-arm on launch          (init_unreal.py in <Project>\Content\Python\)
    * Standalone Python           (any Python 3 runs the CU bridge -- standard library only;
                                  pillow is installed for capture_device_icons)
    * Project flag                (pythonExperimental.bEnablePythonForProject = true)
    * uefn-mcp node deps          (npm install)
    * Crash-recovery watchdog     (uefn-watchdog.cmd is always rendered; the UEFN-Watchdog
                                  scheduled task is OPT-IN only -- VISL-440)

  ALL THREE runtime scripts land in <Project>\Content\Python\, which is also the second
  entry in init_unreal.py's search order (env override -> in-project -> pipeline root).
  That makes the project SELF-CONTAINED: it carries everything it needs to arm itself, and
  the scripts are visible to agent tooling. Previously the installer wrote the relay and the
  bridge to $PipelineRoot while the hook read them from a hardcoded A:\UEFNPipeline --
  the two agreed only by coincidence on one box, and disagreed SILENTLY everywhere else.

  After this runs, a SINGLE UEFN launch auto-arms :1962 (Verse build), :8765 (relay) and
  :8766 (CU bridge). Crash-recovery scheduled tasks are NOT created unless you pass
  -RegisterWatchdog / -RegisterStartupTask, or answer yes at the interactive prompt.
  Verify with:  client\doctor.ps1 -ProjectPath <same path>

.PARAMETER ProjectPath
  Path to the UEFN project ROOT (the folder that contains the .uefnproject), e.g.
  C:\GameDev\UEFN\MyIsland

.PARAMETER PipelineRoot
  Where the crash-recovery watchdog and its log live. Defaults to the parent-of-parent of
  ProjectPath. The runtime scripts NO LONGER depend on this -- see -SharedScripts.

.PARAMETER SharedScripts
  Additionally copy the relay, CU bridge and gamepad adapter into the SHARED SCRIPT ROOT
  (see -SharedScriptsRoot) for a fleet-shared copy several projects can share.
  Purely additive: the in-project copies are installed either way and still win.

.PARAMETER SharedScriptsRoot
  Where -SharedScripts writes. Defaults to $env:UEFN_PIPELINE_ROOT, else C:\UEFN\Shared
  -- exactly what init_unreal.py searches as its last tier, so the installer cannot
  write a path the hook does not read. This is NOT -PipelineRoot: that is the
  watchdog's home and has nothing to do with script resolution.
  Never point it at a mapped/subst drive letter; those are session-scoped and
  resolve for the editor but not for agent shells.

.PARAMETER VerseRoot
  Explicit Verse source directory. Overrides automatic standard/owned-plugin
  discovery. UEFN_PROJECT_ROOT is the environment equivalent.

.PARAMETER ContentRoot
  Explicit authored Content directory for MCP configuration. When VerseRoot is
  absent, its Verse subdirectory is used. UEFN_CONTENT_ROOT is the equivalent.

.PARAMETER EditorExe
  UnrealEditorFortnite shipping exe used for relaunch. Defaults to the standard Epic install path.

.PARAMETER RelayPort   Default 8765   (in-editor relay)
.PARAMETER CuPort      Default 8766   (Computer-Use bridge)
.PARAMETER LanPort     Default 8767   (uefn-mcp LAN endpoint, http://<this-pc>:8767/mcp)
.PARAMETER SkipLanFirewall
  Do not add the Windows firewall rule for the LAN endpoint. The rule allows
  TCP LanPort inbound on the Private profile from LocalSubnet and Tailscale
  CGNAT 100.64.0.0/10. Needs an
  elevated shell; otherwise setup prints the command to run.

.PARAMETER EpicMcpUrl
  Loopback Epic in-editor MCP URL written into island .mcp.json as uefn-epic
  (type http). Valkyrie is the internal name for Epic's UEFN MCP toolsets
  (Toolset Registry). Setup default http://127.0.0.1:8010/mcp (Epic's
  documented default is http://127.0.0.1:8000/mcp; that port is a common squat).
  Configurable; we do not invent a bind.

.PARAMETER UnrealProjectPath
  Optional. An Unreal Engine 5.8+ project folder (or .uproject) to configure for
  call_unreal_mcp: merges <project>\.mcp.json "unreal-mcp" and
  Saved\Config\WindowsEditor\EditorPerProjectUserSettings.ini (Auto Start
  Server, port, path), and sets user env UEFN_UNREAL_MCP_URL. Skipped unless
  passed; setup never looks for UE projects on its own. Close Unreal Editor first.

.PARAMETER UnrealMcpUrl
  Loopback URL for Epic's Unreal MCP. Default http://127.0.0.1:8011/mcp (Epic's
  default is 8000; 8010 is UEFN's).

.PARAMETER SkipNpm     Skip the npm install step.
.PARAMETER SkipTask    Do not register the UEFN-Watchdog scheduled task (this is the default).
.PARAMETER RegisterWatchdog
  Opt-in: create/update the UEFN-Watchdog scheduled task (every 3 min). Desktop
  installs should leave this off. Alias: -RegisterStartupTask.
.PARAMETER RegisterStartupTask
  Same as -RegisterWatchdog (VISL-440 name).
.PARAMETER HeadlessWorker
  Same as -RegisterWatchdog. Use on a dedicated compile-farm box that should
  self-heal the editor. Does not register ONSTART compile-worker tasks --
  those are provision_worker.cmd /registerstartup only.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File client\setup.ps1 -ProjectPath C:\GameDev\UEFN\MyIsland

.EXAMPLE
  # dry run first -- prints every action, changes nothing
  powershell -ExecutionPolicy Bypass -File client\setup.ps1 -ProjectPath C:\GameDev\UEFN\MyIsland -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectPath,

  [string]$PipelineRoot,
  [string]$VerseRoot,
  [string]$ContentRoot,

  [string]$EditorExe = 'C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\UnrealEditorFortnite-Win64-Shipping.exe',

  [int]$RelayPort = 8765,
  [int]$CuPort    = 8766,
  [int]$LanPort   = 8767,
  [switch]$SkipLanFirewall,

  [string]$EpicMcpUrl = 'http://127.0.0.1:8010/mcp',

  [string]$UnrealProjectPath,
  [string]$UnrealMcpUrl = 'http://127.0.0.1:8011/mcp',

  [switch]$SharedScripts,
  [string]$SharedScriptsRoot,
  [switch]$SkipNpm,
  [switch]$SkipTask,
  [switch]$RegisterWatchdog,
  [switch]$RegisterStartupTask,
  [switch]$HeadlessWorker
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

# Repo dir = the folder this script lives in (client\), repo root = its parent.
$ClientDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ClientDir

Write-Host "=== uefn-mcp client installer ===" -ForegroundColor Magenta
Info "repo root  : $RepoRoot"
Info "client dir : $ClientDir"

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
  throw "No .uefnproject found in $ProjectPath -- open UEFN and create/save the project there first."
}
Ok ".uefnproject: $($projFile.FullName)"

if (-not $PipelineRoot) {
  # ...\Pipeline\Projects\X  ->  ...\Pipeline.  Only the watchdog + its log live here now;
  # the runtime scripts go in-project (and additionally here under -SharedScripts).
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
  Warn "editor exe not found at that path -- watchdog relaunch will fail until -EditorExe points to the real shipping exe."
}

# ---------------------------------------------------------------------------
# Python: find a real (non-UEFN) interpreter + ensure deps
# ---------------------------------------------------------------------------
Step "Locate a standalone Python (+ pythonw); install pillow for device-icon capture"

function Find-Python {
  $cands = @(
    $env:UEFN_CU_PYTHON,
    "$env:USERPROFILE\miniconda3\python.exe",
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
  throw "Python required for the Computer-Use bridge."
}
Ok "python: $python"

# pythonw.exe next to python.exe runs the bridge detached with no console window.
$pythonw = Join-Path (Split-Path -Parent $python) 'pythonw.exe'
if (Test-Path -LiteralPath $pythonw) { Ok "pythonw: $pythonw" } else { Warn "pythonw not found beside python; init_unreal will fall back to console python." }

# The CU bridge itself needs NO packages: it is standard-library only (ctypes ->
# user32/gdi32). It used to need pyautogui + pillow in exactly the interpreter that
# init_unreal.py picks from INSIDE the editor, as the desktop user -- which is not
# necessarily the one found here -- and a bridge that could not import them still
# bound :8766 and looked armed while every cu_* tool failed (SBAI-11375).
# pillow is still installed because device_icon_combine.py (capture_device_icons)
# uses it; nothing else does.
if ($PSCmdlet.ShouldProcess($python, "pip install pillow")) {
  Info "pip install pillow ..."
  # Best-effort pip self-refresh. MUST NOT be fatal.
  #
  # On a miniconda python, `pip install --upgrade pip` transiently renames
  # pip -> ~ip and writes "WARNING: Ignoring invalid distribution ~ip" to
  # STDERR. This script runs with ErrorActionPreference = Stop, under which
  # native stderr becomes a terminating NativeCommandError -- so this line
  # aborted the ENTIRE install before deploy-scripts / npm / the watchdog ever
  # ran, on a box where nothing was actually wrong. Observed on RYUJIN
  # 2026-08-04; self-perpetuating, because pre-installing pip does not help
  # (this line re-runs --upgrade and re-creates ~ip).
  #
  # Upgrading pip is a convenience, never a requirement: the line below is the
  # install that matters and already tolerates its own failure via $LASTEXITCODE.
  # Relaxed locally rather than globally so the rest of the script keeps Stop.
  # The relaxation covers the WHOLE pip block, not just the upgrade line. The
  # $LASTEXITCODE checks below only look tolerant: under Stop mode a stderr write
  # terminates BEFORE the check is ever reached, so narrowing this to one line
  # would simply move the abort down to the next native call.
  try {
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'

    & $python -m pip install --quiet --upgrade pip 2>&1 | Out-Null

    & $python -m pip install --quiet pillow 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Warn "pip install returned $LASTEXITCODE -- capture_device_icons needs pillow; the CU bridge does not."
    } else {
      & $python -c "import PIL; print('pillow', PIL.__version__)" 2>&1 | Out-Null
      if ($LASTEXITCODE -eq 0) { Ok "pillow present" }
      else { Warn "pillow imported non-zero -- capture_device_icons will fail until it is installed." }
    }
  } catch {
    # Never fatal: only capture_device_icons needs pillow. The bridge, the relay, the
    # deploy step, npm and the watchdog do not -- and aborting here loses all of them.
    Warn "pip step skipped (non-fatal): $($_.Exception.Message)"
  } finally {
    $ErrorActionPreference = $prevEAP
  }
} else {
  Info "(WhatIf) would pip install pillow into $python"
}

# ---------------------------------------------------------------------------
# Deploy the runtime scripts into <Project>\Content\Python\
#
# This is what makes the project self-contained. init_unreal.py resolves the
# relay and the bridge as: env override -> in-project -> pipeline root, so
# installing the scripts side by side means the installer writes exactly the paths
# the hook reads. No shared drive, no env var, and no coincidence required.
# ---------------------------------------------------------------------------
Step "Deploy relay + CU bridge + init_unreal into <Project>\Content\Python\"

$pyDir = Join-Path $ProjectPath 'Content\Python'

$runtimeScripts = @('uefn_pyrelay.py', 'uefn_virtual_gamepad.py', 'uefn_cu_bridge.py')
$scripts = $runtimeScripts + 'init_unreal.py'
foreach ($name in $scripts) {
  if (-not (Test-Path -LiteralPath (Join-Path $ClientDir $name))) {
    throw "missing source script: $(Join-Path $ClientDir $name)"
  }
}

if ($PSCmdlet.ShouldProcess($pyDir, "deploy $($scripts -join ', ')")) {
  New-Item -ItemType Directory -Force -Path $pyDir | Out-Null
  foreach ($name in $scripts) {
    Copy-Item -LiteralPath (Join-Path $ClientDir $name) -Destination (Join-Path $pyDir $name) -Force
    Ok "deployed $name -> $pyDir"
  }
} else {
  foreach ($name in $scripts) { Info "(WhatIf) would deploy $name -> $pyDir" }
}

# ---------------------------------------------------------------------------
# Optional: a fleet-shared copy of the relay + bridge in the pipeline root.
# Purely additive -- the in-project copies above still win the search order.
# ---------------------------------------------------------------------------
Step "Mirror relay + CU bridge to the shared script root (-SharedScripts)"

# Writes to the SAME root init_unreal.py searches as its last tier -- NOT to
# -PipelineRoot (which is only the watchdog's home). Those are different things,
# and conflating them is how this bug started: the installer wrote to $PipelineRoot
# while the hook read a hardcoded path, and the two agreed only by coincidence.
# Resolution here mirrors the hook exactly: UEFN_PIPELINE_ROOT, else C:\UEFN\Shared.
#
# Deliberately NOT a drive letter. A mapped/subst letter lives in the interactive
# session's logon token, so it resolves for the editor and not for an agent shell.
if (-not $SharedScriptsRoot) { $SharedScriptsRoot = $env:UEFN_PIPELINE_ROOT }
if (-not $SharedScriptsRoot) { $SharedScriptsRoot = 'C:\UEFN\Shared' }

if (-not $SharedScripts) {
  Info "skipped (pass -SharedScripts for a fleet-shared copy in $SharedScriptsRoot)"
} else {
  if ($SharedScriptsRoot -match '^([A-Za-z]):') {
    # [System.IO.DriveInfo] rather than Get-CimInstance: it is a plain .NET call, so
    # it does not autoload the CimCmdlets module -- which under -WhatIf emits a burst
    # of "What if: Set Alias" noise that buries the actual plan. Same answer (A: is
    # absent from both on this box).
    $sd = $Matches[1].ToUpper() + ':'
    $known = @([System.IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name.Substring(0, 2) })
    if ($known -notcontains $sd) {
      Warn "$sd is not a real local/mapped volume - it is session-scoped and will NOT resolve from agent shells. Use a real local path or a UNC."
    }
  }
  if ($PSCmdlet.ShouldProcess($SharedScriptsRoot, "mirror $($runtimeScripts -join ', ')")) {
    New-Item -ItemType Directory -Force -Path $SharedScriptsRoot | Out-Null
    foreach ($name in $runtimeScripts) {
      Copy-Item -LiteralPath (Join-Path $ClientDir $name) -Destination (Join-Path $SharedScriptsRoot $name) -Force
      Ok "mirrored $name -> $SharedScriptsRoot"
    }
    if ($SharedScriptsRoot -ne 'C:\UEFN\Shared') {
      Info "set UEFN_PIPELINE_ROOT=$SharedScriptsRoot on this box so the hook searches here"
    }
  } else {
    Info "(WhatIf) would mirror $($runtimeScripts -join ', ') -> $SharedScriptsRoot"
  }
}

# ---------------------------------------------------------------------------
# .uefnproject : enable Python-at-startup + Epic MCP toolsets (JSON edit)
#
# Flags live under dataSets.experimental (NOT top-level). We create any missing
# intermediate objects and leave every other key untouched.
#   pythonExperimental.bEnablePythonForProject -- run Content/Python/init_unreal.py
#   toolsets.bEnableToolsetsForProject         -- arm Epic's in-editor Valkyrie MCP
# Toolsets need a full editor relaunch (project settings are read at load).
# ---------------------------------------------------------------------------
Step "Enable Python-at-startup + Epic MCP toolsets in .uefnproject"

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

if ($PSCmdlet.ShouldProcess($projFile.FullName, "set bEnablePythonForProject + bEnableToolsetsForProject")) {
  $raw = Get-Content -LiteralPath $projFile.FullName -Raw
  $json = $null
  try { $json = $raw | ConvertFrom-Json } catch { Warn "could not parse .uefnproject as JSON: $($_.Exception.Message)" }
  if ($json) {
    $dataSets     = Ensure-Obj $json     'dataSets'
    $experimental = Ensure-Obj $dataSets 'experimental'
    $pyExp        = Ensure-Obj $experimental 'pythonExperimental'
    $toolsets     = Ensure-Obj $experimental 'toolsets'
    $pythonEnabled = ($pyExp.bEnablePythonForProject -is [bool]) -and $pyExp.bEnablePythonForProject
    $toolsetsEnabled = ($toolsets.bEnableToolsetsForProject -is [bool]) -and $toolsets.bEnableToolsetsForProject
    if ($pythonEnabled -and $toolsetsEnabled) {
      Ok 'Python startup and Epic toolsets are already enabled.'
    } else {
      Set-Prop $pyExp 'bEnablePythonForProject' $true
      Set-Prop $toolsets 'bEnableToolsetsForProject' $true
      # Backup once, then write pretty JSON preserving all other keys.
      $bak = "$($projFile.FullName).bak"
      if (-not (Test-Path -LiteralPath $bak)) { Copy-Item -LiteralPath $projFile.FullName -Destination $bak }
      # No BOM: Windows PowerShell's Set-Content -Encoding UTF8 writes one, and the very next
      # step (print-mcp-config.mjs, JSON.parse) then rejects the file with "Unexpected token".
      [IO.File]::WriteAllText($projFile.FullName, ($json | ConvertTo-Json -Depth 64), (New-Object System.Text.UTF8Encoding $false))
      Ok "bEnablePythonForProject = true (backup: $bak)"
      Ok "bEnableToolsetsForProject = true (Epic Valkyrie MCP; relaunch the editor)"
    }
  }
} else {
  Info "(WhatIf) would set pythonExperimental.bEnablePythonForProject and toolsets.bEnableToolsetsForProject in $($projFile.FullName)"
}

# ---------------------------------------------------------------------------
# Island MCP config: merge-write .mcp.json + .cursor/mcp.json
# Canonical file is <island>/.mcp.json (Claude Code). Cursor project MCP is the
# same JSON at <island>/.cursor/mcp.json. Merge mcpServers keys; do not wipe extras.
# ---------------------------------------------------------------------------
Step "Merge-write island .mcp.json (uefn-mcp stdio + Epic HTTP)"

$printer = Join-Path $RepoRoot 'scripts\print-mcp-config.mjs'
$indexJs = Join-Path $RepoRoot 'index.js'
$mcpJson = Join-Path $ProjectPath '.mcp.json'
$cursorMcp = Join-Path $ProjectPath '.cursor\mcp.json'
if (-not $EpicMcpUrl) { $EpicMcpUrl = 'http://127.0.0.1:8010/mcp' }
Info "Epic-enforced authored / import root: printer resolves the selected standard/plugin Content folder; -ContentRoot or UEFN_CONTENT_ROOT overrides it. Never import at the island root."
Info "Verse source: printer resolves standard/owned-plugin layout; -VerseRoot or UEFN_PROJECT_ROOT overrides it. Do not import assets into Verse."
Info "Epic MCP URL          : $EpicMcpUrl  (print-mcp-config --write merges EditorPerProjectUserSettings.ini ServerPortNumber/ServerUrlPath to match; port 8000 is the trap)"

if ($PSCmdlet.ShouldProcess($mcpJson, "merge-write .mcp.json + .cursor/mcp.json")) {
  if (-not (Test-Path -LiteralPath $indexJs)) {
    Warn "index.js missing at $indexJs -- skip .mcp.json write"
  } elseif (-not (Test-Path -LiteralPath $printer)) {
    Warn "print-mcp-config.mjs missing at $printer -- skip .mcp.json write"
  } elseif (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Warn "node not on PATH -- skip .mcp.json write (re-run after Node 18+ is installed)"
  } else {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $rootArgs = @()
      if ($VerseRoot) { $rootArgs += @('--verse-root', $VerseRoot) }
      if ($ContentRoot) { $rootArgs += @('--content-root', $ContentRoot) }
      & node $printer --index $indexJs --project $ProjectPath --hosted-url 'https://uefnmcp.com/mcp' --repo $RepoRoot --epic-url $EpicMcpUrl --write --quiet @rootArgs
      if ($LASTEXITCODE -eq 0) {
        Ok "configured $mcpJson"
        Ok "configured $cursorMcp"
      } else {
        throw "print-mcp-config --write exited $LASTEXITCODE; inspect layout diagnostics before using this project binding."
      }
    } finally {
      $ErrorActionPreference = $prev
    }
  }
} else {
  Info "(WhatIf) would merge-write $mcpJson and $cursorMcp (uefn-mcp + uefn-epic)"
}

# ---------------------------------------------------------------------------
# Optional: Unreal Engine project for call_unreal_mcp (only when passed)
# ---------------------------------------------------------------------------
if ($UnrealProjectPath) {
  Step "Configure Unreal Engine project for call_unreal_mcp"
  $ueScript = Join-Path $RepoRoot 'scripts\configure-unreal-mcp.mjs'
  if ($PSCmdlet.ShouldProcess($UnrealProjectPath, "write unreal-mcp ($UnrealMcpUrl) to .mcp.json + Editor Preferences")) {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
      Warn "node not on PATH -- skip Unreal project config"
    } else {
      $prev = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      try {
        & node $ueScript --project $UnrealProjectPath --url $UnrealMcpUrl | Out-Host
        if ($LASTEXITCODE -eq 0) {
          [Environment]::SetEnvironmentVariable('UEFN_UNREAL_MCP_URL', $UnrealMcpUrl, 'User')
          Ok "Unreal project configured; UEFN_UNREAL_MCP_URL=$UnrealMcpUrl (user env). Enable the Unreal MCP + All Toolsets plugins, then restart Unreal Editor."
        } else {
          Warn "configure-unreal-mcp exited $LASTEXITCODE"
        }
      } finally {
        $ErrorActionPreference = $prev
      }
    }
  } else {
    Info "(WhatIf) would configure $UnrealProjectPath for unreal-mcp at $UnrealMcpUrl"
  }
}

# ---------------------------------------------------------------------------
# npm install in the uefn-mcp repo
# ---------------------------------------------------------------------------
Step "npm install (uefn-mcp node deps)"

if ($SkipNpm) {
  Info "skipped (-SkipNpm)"
} elseif (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Warn "npm not on PATH -- install Node 18+ then run 'npm install --no-save --package-lock=true' in $RepoRoot"
} elseif ($PSCmdlet.ShouldProcess($RepoRoot, "npm install")) {
  Push-Location $RepoRoot
  try {
    # npm.cmd, not npm: PowerShell resolves `npm` to npm 10's npm.ps1 shim, which rebuilds argv
    # by slicing the statement text -- under `& npm install` that yields `Unknown command: "pm"`.
    & npm.cmd install --no-save --package-lock=true
    if ($LASTEXITCODE -eq 0) { Ok "node deps installed" } else { Warn "npm install returned $LASTEXITCODE" }
  } finally { Pop-Location }
}

# ---------------------------------------------------------------------------
# Watchdog: render the parameterized .cmd into the pipeline root
# ---------------------------------------------------------------------------
Step "Deploy crash-recovery watchdog"

$wdSrc = Join-Path $ClientDir 'uefn-watchdog.cmd'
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
# Scheduled task: UEFN-Watchdog every 3 minutes -- OPT-IN only (VISL-440)
#
# Default desktop install / first-run must NOT silently arm crash-recovery.
# Register only when the operator passed -RegisterWatchdog / -RegisterStartupTask
# / -HeadlessWorker, or answered yes at an interactive prompt. -SkipTask is
# kept as an explicit no-op for older docs and install.ps1 forwarding.
# ---------------------------------------------------------------------------
Step "UEFN-Watchdog scheduled task (opt-in)"

$wantTask = $false
if ($SkipTask) {
  Info "skipped (-SkipTask). Default is also skip. Remove an existing task with:"
  Info '  schtasks /Delete /TN "UEFN-Watchdog" /F'
  Info '  client\remove_scheduled_tasks.cmd'
} elseif ($RegisterWatchdog -or $RegisterStartupTask -or $HeadlessWorker) {
  $wantTask = $true
  Info "opt-in flag set (-RegisterWatchdog / -RegisterStartupTask / -HeadlessWorker)"
} else {
  $interactive = $false
  try {
    $interactive = [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
  } catch {
    $interactive = $false
  }
  if ($interactive -and -not $WhatIfPreference) {
    Write-Host ''
    Write-Host '  Desktop installs should NOT register a crash-recovery scheduled task.' -ForegroundColor Yellow
    Write-Host '  Headless / compile-farm boxes that should relaunch UEFN after a crash can opt in.' -ForegroundColor Yellow
    $ans = Read-Host '  Register UEFN-Watchdog (every 3 min, relaunches the editor)? [y/N]'
    if ($ans -match '^(y|yes)$') {
      $wantTask = $true
      Info 'operator said yes'
    } else {
      Info 'operator said no / default N -- no scheduled task'
    }
  } else {
    Info "skipped (default). Pass -RegisterWatchdog to arm crash recovery."
    Info 'Remove an already-created task: schtasks /Delete /TN "UEFN-Watchdog" /F'
  }
}

if ($wantTask) {
  if ($PSCmdlet.ShouldProcess('UEFN-Watchdog', "schtasks create /every 3 min")) {
    # Re-creatable: /F overwrites an existing definition. Runs in the current
    # interactive session so the relaunched editor + bridge see the desktop.
    $tr = '"' + $wdDst + '"'
    & schtasks /Create /TN "UEFN-Watchdog" /TR $tr /SC MINUTE /MO 3 /RL LIMITED /F
    if ($LASTEXITCODE -eq 0) { Ok "scheduled task UEFN-Watchdog (every 3 min)" }
    else { Warn "schtasks returned $LASTEXITCODE -- create the task manually (see SETUP.md)." }
  } else {
    Info "(WhatIf) would: schtasks /Create /TN UEFN-Watchdog /TR `"$wdDst`" /SC MINUTE /MO 3 /RL LIMITED /F"
  }
} elseif ($WhatIfPreference -and -not $SkipTask -and -not ($RegisterWatchdog -or $RegisterStartupTask -or $HeadlessWorker)) {
  Info "(WhatIf) would NOT create UEFN-Watchdog (default). Pass -RegisterWatchdog to opt in."
}

# ---------------------------------------------------------------------------
# LAN endpoint firewall rule (uefn-mcp HTTP, bearer = uefnmcp key/token)
# ---------------------------------------------------------------------------
Step "LAN endpoint firewall rule (TCP $LanPort, Private profile, LocalSubnet+Tailscale)"
$fwName = 'uefn-mcp LAN (TCP ' + $LanPort + ')'
$fwCmd = "New-NetFirewallRule -DisplayName '" + $fwName + "' -Direction Inbound -Protocol TCP -LocalPort " + $LanPort + " -Action Allow -Profile Private -RemoteAddress LocalSubnet,100.64.0.0/10"
if ($SkipLanFirewall) {
  Info "skipped (-SkipLanFirewall). LAN agents cannot reach :$LanPort until a rule exists."
} elseif (-not (Get-Command New-NetFirewallRule -ErrorAction SilentlyContinue)) {
  Warn "NetSecurity module not available; add the rule manually: $fwCmd"
} else {
  $existing = Get-NetFirewallRule -DisplayName $fwName -ErrorAction SilentlyContinue
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($existing) {
    # Older installs may still be LocalSubnet-only; widen to the Tailscale range when elevated.
    $addrs = @(($existing | Get-NetFirewallAddressFilter -ErrorAction SilentlyContinue).RemoteAddress)
    $hasTs = [bool]($addrs | Where-Object { $_ -match '^100\.64\.0\.0/(10|255\.192\.0\.0)$' })
    if ($hasTs) {
      Ok "firewall rule '$fwName' already present (LocalSubnet + Tailscale)"
    } elseif (-not $isAdmin) {
      Warn "firewall rule '$fwName' is LocalSubnet-only; from an admin PowerShell run: Set-NetFirewallRule -DisplayName '$fwName' -Profile Private -RemoteAddress LocalSubnet,100.64.0.0/10"
    } elseif ($PSCmdlet.ShouldProcess($fwName, 'Set-NetFirewallRule (add Tailscale 100.64.0.0/10)')) {
      Set-NetFirewallRule -DisplayName $fwName -Profile Private -RemoteAddress LocalSubnet,100.64.0.0/10 | Out-Null
      Ok "firewall rule '$fwName' refreshed (Private, LocalSubnet + Tailscale 100.64.0.0/10)"
    } else {
      Info "(WhatIf) would refresh '$fwName' to RemoteAddress LocalSubnet,100.64.0.0/10"
    }
  } elseif (-not $isAdmin) {
    Warn "not elevated; run once in an admin PowerShell: $fwCmd"
  } elseif ($PSCmdlet.ShouldProcess($fwName, 'New-NetFirewallRule')) {
    New-NetFirewallRule -DisplayName $fwName -Direction Inbound -Protocol TCP -LocalPort $LanPort -Action Allow -Profile Private -RemoteAddress LocalSubnet,100.64.0.0/10 | Out-Null
    Ok "firewall rule '$fwName' (Private profile, LocalSubnet + Tailscale 100.64.0.0/10)"
  } else {
    Info "(WhatIf) would: $fwCmd"
  }
}

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
Write-Host "`n=== ARMED -- what happens now ===" -ForegroundColor Magenta
# Concatenated lines (not @" here-strings): PS 5.1 chokes on embedded quotes
# inside expandable here-strings, especially in UTF-8 / LF-only files.
Write-Host ((@(
  '  Launch UEFN on this box ONCE (open the project). On Python startup, init_unreal.py:',
  ('    * arms the in-editor relay      -> 127.0.0.1:' + $RelayPort + '   (run_editor_python, unreal API)'),
  ('    * spawns the Computer-Use bridge -> 127.0.0.1:' + $CuPort + '   (cu_screenshot / cu_click / ...)'),
  '  The editor itself hosts the Verse Workflow Server -> 127.0.0.1:1962 (compile_project / push_verse_changes).',
  '  Scheduled crash-recovery is OFF by default (VISL-440). Opt in with -RegisterWatchdog.',
  '  Remove an existing task: schtasks /Delete /TN "UEFN-Watchdog" /F',
  '    or client\remove_scheduled_tasks.cmd',
  '',
  '  ONE stdio MCP server (node <repo>\index.js) plus Epic''s HTTP peer (uefn-epic).',
  ('  LAN mode: the same server also listens on http://<this-pc>:' + $LanPort + '/mcp (UEFN_LAN=0 = localhost only).'),
  '    LAN agents send Authorization: Bearer <their uefnmcp API key or OAuth token>; you and your studio members only.',
  '    The raw relays :8765 / :8766 stay on 127.0.0.1.',
  '  Cloud grounding rides on the stdio process -- do NOT add a remote entry for uefnmcp.com.',
  '  Sign in once: the first hosted call opens the system browser (Discord/OpenAuth).',
  '  Loopback redirect is http://127.0.0.1:<ephemeral-port>/callback.',
  '  HOSTED_MCP_KEY is a CI/override only.',
  '',
  '  Island MCP config (merge-written; verify, do not hand-author from scratch):',
  ('    ' + $ProjectPath + '\.mcp.json          (Claude Code + shared)'),
  ('    ' + $ProjectPath + '\.cursor\mcp.json   (Cursor project MCP -- same JSON)'),
  ('  Epic HTTP URL written as uefn-epic: ' + $EpicMcpUrl),
  '  EditorPerProjectUserSettings.ini merged so Editor Preferences MCP matches that URL (not 8000).',
  '',
  '  uefn-mcp env (already in the island .mcp.json; override only when a default does not fit):',
  ('    UEFN_PROJECT_PATH   = ' + $ProjectPath),
  '    UEFN_CONTENT_ROOT   = resolved authored Content folder in the generated MCP configuration (standard/plugin or explicit override)',
  '    UEFN_PROJECT_ROOT   = resolved standard/owned-plugin Verse root in the generated MCP configuration (explicit override wins)',
  '    HOSTED_MCP_URL defaults to https://uefnmcp.com/mcp  (empty disables; HOSTED_MCP_KEY optional CI override)',
  '    VERSE_WORKFLOW_HOST=127.0.0.1  VERSE_WORKFLOW_PORT=1962',
  ('    UEFN_RELAY_HOST=127.0.0.1      UEFN_RELAY_PORT=' + $RelayPort),
  ('    CU_BRIDGE_HOST=127.0.0.1       CU_BRIDGE_PORT=' + $CuPort),
  '',
  ('  Scripts deployed to: ' + $pyDir),
  '    uefn_pyrelay.py / uefn_cu_bridge.py / uefn_virtual_gamepad.py / init_unreal.py',
  '',
  '  Not connecting? Tell the agent to load hosted get_skill(''uefn-mcp-connectivity'') FIRST: it maps the three',
  '    layers (this client, uefnmcp.com, Epic''s UEFN MCP) and walks a fix for each (client_status, doctor, /lan-status).',
  '',
  '  Verify -- this is the supported check, it proves port OWNERSHIP, not just something listens:',
  ('    npm run doctor -- -ProjectPath ' + $ProjectPath),
  ('    (or: powershell -ExecutionPolicy Bypass -File "' + $ClientDir + '\doctor.ps1" -ProjectPath "' + $ProjectPath + '")')
) -join "`n") + "`n") -ForegroundColor Gray
Write-Host "Done." -ForegroundColor Green
